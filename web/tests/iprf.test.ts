/**
 * Interior prefabs (.iprf) and their sector placements (.sidi). Every fixture is SYNTHETIC: built here from the
 * documented layouts, no game data is read, copied or embedded.
 */
import { describe, expect, it } from 'vitest';
import { bakeRoomLightmap, iprfEntries, lightmapColour, parseIprf } from '../src/formats/iprf';
import { interiorMatrix, interiorToken, parseInteriorInstanceBuffer, parseInteriorInstances } from '../src/formats/sidi';
import { quarterTurnMatrix } from '../src/world/district';
import { CNode, W, chunkFile, quad } from './synth';

// ---------------------------------------------------------------- synthetic .iprf builders
type V = { verts: number[]; idx: number[] };

/** Format 0x33 (pos, normal, uv, lightmap uv) or 0x13 (pos, normal, uv) MESH leaf. */
function iprfMesh(slot: number, materialIndex: number, m: V, fmt: 0x33 | 0x13 = 0x33): CNode {
  const nv = m.verts.length / 8;
  const body = new W();
  for (let i = 0; i < nv; i++) {
    for (let f = 0; f < 8; f++) body.f32(m.verts[i * 8 + f]);
    if (fmt === 0x33) body.f32(m.verts[i * 8 + 6] * 0.5).f32(m.verts[i * 8 + 7] * 0.5);
  }
  for (const i of m.idx) body.u16(i);
  const b = body.bytes();
  const size = 16 + b.length;
  const w = new W().u8(slot).u8(materialIndex).u16(fmt === 0x33 ? 1 : 0).u32(size).u32(0xffffffff).u32(size - 4)
    .u32(nv).u32(m.idx.length / 3).u32(fmt).raw(b);
  [50, 0, 50, 50, 0, 50].forEach((v) => w.f32(v));
  for (let i = 0; i < 10; i++) w.f32(0);
  return { tag: 'MESH', data: w.bytes(), flags: 2 };
}

function lmap(group: number, w: number, h: number, fill: (i: number) => number): CNode {
  const d = new W().u16(group).u32(0xffffffff).u16(0).u16(w).u16(h).u32(0xffffffff).u32(w * h).u32(0xffffffff);
  for (let i = 0; i < w * h; i++) d.u8(fill(i));
  return { tag: 'LMAP', data: d.bytes() };
}

function plit(pos: number[], colour: number[]): CNode {
  const w = new W(); [...pos, ...colour, 0.2, 800].forEach((v) => w.f32(v)); w.u32(0);
  return { tag: 'PLIT', data: w.bytes(), flags: 2 };
}

function slit(pos: number[], colour: number[]): CNode {
  const w = new W(); [...pos, ...colour, 0.7, 500].forEach((v) => w.f32(v)); w.u32(3);
  [Math.SQRT1_2, 0, 0, Math.SQRT1_2, Math.PI / 4, Math.PI / 2].forEach((v) => w.f32(v));
  return { tag: 'SLIT', data: w.bytes(), flags: 1 };
}

/** BOXH: u32 n, i16 xMin[n] xMax[n] yMin[n] yMax[n] zMin[n] zMax[n] (hundreds of units). */
function boxh(boxes: number[][]): CNode {
  const w = new W().u32(boxes.length);
  for (const axis of [0, 3, 1, 4, 2, 5]) for (const b of boxes) w.i16(b[axis]);
  return { tag: 'BOXH', data: w.bytes(), flags: 1 };
}

function inav(polys: { y: number; verts: [number, number][] }[]): CNode {
  const w = new W().u16(polys.length).u16(0);
  for (const p of polys) {
    [0, 1, 0, -p.y].forEach((v) => w.f32(v));
    w.u32(p.verts.length);
    for (const [x, z] of p.verts) w.u16(0xffff).u16(0).f32(0).f32(1).f32(x).f32(z);
  }
  return { tag: 'INAV', data: w.bytes(), flags: 1 };
}

interface SynthRoom { meshes: CNode[]; surfaces?: CNode[]; lmaps?: CNode[]; lights?: CNode[]; min?: number[]; max?: number[] }

