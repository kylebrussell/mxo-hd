import { Reader } from './bin';
import { find, parseChunkFile, payload, walk } from './chunk';
import { StaticMesh, VERTEX_FLOATS } from './mesh';
import { Vec3, osidBuffers } from './sid';

/**
 * Baked shadow / lighting data that is renderable. Everything here was measured with tools/probe-light.ts.
 *
 * 1) Prop shadow decals (high confidence on layout and placement, medium on the texture per kind).
 *    Every .sid prop record (buffer 6, and props nested in prefab instances) ends with `u32 kind, u32 n` and
 *    n x 72-byte triangles: 3 x { f32 offset[3], u32 rgba, f32 uv[2] }.
 *      - kind 0 never has triangles; kinds 1, 2, 3 always do (Slums sample: 32,107 / 3,138 / 6,399 / 2,683 records).
 *      - The offsets are relative to the prop's position, already rotated by the prop's own rotation, in the
 *        parent frame (sector-local for buffer-6 props; prefab-local for nested props, so apply the prefab
 *        matrix). The same prop placed with different rotations carries correspondingly rotated offsets.
 *      - y offsets are 0..~11 units: the triangles hug the ground (and kerbs/steps) under the prop.
 *      - rgba is 0xffffffff in every sampled vertex (227,631); uv is 0..1, a projection centred on the prop.
 *      So these are pre-projected ground shadow decals. By the props that carry each kind: 1 = poles / signs /
 *      pedestals, 2 = boxes (vents, electrical boxes, benches, containers), 3 = round things (garbage cans, tyres),
 *      which matches resource/textures/shadows/shadow_prop_pole_fader / shadow_prop_box / shadow_prop_circle.txa
 *      (SHADOW_TEXTURE_BY_KIND; inferred from names, not from client code). The client draws them with
 *      resource/environment/rs_shadow_mesh.rsa (not decoded): render them blended (multiply or alpha) with the
 *      .tsec SHADOW_COLOR at SHADOW_ALPHA for the time of day (0 at night).
 *
 * 2) Prefab shadow meshes, `.shdw` (269 files under resource/prefab_database, e.g. zz_aprt06_s02.shdw):
 *    chunk file root 'SMSH': LODS{ PLOD{ DATA(f32 distance) 01300000{ MESH } }... } STAB 01400000 PCIS{PCIN}.
 *    MESH uses the .eprf MESH layout exactly, but its slot word is 0x7fff (which parseEprf treats as a
 *    placeholder), vertex format 0x13. Medium confidence that they are shadow geometry (by name); how a prefab
 *    instance finds its .shdw is NOT established (the .shdw rid is often the .eprf rid + 1, e.g. 0x38002ea7 ->
 *    0x38002ea8, and only 20 / 269 share the eprf's base name). The eprf SHDM / SHDV chunks are empty nodes in
 *    every sampled prefab (199 / 199), so they carry nothing to render.
 *
 * 3) Interior LITE (.iprf): exactly one 4-byte leaf per file: u8 flag (0/1), then three colour bytes. 1,201 of
 *    1,242 files hold (0x0a, 0x0a, 0x0a); the rest are small tints (0x28,0,0), (0x28,0,0x28), (0,0x28,0) ...
 *    Read as an additive interior ambient in R, G, B order (medium-low confidence on order and use).
 */

export const SHADOW_TEXTURE_BY_KIND: Record<number, number> = {
  1: 0x22000065, // resource/textures/shadows/shadow_prop_pole_fader.txa
  2: 0x22000072, // resource/textures/shadows/shadow_prop_box.txa
  3: 0x22000073, // resource/textures/shadows/shadow_prop_circle.txa
};

export interface ShadowDecal {
  propRid: number;
  kind: number;
  /** SHADOW_TEXTURE_BY_KIND[kind] (0 if unknown). */
  texture: number;
  /** Prop position in the parent frame (sector-local, or prefab-local when prefabIndex >= 0). */
  origin: Vec3;
  /** Index into the .sid prefab instances for nested props; -1 for sector props (buffer 6). */
  prefabIndex: number;
  /** StaticMesh layout (pos, normal, uv); positions = origin + offset, in the parent frame; normal (0, 1, 0). */
  mesh: StaticMesh;
  /** Per-vertex rgba as stored (0xffffffff in every sampled file). */
  colors: Uint32Array;
}

const PROP_RECORD = 80;
const BAKED_TRI = 72;

