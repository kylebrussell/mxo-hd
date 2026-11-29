import { Reader, Inflate, inflateZlib } from './bin';
import { Chunk, find, parseChunkFile, payload, walk } from './chunk';

/**
 * Static meshes shared by props (.prop) and exterior prefabs (.eprf).
 * Vertex format 0x13 (the only one used by static world meshes): 32 bytes =
 *   f32 position[3], f32 normal[3], f32 uv[2]  (LithTech: left-handed, Y up; V grows downwards)
 * Indices: u16 triangle list.
 */
export const VERTEX_FLOATS = 8;
export const VERTEX_FORMAT_PNT = 0x13;

export interface StaticMesh {
  /** Prop: index into the prop's TEXT list. Prefab: material slot (into the placement's material tokens). */
  slot: number;
  vertexCount: number;
  triangleCount: number;
  vertices: Float32Array;
  indices: Uint16Array;
}

function readVertsAndIndices(r: Reader, nv: number, nt: number): { vertices: Float32Array; indices: Uint16Array } {
  r.need(nv * 32 + nt * 6);
  const vertices = new Float32Array(nv * VERTEX_FLOATS);
  for (let i = 0; i < vertices.length; i++) vertices[i] = r.f32();
  const indices = new Uint16Array(nt * 3);
  for (let i = 0; i < indices.length; i++) {
    const v = r.u16();
    if (v >= nv) throw new Error(`mesh: index ${v} >= vertex count ${nv}`);
    indices[i] = v;
  }
  return { vertices, indices };
}

// ---------------------------------------------------------------- .prop (SIMP)

/**
 * .prop: root SIMP node { DIMS leaf: f32 min[3], max[3]; TEXT leaf: u32 n, n x u32 texture rid (0 = none);
 *   MESH node { SMSH leaf per sub-mesh } }.
 * SMSH payload: 12 zero bytes, f32 (-1,-1,-1), u16 texture index, 6 x 0xff, u32 raw size, u32 packed size,
 *   then a zlib stream of: u32 bytes-that-follow, u32 vertex count, u32 triangle count, u32 vertex format,
 *   vertices, indices.
 */
export interface Prop {
  bboxMin: [number, number, number];
  bboxMax: [number, number, number];
  textures: number[];
  meshes: StaticMesh[];
}

export async function parseProp(bytes: Uint8Array, inflate: Inflate = inflateZlib): Promise<Prop> {
  const roots = parseChunkFile(bytes);
  const simp = find(roots, 'SIMP');
  if (!simp) throw new Error('prop: no SIMP root');
  const dims = find(simp.children, 'DIMS');
  const text = find(simp.children, 'TEXT');
  const meshNode = find(simp.children, 'MESH');
  const prop: Prop = { bboxMin: [0, 0, 0], bboxMax: [0, 0, 0], textures: [], meshes: [] };
  if (dims) {
    const r = new Reader(payload(bytes, dims));
    prop.bboxMin = [r.f32(), r.f32(), r.f32()];
    prop.bboxMax = [r.f32(), r.f32(), r.f32()];
  }
  if (text) {
    const r = new Reader(payload(bytes, text));
    const n = r.u32();
    for (let i = 0; i < n; i++) prop.textures.push(r.u32());
  }
  for (const sm of meshNode?.children ?? []) {
    if (sm.tag !== 'SMSH') continue;
    const p = payload(bytes, sm);
    const h = new Reader(p, 24);
    const slot = h.u16();
    h.pos = 32;
    const rawSize = h.u32();
    const packedSize = h.u32();
    const body = p[40] === 0x78 ? await inflate(p.subarray(40, 40 + packedSize)) : p.subarray(40, 40 + rawSize);
    if (body.length !== rawSize) throw new Error(`prop: SMSH inflated to ${body.length}, expected ${rawSize}`);
    const r = new Reader(body);
    const follows = r.u32();
    if (follows + 4 !== body.length) throw new Error('prop: SMSH size field mismatch');
    const nv = r.u32();
    const nt = r.u32();
    const fmt = r.u32();
    if (fmt !== VERTEX_FORMAT_PNT) throw new Error(`prop: unsupported vertex format 0x${fmt.toString(16)}`);
    const { vertices, indices } = readVertsAndIndices(r, nv, nt);
    prop.meshes.push({ slot, vertexCount: nv, triangleCount: nt, vertices, indices });
  }
  return prop;
}

// ---------------------------------------------------------------- .eprf (EPRF)

/**
 * .eprf exterior prefab (building shells, streets, sidewalks, bridges ...). Root chunks:
 *   PLOD node per level of detail { DATA leaf: f32 switch distance; node tag 01 30 00 00 { MESH leaves } }
 *   PDTL, SHDM, SHDV, WTRV (water/walk volumes), GRAS, PPRT (portals), PRJR, TBBT (BSP), BOXH, OCCL (occluders),
 *   EPPL leaf: u16 material slot count, ...
 * MESH payload (uncompressed): u8 slot, u8 slot, u16 0, u32 size, i32 -1, u32 size - 4,
 *   u32 vertex count, u32 triangle count, u32 (unknown), vertices (format 0x13), u16 indices, 64-byte trailer
 *   (bounds). Placeholder meshes start with u16 0x7fff and carry no geometry.
 * Validated on 7,176 meshes from 600 random prefabs: 100% match this layout.
 */
export interface PrefabLod { distance: number; meshes: StaticMesh[] }
export interface Eprf { lods: PrefabLod[]; materialSlots: number }

export function parseEprf(bytes: Uint8Array): Eprf {
  const roots = parseChunkFile(bytes);
  const out: Eprf = { lods: [], materialSlots: 0 };
  for (const lod of roots.filter((c) => c.tag === 'PLOD')) {
    const lods: Chunk[] = lod.children.some((c) => c.tag === 'PLOD') ? lod.children.filter((c) => c.tag === 'PLOD') : [lod];
    for (const l of lods) {
      const data = find(l.children, 'DATA');
      const distance = data && data.size >= 4 ? new Reader(payload(bytes, data)).f32() : 0;
      const meshes: StaticMesh[] = [];
      for (const c of walk(l.children)) {
        if (c.tag !== 'MESH' || !c.leaf) continue;
        const p = payload(bytes, c);
        const r = new Reader(p);
        const slot = r.u16();
        if (slot === 0x7fff) continue;
        r.pos = 16;
        const nv = r.u32();
        const nt = r.u32();
        r.u32();
        if (28 + nv * 32 + nt * 6 + 64 !== p.length) throw new Error('eprf: MESH size mismatch');
        const { vertices, indices } = readVertsAndIndices(r, nv, nt);
        meshes.push({ slot: slot & 0xff, vertexCount: nv, triangleCount: nt, vertices, indices });
      }
      out.lods.push({ distance, meshes });
    }
  }
  const eppl = find(roots, 'EPPL');
  if (eppl && eppl.size >= 2) out.materialSlots = new Reader(payload(bytes, eppl)).u16();
  return out;
}