function iprfFile(rooms: SynthRoom[], opts: { lite?: number[]; inavNode?: CNode; boxes?: number[][][] } = {}): Uint8Array {
  const head = chunkFile('IPRF', [
    { tag: 'IRBH', children: rooms.map((_, k) => boxh(opts.boxes?.[k] ?? [[0, 0, 0, 1, 4, 1]])) },
    { tag: 'RBKT', data: new Uint8Array(4), flags: 1 },
    { tag: 'IPPT', children: [{ tag: 'PORT', data: (() => { const w = new W().u16(0).u16(4); [0, 0, 0, 0, 300, 0, 0, 300, 100, 0, 0, 100, 1, 0, 0, 0].forEach((v) => w.f32(v)); return w.bytes(); })(), flags: 2 }] },
    { tag: 'IPOL', children: [] },
    opts.inavNode ?? inav([{ y: 0, verts: [[0, 0], [100, 0], [100, 100], [0, 100]] }]),
    { tag: 'LITE', data: new Uint8Array(opts.lite ?? [0, 10, 10, 10]) },
  ]);
  const files = [head, ...rooms.map((r, k) => {
    const base = new W().u16(k); [...(r.min ?? [0, 0, 0]), ...(r.max ?? [100, 400, 100])].forEach((v) => base.f32(v));
    return chunkFile('\0\0\0\0', [
      { tag: 'BASE', data: new W().u16(k).bytes() },
      { tag: 'PREF', data: new W().u16(0).bytes() },
      { tag: 'BLKS', children: [{ tag: 'IBLK', children: [
        { tag: 'BASE', data: base.bytes() },
        { tag: 'RMSH', children: r.meshes },
        { tag: 'LMAP', children: r.lmaps ?? [] },
        { tag: 'GSRF', children: r.surfaces ?? [] },
      ] }] },
      { tag: 'PLTS', children: (r.lights ?? []).filter((l) => l.tag === 'PLIT') },
      { tag: 'SLTS', children: (r.lights ?? []).filter((l) => l.tag === 'SLIT') },
      { tag: 'BSPT', data: new Uint8Array(8), flags: 3 },
    ]);
  })];
  const table = new W().u32(0).u32(0);
  let at = 0x800;
  for (const f of files) { table.u32(at).u32(f.length); at += f.length; }
  while (table.length < 0x800) table.u8(0);
  for (const f of files) table.raw(f);
  return table.bytes();
}

const twoRooms = () => iprfFile([
  {
    meshes: [iprfMesh(4, 0, quad(100)), iprfMesh(6, 1, quad(50, 400))],
    surfaces: [iprfMesh(2, 3, quad(10, 200), 0x13)],
    lmaps: [lmap(0, 4, 2, (i) => i * 10), lmap(1, 4, 2, () => 100)],
    lights: [plit([50, 130, 50], [1, 0.5, 0]), slit([50, 300, 50], [1, 0.5, 0])],
  },
  { meshes: [iprfMesh(5, 2, quad(30))], lmaps: [lmap(1, 2, 2, () => 200)], lights: [plit([0, 0, 0], [0, 0, 1])], min: [100, 0, 0], max: [200, 400, 100] },
], { lite: [1, 20, 30, 40], boxes: [[[0, 0, 0, 1, 4, 1], [1, 0, 0, 2, 4, 1]], [[1, 0, 0, 2, 4, 1]]] });