function readShadowProp(r: Reader, prefabIndex: number, out: ShadowDecal[]): void {
  const start = r.pos;
  r.need(PROP_RECORD);
  const rid = r.u32();
  const origin = r.f32s(3) as Vec3;
  r.pos = start + 72;
  const kind = r.u32();
  const n = r.u32();
  r.need(n * BAKED_TRI);
  if (!n) return;
  const nv = n * 3;
  const vertices = new Float32Array(nv * VERTEX_FLOATS);
  const colors = new Uint32Array(nv);
  const indices = new Uint16Array(nv);
  if (nv > 0x10000) throw new Error('shadow decal: too many vertices for u16 indices');
  for (let i = 0; i < nv; i++) {
    const o = i * VERTEX_FLOATS;
    vertices[o] = origin[0] + r.f32();
    vertices[o + 1] = origin[1] + r.f32();
    vertices[o + 2] = origin[2] + r.f32();
    colors[i] = r.u32();
    vertices[o + 4] = 1;
    vertices[o + 6] = r.f32();
    vertices[o + 7] = r.f32();
    indices[i] = i;
  }
  out.push({
    propRid: rid, kind, texture: SHADOW_TEXTURE_BY_KIND[kind] ?? 0, origin, prefabIndex, colors,
    mesh: { slot: 0, vertexCount: nv, triangleCount: n, vertices, indices },
  });
}

/**
 * All prop shadow decals of a sector .sid. Walks the same records as parseSid (buffer 1 EPI records with their
 * nested props, buffer 6 sector props) but keeps the baked triangles.
 */
export function parseSidShadows(bytes: Uint8Array): ShadowDecal[] {
  const bufs = osidBuffers(bytes);
  const out: ShadowDecal[] = [];
  // buffer 1: exterior prefab instances (layout in sid.ts)
  const r = new Reader(bufs[1]);
  const count = bufs[1].length ? r.u32() : 0;
  for (let i = 0; i < count; i++) {
    r.skip(4 + 18 + 2 + 2 + 4 + 2 + 64);
    const m = r.u32(); r.skip(m * 8);
    const g = r.u32(); r.skip(g * 74);
    const c = r.u32(); r.u32();
    for (let k = 0; k < c; k++) readShadowProp(r, i, out);
    const d = r.u32(); r.skip(d * 12);
    if (r.tag() !== 'ISHD') throw new Error(`shadows: EPI ${i}: expected ISHD`);
    r.skip(4);
    const ishd = r.u32();
    r.skip(4 + ishd);
    if (r.u32() !== 0) throw new Error(`shadows: EPI ${i}: unexpected tail`);
  }
  if (r.pos !== bufs[1].length) throw new Error('shadows: trailing bytes in buffer 1');
  // buffer 6: sector props
  if (bufs[6].length) {
    const p = new Reader(bufs[6]);
    const n = p.u32(); p.u32();
    for (let i = 0; i < n; i++) readShadowProp(p, -1, out);
    if (p.pos !== bufs[6].length) throw new Error('shadows: trailing bytes in buffer 6');
  }
  return out;
}

// ---------------------------------------------------------------- .shdw

export interface ShadowLod { distance: number; meshes: StaticMesh[] }

/** .shdw prefab shadow mesh: LODs of eprf-layout MESH leaves (slot word 0x7fff, so slot is reported as 0). */
export function parseShdw(bytes: Uint8Array): ShadowLod[] {
  const roots = parseChunkFile(bytes);
  const lodsNode = find(roots, 'LODS');
  if (!lodsNode) throw new Error('shdw: no LODS');
  const out: ShadowLod[] = [];
  for (const l of lodsNode.children.filter((c) => c.tag === 'PLOD')) {
    const data = find(l.children, 'DATA');
    const distance = data && data.size >= 4 ? new Reader(payload(bytes, data)).f32() : 0;
    const meshes: StaticMesh[] = [];
    for (const c of walk(l.children)) {
      if (c.tag !== 'MESH' || !c.leaf) continue;
      const p = payload(bytes, c);
      const r = new Reader(p, 16);
      const nv = r.u32(), nt = r.u32();
      const fmt = r.u32();
      if (fmt !== 0x13) throw new Error(`shdw: vertex format 0x${fmt.toString(16)}`);
      if (28 + nv * 32 + nt * 6 + 64 !== p.length) throw new Error('shdw: MESH size mismatch');
      const vertices = new Float32Array(nv * VERTEX_FLOATS);
      for (let i = 0; i < vertices.length; i++) vertices[i] = r.f32();
      const indices = new Uint16Array(nt * 3);
      for (let i = 0; i < indices.length; i++) {
        const v = r.u16();
        if (v >= nv) throw new Error(`shdw: index ${v} >= ${nv}`);
        indices[i] = v;
      }
      meshes.push({ slot: 0, vertexCount: nv, triangleCount: nt, vertices, indices });
    }
    out.push({ distance, meshes });
  }
  return out;
}

// ---------------------------------------------------------------- interior LITE

export interface InteriorLite { flag: number; color: [number, number, number] }

/** The 4-byte LITE payload of an .iprf: u8 flag, u8 r, u8 g, u8 b (order medium-low confidence). */
export function parseInteriorLite(p: Uint8Array): InteriorLite {
  if (p.length !== 4) throw new Error(`LITE: expected 4 bytes, got ${p.length}`);
  return { flag: p[0], color: [p[1] / 255, p[2] / 255, p[3] / 255] };
}
