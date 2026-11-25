/**
 * Builders for SYNTHETIC character fixtures (.ska, .mga, .moa, .ana, .tbl, library.rsia), generated from the layouts
 * documented in src/formats. No game data is read, copied or embedded.
 */
import { W, chunkFile, CNode } from './synth';

const hdr = (w: W, version: number, flags: number) => w.u32(12).u16(version).u16(flags).u32(0).u32(0);
const s8 = (w: W, s: string) => w.u8(s.length).str(s);
const s32 = (w: W, s: string) => w.u32(s.length).str(s);
const mat = (w: W, m: number[]) => { for (const x of m) w.f32(x); return w; };

/** Column-major/row-vector translation matrix as the files store it (translation in elements 12..14). */
export const trans = (x: number, y: number, z: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];

export interface SBone { name: string; parent: number; pos: [number, number, number]; retarget?: { skel: number; t: [number, number, number] } }
export function skaFile(bones: SBone[]): Uint8Array {
  const w = new W();
  hdr(w, 13, 0x2000).u8(0); s8(w, 'skeleton'); w.u32(0).u16(bones.length);
  bones.forEach((b, i) => {
    s8(w, b.name); w.u16(i).u16(b.parent < 0 ? 0xffff : b.parent);
    // globals: accumulate translations down the chain
    let g = [0, 0, 0]; for (let k = i; k >= 0; k = bones[k].parent) g = g.map((v, c) => v + bones[k].pos[c]);
    mat(w, trans(g[0], g[1], g[2])); mat(w, trans(-g[0], -g[1], -g[2]));
    if (b.retarget) { w.u32(1).u32(b.retarget.skel); mat(w, trans(...b.retarget.t)); } else w.u32(0);
    const kids = bones.map((x, k) => [x, k] as const).filter(([x]) => x.parent === i).map(([, k]) => k);
    w.u16(kids.length); kids.forEach((k) => w.u16(k));
  });
  return w.bytes();
}

export interface SVert { p: [number, number, number]; n?: [number, number, number]; uv?: [number, number]; w?: number[]; b?: number[] }
export type SLod =
  | { kind: 4; distance: number; bone: number; verts: SVert[]; idx: number[]; uvSets?: number }
  | { kind: 5; distance: number; palette: number[]; influences: number; verts: SVert[]; idx: number[] }
  | { kind: 5; distance: number; groups: { first: number; count: number; bones: number[] }[]; influences: number; verts: SVert[]; idx: number[] }
  | { kind: 0xff; distance: number };
export function mgaFile(lods: SLod[]): Uint8Array {
  const w = new W();
  hdr(w, 17, 0x4000).u8(lods.length);
  for (const l of lods) {
    w.u8(l.kind).u8(l.kind === 0xff ? 0xff : 0).f32(l.distance);
    if (l.kind === 0xff) continue;
    const d = new W();
    const palette = 'palette' in l;
    const uvSets = l.kind === 4 ? l.uvSets ?? 1 : 1;
    const fmt = uvSets === 2 ? 0x33 : 0x13;
    if (l.kind === 4) {
      d.u32(l.verts.length).u32(l.idx.length / 3).u32(1).u32(1).u32(fmt).u32(0).u32(0).u32(0).u32(l.bone);
    } else {
      const inf = l.influences;
      d.u32(l.verts.length).u32(l.idx.length / 3).u32(palette ? 4 : inf).u32(palette ? inf : 2).u8(palette ? 1 : 0).u32(fmt).u32(0).u32(0).u32(0).u8(palette ? 1 : 0);
      if (palette) { d.u32(0).u32(l.palette.length - 1).u32(l.palette.length); l.palette.forEach((b) => d.u32(b)); }
    }
    for (const v of l.verts) {
      d.f32(v.p[0]).f32(v.p[1]).f32(v.p[2]);
      if (l.kind === 5) {
        for (let k = 0; k < l.influences - 1; k++) d.f32(v.w?.[k] ?? 0);
        if (palette) for (let k = 0; k < 4; k++) d.u8(v.b?.[k] ?? 0);
      }
      const n = v.n ?? [0, 1, 0]; d.f32(n[0]).f32(n[1]).f32(n[2]);
      const uv = v.uv ?? [0, 0]; d.f32(uv[0]).f32(uv[1]);
      if (uvSets === 2) d.f32(uv[0] + 0.5).f32(uv[1] + 0.5);
    }
    l.idx.forEach((i) => d.u16(i));
    if (l.kind === 5 && 'groups' in l) {
      d.u32(l.groups.length);
      let end = 0;
      for (const g of l.groups) { end += 3; d.u16(g.first).u16(g.count); for (let k = 0; k < 4; k++) d.u8(g.bones[k] ?? 0xff); d.u32(end); }
    }
    const b = d.bytes();
    w.u32(b.length).raw(b);
  }
  return w.bytes();
}

export interface SPart { mesh: number; library?: number; material: string; textures?: [string, number][]; params?: [string, number[]][] }
export function partBytes(w: W, p: SPart, withMesh = true): W {
  if (withMesh) w.u32(p.mesh);
  w.u32(p.library ?? 0x24000143).tag(p.material);
  const t = p.textures ?? []; w.u8(t.length); t.forEach(([s, r]) => w.tag(s).u32(r));
  const ps = p.params ?? []; w.u32(ps.length); ps.forEach(([k, v]) => { w.tag(k).u8(3); v.forEach((x) => w.f32(x)); });
  return w;
}
export interface SNode { name?: string; groups?: number[]; skeleton: number; table?: number; parentBone?: number; pos?: number[]; parts: SPart[]; children?: SNode[] }
export function moaNode(w: W, n: SNode): W {
  hdr(w, 18, 0x1000); s8(w, n.name ?? '');
  const g = n.groups ?? []; w.u8(g.length); g.forEach((x) => w.u32(x));
  w.u32(n.skeleton).u32(n.table ?? 0x2400002d).u32((n.parentBone ?? -1) >>> 0);
  const p = n.pos ?? [0, 0, 0]; w.f32(p[0]).f32(p[1]).f32(p[2]).f32(0).f32(0).f32(0).f32(1);
  for (let i = 0; i < 6; i++) w.f32(0);
  w.u8(n.parts.length); n.parts.forEach((x) => partBytes(w, x));
  const c = n.children ?? []; w.u8(c.length); c.forEach((x) => moaNode(w, x));
  return w;
}
export const moaFile = (n: SNode) => moaNode(new W(), n).bytes();