describe('iprf', () => {
  it('reads the entry table, rooms, meshes, lightmaps, lights, INAV and ambient', () => {
    const bytes = twoRooms();
    const p = parseIprf(bytes);
    expect(p.entries.length).toBe(3);
    expect(p.entries[0].offset).toBe(0x800);
    expect(p.entries[2].offset + p.entries[2].size).toBe(bytes.length);
    expect(p.tags).toEqual(['IRBH', 'RBKT', 'IPPT', 'IPOL', 'INAV', 'LITE']);
    expect(p.ambient).toEqual({ flags: 1, rgb: [20, 30, 40] });
    expect(p.rooms.map((r) => r.index)).toEqual([0, 1]);
    const [r0, r1] = p.rooms;
    expect(r0.boxes).toEqual([{ min: [0, 0, 0], max: [100, 400, 100] }, { min: [100, 0, 0], max: [200, 400, 100] }]);
    expect(r1.min).toEqual([100, 0, 0]);
    expect(r1.max).toEqual([200, 400, 100]);
    expect(r0.meshes.map((m) => [m.slot, m.materialIndex, m.format, m.vertexCount, m.triangleCount])).toEqual([[4, 0, 0x33, 4, 2], [6, 1, 0x33, 4, 2]]);
    expect(r0.surfaces.map((m) => [m.slot, m.format, m.lightmapUv])).toEqual([[2, 0x13, null]]);
    const m = r0.meshes[1];
    expect(Array.from(m.vertices.subarray(8, 16))).toEqual([50, 400, 0, 0, 1, 0, 1, 0]);
    expect(Array.from(m.lightmapUv!)).toEqual([0, 0, 0.5, 0, 0.5, 0.5, 0, 0.5]);
    expect(Array.from(m.indices)).toEqual([0, 1, 2, 0, 2, 3]);
    expect(m.centre).toEqual([50, 0, 50]);
    expect(m.room).toBe(0);
    expect(p.meshes.map((x) => [x.room, x.slot])).toEqual([[0, 4], [0, 6], [0, 2], [1, 5]]);
    expect(p.materialSlots).toBe(7);
    expect(r0.lightmaps.map((l) => [l.group, l.width, l.height, l.pixels[3]])).toEqual([[0, 4, 2, 30], [1, 4, 2, 100]]);
    expect(r0.lights[0]).toMatchObject({ kind: 'point', position: [50, 130, 50], radius: 800, flags: 0 });
    expect(r0.lights[1]).toMatchObject({ kind: 'spot', radius: 500, flags: 3 });
    expect(r0.lights[1].outerAngle).toBeCloseTo(Math.PI / 2);
    expect(p.inav).toHaveLength(1);
    expect(p.inav![0].vertices).toEqual([[0, 0], [100, 0], [100, 100], [0, 100]]);
    expect(p.inav![0].links[0]).toEqual([0xffff, 0]);
    expect(p.portals[0].vertices).toHaveLength(4);
    expect(p.portals[0].plane).toEqual([1, 0, 0, 0]);
  });

  it('combines lightmap layers with the light colours of the group room plus ambient', () => {
    const p = parseIprf(twoRooms());
    expect(lightmapColour(p, 0)).toEqual([1, 0.5, 0]);
    expect(lightmapColour(p, 1)).toEqual([0, 0, 1]);
    expect(lightmapColour(p, 9)).toEqual([1, 1, 1]);
    const b = bakeRoomLightmap(p, p.rooms[0])!;
    expect([b.width, b.height]).toEqual([4, 2]);
    // texel 3: ambient (20,30,40) + 30 * (1, 0.5, 0) + 100 * (0, 0, 1)
    expect(Array.from(b.rgba.subarray(12, 16))).toEqual([50, 45, 140, 255]);
    const none = parseIprf(iprfFile([{ meshes: [iprfMesh(0, 0, quad())] }]));
    expect(bakeRoomLightmap(none, none.rooms[0])).toBeNull();
  });

  it('rejects malformed containers and chunks', () => {
    const good = twoRooms();
    const dv = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
    const gap = good.slice(); dv(gap).setUint32(16, dv(gap).getUint32(16, true) + 4, true);
    expect(() => iprfEntries(gap)).toThrow(/expected/);
    expect(() => iprfEntries(new Uint8Array([...good, 0]))).toThrow(/after the last entry/);
    expect(() => iprfEntries(good.subarray(0, 0x400))).toThrow(/shorter/);
    const notZero = good.slice(); notZero[0] = 1;
    expect(() => iprfEntries(notZero)).toThrow(/entry 0/);
    // bad vertex index, bad mesh size, unknown vertex format, bad lightmap size
    const badIdx = iprfFile([{ meshes: [iprfMesh(0, 0, { ...quad(), idx: [0, 1, 7] })] }]);
    expect(() => parseIprf(badIdx)).toThrow(/index 7/);
    const mesh = iprfMesh(0, 0, quad());
    const short = { ...mesh, data: mesh.data!.subarray(0, mesh.data!.length - 4) };
    expect(() => parseIprf(iprfFile([{ meshes: [short] }]))).toThrow(/size mismatch/);
    const fmt = mesh.data!.slice(); fmt[24] = 0x17;
    expect(() => parseIprf(iprfFile([{ meshes: [{ ...mesh, data: fmt }] }]))).toThrow(/vertex format 0x17/);
    const lm = lmap(0, 4, 4, () => 1);
    const lmShort = { ...lm, data: lm.data!.subarray(0, lm.data!.length - 1) };
    expect(() => parseIprf(iprfFile([{ meshes: [], lmaps: [lmShort] }]))).toThrow(/LMAP/);
    const nav = inav([{ y: 0, verts: [[0, 0], [1, 0], [1, 1]] }]);
    const navLong = { ...nav, data: new Uint8Array([...nav.data!, 0, 0]) };
    expect(() => parseIprf(iprfFile([{ meshes: [] }], { inavNode: navLong }))).toThrow(/INAV/);
  });

  it('refuses a table whose IRBH room count differs from its room entries', () => {
    const one = iprfFile([{ meshes: [] }]);
    // splice a second (empty) room entry into the table without an IRBH box for it
    const extra = chunkFile('\0\0\0\0', [{ tag: 'BASE', data: new W().u16(1).bytes() }]);
    const w = new W().raw(one.subarray(0, 0x18)).u32(one.length).u32(extra.length);
    while (w.length < 0x800) w.u8(0);
    w.raw(one.subarray(0x800)).raw(extra);
    expect(() => parseIprf(w.bytes())).toThrow(/IRBH lists 1 rooms, table has 2/);
  });
});

