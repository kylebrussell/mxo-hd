import { Reader } from './bin';
import { find, parseChunkFile, payload } from './chunk';
import { StaticMesh, VERTEX_FLOATS } from './mesh';

/**
 * .slod: per-sector far-LOD mesh ("sector LOD"). One loose-in-pack chunk file per sector, next to the sector's
 * .sid/.sidi/.ssr/.nav/.cod with the same base name (resource/worlds/final_world/slums/slums_527.slod).
 *
 * Layout (established on every .slod of Slums + Downtown + International + Tutorial, see tools/probe-slod.ts):
 *   chunk file, root tag 'SLOD' (0x20-byte header, magic 0xdabeef02)
 *   HEDR  node, 0 children, empty
 *   RMSH  leaf, flags 0 (never compressed):
 *     u32 size - 4, u32 size - 8          (bytes that follow each field; consistency check only)
 *     u32 vertex count, u32 triangle count
 *     u32 1                               (always 1 in the install; treated as a version / mesh count)
 *     vertexCount x f32 position[3]       (SECTOR-LOCAL, the same frame as the .sid prefab pivots:
 *                                          world = local + (sector.min.x, 0, sector.min.z); LithTech units,
 *                                          left-handed, Y up, 1 unit ~ 1 cm)
 *     triangleCount x u16[3]              (triangle list)
 *   An empty sector has nv = nt = 0 (a 76-byte file).
 *
 * There are no normals, UVs, colours, textures or material slots: a slod is an untextured silhouette of the
 * sector (building tops/volumes). parseSlod expands it to the StaticMesh layout used elsewhere
 * (8 floats: pos[3], normal[3], uv[2]) with smooth area-weighted vertex normals and uv = 0, and texture 0.
 * Winding matches the .eprf meshes: (b - a) x (c - a) points outwards (checked: on eprf meshes it agrees with the
 * stored normal for 99.9% of triangles; on slods 88% of horizontal faces point up, i.e. roofs), so the computed
 * normals face out and the same cull mode as LOD0 applies. Positions are left sector-local; use slodWorldOffset.
 * The renderer should draw it flat-coloured (e.g. a dark grey lit by the sun direction, then fogged), only for
 * sectors beyond the LOD0 load radius.
 *
 * Finding a sector's slod: there is no slod rid in the .metr record and the rid is not a fixed offset from the
 * sector's other rids (sid + 5 for ~95% of Slums, but not reliably; neighbouring sectors interleave). The
 * reliable route is the path: `SectorInfo.path + '.slod'` looked up in rezmap.lta (text; rids there are correct
 * even where pack ordinals are stale). Every sector of Slums (1,493), Downtown (792), International (391) and
 * Tutorial (36) resolves this way. Use {@link slodRidsFromLta} once, then `index.get(sector.path.toLowerCase())`.
 */
export interface Slod {
  /** Zero or one mesh (absent for empty sectors). slot = 0, sector-local positions. */
  meshes: SlodMesh[];
  /** Sector-local bounds of the vertices (all zero when empty). */
  min: [number, number, number];
  max: [number, number, number];
}

export interface SlodMesh extends StaticMesh {
  /** Texture rid: always 0, slods carry no texture or material reference. */
  texture: number;
}

export function parseSlod(bytes: Uint8Array): Slod {
  if (bytes.length < 4 || String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== 'SLOD') {
    throw new Error('slod: missing SLOD header');
  }
  const roots = parseChunkFile(bytes);
  const out: Slod = { meshes: [], min: [0, 0, 0], max: [0, 0, 0] };
  const meshes = roots.filter((c) => c.tag === 'RMSH');
  if (!meshes.length && !find(roots, 'HEDR')) throw new Error('slod: no HEDR or RMSH chunk');
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const c of meshes) {
    if (!c.leaf) throw new Error('slod: RMSH is not a leaf');
    const p = payload(bytes, c);
    const r = new Reader(p);
    const a = r.u32(), b = r.u32();
    if (a + 4 !== p.length || b + 8 !== p.length) throw new Error('slod: RMSH size fields disagree with chunk size');
    const nv = r.u32(), nt = r.u32();
    r.u32(); // always 1
    if (20 + nv * 12 + nt * 6 !== p.length) throw new Error(`slod: RMSH holds ${p.length} bytes, expected ${20 + nv * 12 + nt * 6}`);
    if (nv > 0xffff + 1) throw new Error('slod: vertex count exceeds u16 index range');
    if (nv === 0 || nt === 0) continue;
    const pos = new Float32Array(nv * 3);
    for (let i = 0; i < pos.length; i++) pos[i] = r.f32();
    const indices = new Uint16Array(nt * 3);
    for (let i = 0; i < indices.length; i++) {
      const v = r.u16();
      if (v >= nv) throw new Error(`slod: index ${v} >= vertex count ${nv}`);
      indices[i] = v;
    }
    const vertices = expandPositions(pos, indices);
    for (let i = 0; i < nv; i++) {
      for (let k = 0; k < 3; k++) { const x = pos[i * 3 + k]; if (x < lo[k]) lo[k] = x; if (x > hi[k]) hi[k] = x; }
    }
    out.meshes.push({ slot: 0, texture: 0, vertexCount: nv, triangleCount: nt, vertices, indices });
  }
  if (out.meshes.length) { out.min = [lo[0], lo[1], lo[2]]; out.max = [hi[0], hi[1], hi[2]]; }
  return out;
}

/** Translation that takes slod positions to world space (the sector origin used for prefab placement). */
export function slodWorldOffset(sector: { min: [number, number, number] }): [number, number, number] {
  return [sector.min[0], 0, sector.min[2]];
}

/** Positions (3 floats) to the 8-float StaticMesh layout with area-weighted smooth normals and uv = 0. */
function expandPositions(pos: Float32Array, indices: Uint16Array): Float32Array {
  const nv = pos.length / 3;
  const n = new Float32Array(nv * 3);
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    // u x v; consistent with the winding of the source, whatever it is (renderer may need to flip / cull none)
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const i of [a, b, c]) { n[i] += nx; n[i + 1] += ny; n[i + 2] += nz; }
  }
  const out = new Float32Array(nv * VERTEX_FLOATS);
  for (let i = 0; i < nv; i++) {
    const x = n[i * 3], y = n[i * 3 + 1], z = n[i * 3 + 2];
    const len = Math.hypot(x, y, z);
    out[i * 8] = pos[i * 3]; out[i * 8 + 1] = pos[i * 3 + 1]; out[i * 8 + 2] = pos[i * 3 + 2];
    if (len > 0) { out[i * 8 + 3] = x / len; out[i * 8 + 4] = y / len; out[i * 8 + 5] = z / len; }
    else out[i * 8 + 4] = 1;
  }
  return out;
}

/**
 * Index of .slod rids by sector path, from the text of rezmap.lta (lines `RID TYPE "path" ...`).
 * Keys are the lower-case path without the extension, matching `SectorInfo.path.toLowerCase()`.
 */
export function slodRidsFromLta(lta: string): Map<string, number> {
  const out = new Map<string, number>();
  const re = /^([0-9A-Fa-f]{8}) [0-9A-Fa-f]{8} "([^"]+)\.slod"/gm;
  for (const m of lta.matchAll(re)) out.set(m[2].replace(/\\/g, '/').toLowerCase(), parseInt(m[1], 16) >>> 0);
  return out;
}