export interface STrack { name: string; keys: { t: number; pos?: number[]; rot?: number[] }[] }
export function anaFile(durationMs: number, skeleton: number, tracks: STrack[], events: [number, string][] = []): Uint8Array {
  const w = new W();
  hdr(w, 14, 1).u8(events.length ? 1 : 0).u16(durationMs).u32(skeleton);
  if (events.length) { w.u8(events.length); events.forEach(([t, s]) => w.u16(t).u16(s.length + 1).str(s).u8(0)); }
  w.u16(tracks.length);
  tracks.forEach((tr, i) => {
    w.u16(i); s8(w, tr.name); w.f32(1);
    w.u16(tr.keys.filter((k) => k.pos).length).u16(tr.keys.filter((k) => k.rot).length).u16(tr.keys.length);
    for (const k of tr.keys) {
      w.u8((k.pos ? 1 : 0) | (k.rot ? 2 : 0) | 8).u16(k.t);
      k.pos?.forEach((x) => w.f32(x)); k.rot?.forEach((x) => w.f32(x));
    }
  });
  return w.bytes();
}

export function tblFile(names: [string, number][], defaultGroup: number, groups: { folder: string; rid: number; clips: [number, number][] }[]): Uint8Array {
  const w = new W().u16(4).u16(0).u32(names.length);
  names.forEach(([n, id]) => { s8(w, n); w.u16(id); });
  w.u32(defaultGroup).u16(groups.length + 1);
  groups.forEach((g) => { s8(w, g.folder); w.u32(g.rid).u16(g.clips.length); g.clips.forEach(([id, r]) => w.u16(id).u32(r)); });
  return w.bytes();
}

export interface SComp { id: number; body: number; name: string; tag: string; variants: { name: string; cond: string; parts: (SPart & { flags?: number })[] }[]; colors?: SPart[] }
export function rsiaFile(o: {
  bodies: { male: { id: number; name: string; skeleton: number; groups: number[] }[]; female: { id: number; name: string; skeleton: number; groups: number[] }[] };
  bits: { male: number[]; female: number[] };
  items: { male: { id: number; name: string }[][]; female: { id: number; name: string }[][] };
  categories: { name: string; comps: SComp[] }[];
}): Uint8Array {
  const leaf = (tag: string, data: Uint8Array): CNode => ({ tag, data });
  const bodyLeaf = (b: { id: number; name: string; skeleton: number; groups: number[] }) => {
    const w = new W().u16(b.id).u16(b.name.length).str(b.name);
    moaNode(w, { skeleton: b.skeleton, groups: b.groups, parts: [] });
    return leaf('BODY', w.bytes());
  };
  const u32s = (a: number[]) => { const w = new W(); a.forEach((x) => w.u32(x)); return w.bytes(); };
  const clth = (sex: 'male' | 'female'): CNode => ({ tag: sex === 'male' ? 'MALE' : 'FMAL', children: [
    leaf('BCNT', u32s(o.bits[sex])),
    { tag: 'CATS', children: o.items[sex].map((list) => ({ tag: 'CATE', children: list.map((it) => leaf('ARTI', new W().u16(it.id).u16(it.name.length).str(it.name).bytes())) })) },
  ] });
  const data = (c: SComp) => {
    const w = new W().u32(0x0100000a); s32(w, c.name); w.u32(0); s32(w, c.tag); w.u32(c.variants.length);
    for (const v of c.variants) {
      w.u32(0x0100000a); s32(w, v.name); s32(w, v.cond); w.u32(v.parts.length);
      for (const p of v.parts) { w.u32(0x0100000b); partBytes(w, p); w.u32(p.flags ?? 0).u16(0x70); }
    }
    while (w.length < 256) w.u8(0);
    return w.bytes();
  };
  const cats: CNode = { tag: 'CATS', children: o.categories.map((cat, i) => ({ tag: 'CATE', children: [
    leaf('INFO', new W().u32(i).u16(cat.name.length).str(cat.name).bytes()),
    { tag: 'CMPS', children: cat.comps.map((c) => ({ tag: 'COMP', children: [
      leaf('INFO', new W().u16(c.id).bytes()),
      { tag: 'BODS', children: [{ tag: 'BODY', children: [
        leaf('INFO', new W().u16(c.body).bytes()),
        { tag: 'COPS', children: (c.colors ?? []).map((p) => leaf('COPT', partBytes(new W().u32(11).u8(0), p, false).bytes())) },
        leaf('DATA', data(c)),
      ] }] },
    ] })) },
  ] })) };
  return chunkFile('RSIL', [
    { tag: 'ALOC', children: [
      { tag: 'BODS', children: [leaf('BCNT', u32s([3])), { tag: 'MALE', children: o.bodies.male.map(bodyLeaf) }, { tag: 'FMAL', children: o.bodies.female.map(bodyLeaf) }] },
      { tag: 'CLTH', children: [clth('male'), clth('female')] },
    ] },
    cats,
  ]);
}