// ---------------------------------------------------------------- synthetic .sidi builders
interface SynthIpi {
  rid: number; pivot: [number, number, number]; size: [number, number, number]; rot: number; imap: number;
  gos?: number; extra26?: number; props?: number; e8?: number; e2?: number;
  rooms: { tokens: string[]; id: number }[]; boxes?: number[][]; trailing?: number;
}

function ishdBlock(w: W, payload: Uint8Array) { w.tag('ISHD').u32(0x101).u32(payload.length).u32(0xffffffff).raw(payload); }

function ipiRecord(w: W, e: SynthIpi) {
  w.u32(e.rid);
  const p = e.pivot.map((v) => v / 10), s = e.size.map((v) => v / 10);
  [...p, ...p, p[0] + s[0], p[1] + s[1], p[2] + s[2]].forEach((v) => w.i16(v));
  w.u16(e.rot).u16(0).u32(e.imap).u16(34);
  w.u32(e.gos ?? 0); for (let i = 0; i < (e.gos ?? 0); i++) { w.u32(359).u32(i + 1).f32(10).f32(20).f32(30).f32(0).f32(0).f32(0).f32(1); for (let k = 0; k < 74 - 36; k++) w.u8(0); }
  w.u32(e.extra26 ?? 0); for (let i = 0; i < (e.extra26 ?? 0) * 26; i++) w.u8(i & 0xff);
  w.u32(e.props ?? 0).u32(8);
  for (let i = 0; i < (e.props ?? 0); i++) {
    w.u32(0x82000000 + i); [i, 0, 0, 0, 0, 0, 1, -1, -1, -1, 1, 1, 1].forEach((v) => w.f32(v));
    w.tag('~2ab').tag('\0\0\0\0').tag('\0\0\0\0').tag('\0\0\0\0').u32(0).u32(0);
  }
  w.u32(e.e8 ?? 0); for (let i = 0; i < (e.e8 ?? 0); i++) w.u16(0).u16(0xffff).u32(0xffffffff);
  w.u32(e.e2 ?? 0); for (let i = 0; i < (e.e2 ?? 0); i++) w.u16(0);
  w.u32(e.rooms.length);
  for (const r of e.rooms) {
    for (let t = 0; t < 16; t++) w.tag(r.tokens[t] ?? '\0\0\0\0');
    w.u8(0x1b).u16(0).u16(r.id).u16(0xffff);
    ishdBlock(w, new W().tag('ISPI').u32(0x101).u32(4).u32(0xffffffff).tag('TDoj').bytes());
  }
  const boxes = e.boxes ?? [];
  w.u32(boxes.length);
  for (const axis of [0, 3, 1, 4, 2, 5]) for (const b of boxes) w.i16(b[axis]);
  w.u32(e.trailing ?? 0); for (let i = 0; i < (e.trailing ?? 0); i++) ishdBlock(w, new Uint8Array([1, 0, 0, 0, 0x63, 0]));
}

function ipiBuffer(recs: SynthIpi[]): Uint8Array {
  const w = new W().u32(recs.length);
  for (const r of recs) ipiRecord(w, r);
  return w.bytes();
}

function sidiFile(buf0: Uint8Array, buf1 = new Uint8Array(0)): Uint8Array {
  const head = new W().tag('OSID').u32(0x115).u32(0).u32(0x20);
  while (head.length < 0x20) head.u8(0);
  const bufs = [buf0, buf1, ...Array.from({ length: 8 }, () => new Uint8Array(0))];
  for (const b of bufs) { const at = head.length; head.u32(b.length).u32(at + 8).raw(b); }
  return head.bytes();
}

const recA: SynthIpi = {
  rid: 0x0c008b32, pivot: [18800, 200, 14600], size: [800, 400, 1400], rot: 1, imap: 0x0c008b33, gos: 2, extra26: 1, props: 3, e8: 2, e2: 3,
  rooms: [{ tokens: ['~0jr', '', '~1LG'], id: 0 }, { tokens: ['~2iO'], id: 1 }], boxes: [[188, 2, 146, 196, 6, 160], [190, 2, 150, 192, 4, 152]], trailing: 2,
};
const recB: SynthIpi = { rid: 0x38005eae, pivot: [600, 2600, 4300], size: [600, 400, 600], rot: 2, imap: 0x38005eaf, rooms: [{ tokens: [], id: 2 }] };

describe('sidi interior instances', () => {
  it('walks IPI records byte-exactly', () => {
    const list = parseInteriorInstances(sidiFile(ipiBuffer([recA, recB])));
    expect(list).toHaveLength(2);
    const [a, b] = list;
    expect(a).toMatchObject({ rid: 0x0c008b32, rotation: 1, imap: 0x0c008b33, flags: 34, pivot: [18800, 200, 14600], boxMin: [18800, 200, 14600], boxMax: [19600, 600, 16000] });
    expect(a.gameObjects.map((g) => [g.goid, g.staticId, g.position])).toEqual([[359, 1, [10, 20, 30]], [359, 2, [10, 20, 30]]]);
    expect(a.props.map((p) => [p.rid, p.tokens[0]])).toEqual([[0x82000000, '~2ab'], [0x82000001, '~2ab'], [0x82000002, '~2ab']]);
    expect(a.rooms.map((r) => [r.kind, r.instanceId, r.tokens[0], r.tokens[2]])).toEqual([[0x1b, 0, '~0jr', '~1LG'], [0x1b, 1, '~2iO', '']]);
    expect(a.tokens).toBe(a.rooms[0].tokens);
    expect(interiorToken(a, 1, 0)).toBe('~2iO');
    expect(interiorToken(a, 0, 1)).toBe('');
    expect(interiorToken(a, 5, 0)).toBe('');
    expect(String.fromCharCode(...a.rooms[0].properties.subarray(16, 20))).toBe('TDoj');
    expect(a.boxes).toEqual([{ min: [18800, 200, 14600], max: [19600, 600, 16000] }, { min: [19000, 200, 15000], max: [19200, 400, 15200] }]);
    expect(a.trailingProperties).toHaveLength(2);
    expect(b).toMatchObject({ rid: 0x38005eae, rotation: 2, boxes: [], trailingProperties: [] });
    expect(parseInteriorInstances(sidiFile(new W().u32(0).bytes()))).toEqual([]);
    expect(parseInteriorInstanceBuffer(new Uint8Array(0))).toEqual([]);
  });

  it('places interiors like exterior prefabs (quarter turn, pivot, sector corner)', () => {
    const [a] = parseInteriorInstances(sidiFile(ipiBuffer([recA])));
    const m = interiorMatrix(a, [22000, 0, 10000]);
    expect(Array.from(m)).toEqual(Array.from(quarterTurnMatrix(1, [18800 + 22000, 200, 14600 + 10000])));
    // local (100, 50, 0) turned once -> (0, 50, -100)
    const x = m[0] * 100 + m[1] * 50 + m[2] * 0 + m[3], z = m[8] * 100 + m[9] * 50 + m[10] * 0 + m[11];
    expect([x, z]).toEqual([40800, 24500]);
    for (let r = 0; r < 4; r++) expect(Array.from(interiorMatrix({ pivot: [1, 2, 3], rotation: r }, [10, 99, 20]))).toEqual(Array.from(quarterTurnMatrix(r, [11, 2, 23])));
  });

  it('throws on desync instead of returning garbage', () => {
    const buf = ipiBuffer([recA, recB]);
    expect(() => parseInteriorInstanceBuffer(new Uint8Array([...buf, 0]))).toThrow(/bytes left/);
    expect(() => parseInteriorInstanceBuffer(buf.subarray(0, buf.length - 3))).toThrow();
    // claim one more record than present
    const more = buf.slice(); more[0] = 3;
    expect(() => parseInteriorInstanceBuffer(more)).toThrow();
    // a bad rotation word
    const rot = buf.slice(); rot[4 + 22] = 7;
    expect(() => parseInteriorInstanceBuffer(rot)).toThrow(/bad rotation/);
    // a game-object count that cannot fit
    const go = buf.slice(); new DataView(go.buffer).setUint32(4 + 32, 0x10000, true);
    expect(() => parseInteriorInstanceBuffer(go)).toThrow(/game object count/);
    // shift the room block by one byte: the ISHD tag no longer lines up
    const w = new W().u32(1); ipiRecord(w, { ...recB, rooms: [] });
    const noRooms = w.bytes();
    const one = new DataView(noRooms.buffer).getUint32(noRooms.length - 12, true);
    expect(one).toBe(0); // the room count of recB-without-rooms
    const fake = noRooms.slice(); new DataView(fake.buffer).setUint32(noRooms.length - 12, 1, true);
    expect(() => parseInteriorInstanceBuffer(fake)).toThrow();
    // non-empty buffer 1
    expect(() => parseInteriorInstances(sidiFile(buf, new Uint8Array(4)))).toThrow(/buffer 1/);
  });
});
