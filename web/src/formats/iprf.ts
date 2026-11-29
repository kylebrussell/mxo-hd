import { Reader } from './bin';
import { Chunk, find, parseChunkFile, payload } from './chunk';
import { StaticMesh, VERTEX_FLOATS, VERTEX_FORMAT_PNT } from './mesh';
import type { Quat, Vec3 } from './sid';

/**
 * .iprf interior prefab (floors, rooms, lobbies, elevator cores). Established on all 1,242 .iprf in the 7.6005
 * install (tools/probe-iprf.ts): every file follows this layout byte-exactly.
 *
 * Container: a 0x800-byte table of (u32 offset, u32 size) pairs; pair 0 is (0, 0), the list ends at the first
 * (0, 0) after it. Entries are contiguous from 0x800 and the last one ends at the end of the file.
 *   entry 1:    chunk file 'IPRF' (header: 'IPRF' u32 size u32 10 u32 0x100 u32 0xdabeef02), roots:
 *     IRBH { BOXH per room }   room boxes: u32 n, i16 xMin[n] xMax[n] yMin[n] yMax[n] zMin[n] zMax[n] (x100 units)
 *     RBKT                     (unknown; room buckets)
 *     IPPT { PORT ... }        portals: u16 room?, u16 n, n x f32 vertex[3], f32 plane[4] (when 4 + 12n + 16 bytes)
 *     IPOL { PLIT? }           (almost always empty)
 *     INAV                     nav mesh: u16 polygon count, u16, polygons as in .nav NVPS (see InavPolygon)
 *     BOXH, IPRP, NPLS, IPPL   (collision box tree / room portal refs / nav-poly lists; not decoded)
 *     LITE                     u8 flags, u8 ambient r, g, b (0..255; 10,10,10 in 1,201 of 1,242 files)
 *   entry 2+k:  chunk file for room k (header tag 0, u32 size, u32 6, u32 0, u32 0xdabeef02), roots:
 *     BASE  u16 room index (== k)
 *     PREF  (u16 n, pairs; portal/neighbour references, not decoded)
 *     BLKS { IBLK { BASE  u16 room, f32 min[3], max[3]      (room bounds, prefab-local)
 *                   RMSH { MESH ... }    lit geometry, vertex format 0x33 (40 bytes)
 *                   LMAP { LMAP ... }    8-bit lightmap layers, all the same size within a room
 *                   GSRF { MESH ... } } }  extra surfaces, vertex format 0x13 (32 bytes, no lightmap uv)
 *     PLTS { PLIT ... }  point lights: f32 pos[3], f32 colour[3], f32 intensity?, f32 radius, u32 flags
 *     SLTS { SLIT ... }  spot lights:  f32 pos[3], f32 colour[3], f32 intensity?, f32 radius, u32 flags,
 *                                       f32 quat[4] (x, y, z, w), f32 inner, outer cone angle (radians)
 *     BSPT  (BSP tree, collision; not decoded)
 *
 * MESH leaf (same header as .eprf meshes): u8 material slot, u8 material index (stable per slot within a file),
 *   u16 1 (RMSH) / 0 (GSRF), u32 size, i32 -1, u32 size - 4, u32 vertex count, u32 triangle count,
 *   u32 vertex format, vertices, u16 indices, then a 64-byte trailer: f32 centre[3], f32 half extents[3], 10 x 0.
 *   payload = size + 76. Vertex format 0x33: f32 pos[3], normal[3], uv[2], lightmap uv[2]; 0x13: pos, normal, uv.
 *   Positions are prefab-local (place with the sidi pivot and quarter turn, like an .eprf).
 *
 * LMAP leaf: u16 light group, u32 -1, u16 0, u16 width, u16 height, u32 -1, u32 byte count (= w * h), u32 -1,
 *   then w * h bytes of intensity. The light group is (in 5,268 of 5,361 rooms) the index of the room whose lights
 *   produced that layer: a room's own layer holds its lights, the others are light leaking in through portals.
 *   See lightmapColour() for how the layers are combined.
 *
 * Textures: an iprf names no textures. Mesh `slot` indexes the material tokens of its room in the placement
 * (.sidi IPI room k, 16 tokens; see sidi.ts interiorToken), resolved like exterior prefabs through
 * mergeMaterialLibraries (BASE = diffuse texture rid): 100% of used slots with a token resolve in Slums, Downtown,
 * International and the tutorial; 0.2% of used slots have an empty token.
 *
 * Companion .imap (rid in the IPI record, type 0x3100): 'INMP' u16 1 u16 1, f32 cell size (10), u32 cells x,
 * u32 cells z (covering the iprf's x/z extent), u32 1, u32 4, u32 cell count, then 4-byte cells. Not decoded further
 * (not needed for rendering).
 */
export interface IprfEntry { offset: number; size: number }

export interface IprfMesh extends StaticMesh {
  /** Second header byte; constant for a given slot within one file. */
  materialIndex: number;
  /** Source vertex format: 0x33 (lightmapped) or 0x13. */
  format: number;
  /** 2 floats per vertex (format 0x33), else null. */
  lightmapUv: Float32Array | null;
  centre: Vec3;
  halfExtents: Vec3;
  room: number;
}

export interface IprfLightmap {
  /** Light group (normally the index of the room whose lights made this layer). */
  group: number;
  width: number;
  height: number;
  /** width * height intensity bytes, row-major. */
  pixels: Uint8Array;
}

export interface IprfLight {
  kind: 'point' | 'spot';
  position: Vec3;
  colour: Vec3;
  intensity: number;
  radius: number;
  flags: number;
  /** Spot lights only. */
  rotation?: Quat;
  innerAngle?: number;
  outerAngle?: number;
}

export interface IprfBox { min: Vec3; max: Vec3 }

export interface IprfRoom {
  index: number;
  /** IBLK bounds (prefab-local). */
  min: Vec3;
  max: Vec3;
  /** IRBH boxes for this room (prefab-local, world units). */
  boxes: IprfBox[];
  meshes: IprfMesh[];
  surfaces: IprfMesh[];
  lightmaps: IprfLightmap[];
  lights: IprfLight[];
}

export interface InavPolygon {
  /** a, b, c, d: floor y = -(a x + c z + d) / b (prefab-local). */
  plane: [number, number, number, number];
  /** First vertex (x, z) of each edge. */
  vertices: [number, number][];
  /** Per edge: neighbour region / polygon (0xffff = wall). */
  links: [number, number][];
}

export interface IprfPortal { room: number; vertices: Vec3[]; plane: [number, number, number, number] | null }

export interface Iprf {
  entries: IprfEntry[];
  rooms: IprfRoom[];
  /** All renderable meshes (RMSH then GSRF of every room, in room order). */
  meshes: IprfMesh[];
  /** Highest material slot used + 1 (index into the placement's tokens). */
  materialSlots: number;
  portals: IprfPortal[];
  inav: InavPolygon[] | null;
  ambient: { flags: number; rgb: [number, number, number] };
  /** Root chunk tags of the IPRF entry, for diagnostics. */
  tags: string[];
}

const TABLE_BYTES = 0x800;

export function iprfEntries(bytes: Uint8Array): IprfEntry[] {
  if (bytes.length < TABLE_BYTES) throw new Error(`iprf: ${bytes.length} bytes is shorter than the 0x800-byte table`);
  const r = new Reader(bytes);
  if (r.u32() !== 0 || r.u32() !== 0) throw new Error('iprf: table entry 0 is not (0, 0)');
  const out: IprfEntry[] = [];
  let at = TABLE_BYTES;
  while (r.pos < TABLE_BYTES) {
    const offset = r.u32();
    const size = r.u32();
    if (!offset && !size) break;
    if (offset !== at) throw new Error(`iprf: entry ${out.length + 1} at 0x${offset.toString(16)}, expected 0x${at.toString(16)}`);
    if (offset + size > bytes.length) throw new Error(`iprf: entry ${out.length + 1} overruns the file`);
    out.push({ offset, size });
    at = offset + size;
  }
  if (!out.length) throw new Error('iprf: empty table');
  if (at !== bytes.length) throw new Error(`iprf: ${bytes.length - at} bytes after the last entry`);
  return out;
}

function boxes(p: Uint8Array, scale: number): IprfBox[] {
  const r = new Reader(p);
  const n = r.u32();
  if (4 + 12 * n !== p.length) throw new Error(`iprf: BOXH size ${p.length} does not hold ${n} boxes`);
  const v = Array.from({ length: 6 * n }, () => r.i16() * scale);
  const out: IprfBox[] = [];
  for (let k = 0; k < n; k++) out.push({ min: [v[k], v[2 * n + k], v[4 * n + k]], max: [v[n + k], v[3 * n + k], v[5 * n + k]] });
  return out;
}

function parseMesh(p: Uint8Array, room: number): IprfMesh {
  const r = new Reader(p);
  const slot = r.u8();
  const materialIndex = r.u8();
  r.u16();
  const size = r.u32();
  r.u32();
  r.u32();
  const nv = r.u32();
  const nt = r.u32();
  const format = r.u32();
  const stride = format === 0x33 ? 10 : format === VERTEX_FORMAT_PNT ? 8 : 0;
  if (!stride) throw new Error(`iprf: unsupported vertex format 0x${format.toString(16)}`);
  if (size + 76 !== p.length || 28 + nv * stride * 4 + nt * 6 + 64 !== p.length) throw new Error('iprf: MESH size mismatch');
  const vertices = new Float32Array(nv * VERTEX_FLOATS);
  const lightmapUv = stride === 10 ? new Float32Array(nv * 2) : null;
  for (let i = 0; i < nv; i++) {
    for (let f = 0; f < VERTEX_FLOATS; f++) vertices[i * VERTEX_FLOATS + f] = r.f32();
    if (lightmapUv) { lightmapUv[i * 2] = r.f32(); lightmapUv[i * 2 + 1] = r.f32(); }
  }
  const indices = new Uint16Array(nt * 3);
  for (let i = 0; i < indices.length; i++) {
    const v = r.u16();
    if (v >= nv) throw new Error(`iprf: index ${v} >= vertex count ${nv}`);
    indices[i] = v;
  }
  const centre = r.f32s(3) as Vec3;
  const halfExtents = r.f32s(3) as Vec3;
  return { slot, materialIndex, format, vertexCount: nv, triangleCount: nt, vertices, indices, lightmapUv, centre, halfExtents, room };
}

function parseLightmap(p: Uint8Array): IprfLightmap {
  const r = new Reader(p);
  const group = r.u16();
  r.skip(6);
  const width = r.u16();
  const height = r.u16();
  r.u32();
  const n = r.u32();
  r.u32();
  if (n !== width * height || 24 + n !== p.length) throw new Error(`iprf: LMAP ${width}x${height} with ${n} bytes in ${p.length}`);
  return { group, width, height, pixels: p.subarray(24) };
}

function parseLight(c: Chunk, p: Uint8Array): IprfLight {
  const r = new Reader(p);
  const position = r.f32s(3) as Vec3;
  const colour = r.f32s(3) as Vec3;
  const intensity = r.f32();
  const radius = r.f32();
  const flags = r.u32();
  if (c.tag === 'PLIT') {
    if (p.length !== 36) throw new Error(`iprf: PLIT of ${p.length} bytes`);
    return { kind: 'point', position, colour, intensity, radius, flags };
  }
  if (p.length !== 60) throw new Error(`iprf: SLIT of ${p.length} bytes`);
  const rotation = r.f32s(4) as Quat;
  return { kind: 'spot', position, colour, intensity, radius, flags, rotation, innerAngle: r.f32(), outerAngle: r.f32() };
}

export function parseInav(p: Uint8Array): InavPolygon[] {
  const r = new Reader(p);
  const n = r.u16();
  r.u16();
  const out: InavPolygon[] = [];
  for (let i = 0; i < n; i++) {
    const plane = r.f32s(4) as [number, number, number, number];
    const ne = r.u32();
    if (ne * 20 > r.remaining) throw new Error(`iprf: INAV polygon ${i} edge count ${ne} overruns INAV`);
    const vertices: [number, number][] = [];
    const links: [number, number][] = [];
    for (let k = 0; k < ne; k++) {
      links.push([r.u16(), r.u16()]);
      r.skip(8); // edge normal x, z
      vertices.push([r.f32(), r.f32()]);
    }
    out.push({ plane, vertices, links });
  }
  if (r.remaining) throw new Error(`iprf: ${r.remaining} bytes left after ${n} INAV polygons`);
  return out;
}

function parsePortal(p: Uint8Array): IprfPortal {
  const r = new Reader(p);
  const room = r.u16();
  const n = r.u16();
  if (4 + 12 * n + 16 !== p.length) return { room, vertices: [], plane: null };
  const vertices: Vec3[] = [];
  for (let k = 0; k < n; k++) vertices.push(r.f32s(3) as Vec3);
  return { room, vertices, plane: r.f32s(4) as [number, number, number, number] };
}

export function parseIprf(bytes: Uint8Array): Iprf {
  const entries = iprfEntries(bytes);
  const head = bytes.subarray(entries[0].offset, entries[0].offset + entries[0].size);
  if (String.fromCharCode(head[0], head[1], head[2], head[3]) !== 'IPRF') throw new Error('iprf: entry 1 is not an IPRF chunk file');
  const roots = parseChunkFile(head);
  const irbh = find(roots, 'IRBH');
  if (!irbh) throw new Error('iprf: no IRBH');
  const roomBoxes = irbh.children.filter((c) => c.tag === 'BOXH').map((c) => boxes(payload(head, c), 100));
  if (roomBoxes.length !== entries.length - 1) throw new Error(`iprf: IRBH lists ${roomBoxes.length} rooms, table has ${entries.length - 1}`);
  const inavChunk = find(roots, 'INAV');
  const inav = inavChunk ? parseInav(payload(head, inavChunk)) : null;
  const lite = find(roots, 'LITE');
  const lp = lite && lite.size >= 4 ? payload(head, lite) : new Uint8Array([0, 0, 0, 0]);
  const portals = (find(roots, 'IPPT')?.children ?? []).filter((c) => c.tag === 'PORT').map((c) => parsePortal(payload(head, c)));

  const rooms: IprfRoom[] = [];
  for (let k = 1; k < entries.length; k++) {
    const e = entries[k];
    const b = bytes.subarray(e.offset, e.offset + e.size);
    const rr = parseChunkFile(b);
    const base = find(rr, 'BASE');
    const index = base && base.size >= 2 ? new Reader(payload(b, base)).u16() : k - 1;
    if (index !== k - 1) throw new Error(`iprf: room entry ${k} says room ${index}`);
    const room: IprfRoom = { index, min: [0, 0, 0], max: [0, 0, 0], boxes: roomBoxes[k - 1], meshes: [], surfaces: [], lightmaps: [], lights: [] };
    for (const iblk of (find(rr, 'BLKS')?.children ?? []).filter((c) => c.tag === 'IBLK')) {
      const ib = find(iblk.children, 'BASE');
      if (ib && ib.size === 26) {
        const r = new Reader(payload(b, ib), 2);
        room.min = r.f32s(3) as Vec3;
        room.max = r.f32s(3) as Vec3;
      }
      for (const c of find(iblk.children, 'RMSH')?.children ?? []) if (c.tag === 'MESH' && c.leaf) room.meshes.push(parseMesh(payload(b, c), index));
      for (const c of find(iblk.children, 'GSRF')?.children ?? []) if (c.tag === 'MESH' && c.leaf) room.surfaces.push(parseMesh(payload(b, c), index));
      for (const c of find(iblk.children, 'LMAP')?.children ?? []) if (c.tag === 'LMAP' && c.leaf) room.lightmaps.push(parseLightmap(payload(b, c)));
    }
    for (const group of ['PLTS', 'SLTS']) {
      for (const c of find(rr, group)?.children ?? []) if ((c.tag === 'PLIT' || c.tag === 'SLIT') && c.leaf) room.lights.push(parseLight(c, payload(b, c)));
    }
    rooms.push(room);
  }
  const meshes = rooms.flatMap((r) => [...r.meshes, ...r.surfaces]);
  return {
    entries, rooms, meshes,
    materialSlots: meshes.reduce((a, m) => Math.max(a, m.slot + 1), 0),
    portals, inav,
    ambient: { flags: lp[0], rgb: [lp[1], lp[2], lp[3]] },
    tags: roots.map((c) => c.tag),
  };
}

/**
 * The colour each lightmap layer of `room` is tinted with: the mean colour of the lights of the room named by the
 * layer's group (white when that room has no lights). This is the working hypothesis (evidence in the probe:
 * a room's dominant layer is its own group; neighbours' layers are faint and match portal leakage); the client's
 * exact combine (scale, modulate2x, light switching) is not verified.
 */
export function lightmapColour(iprf: Iprf, group: number): [number, number, number] {
  const lights = iprf.rooms[group]?.lights ?? [];
  if (!lights.length) return [1, 1, 1];
  const c: [number, number, number] = [0, 0, 0];
  for (const l of lights) for (let a = 0; a < 3; a++) c[a] += l.colour[a] / lights.length;
  return c;
}

/**
 * Combine a room's lightmap layers into RGBA8 (ambient + sum of tinted layers, clamped). All layers of a room share
 * one size and one lightmap-uv atlas. Returns null for rooms without lightmaps.
 */
export function bakeRoomLightmap(iprf: Iprf, room: IprfRoom): { width: number; height: number; rgba: Uint8Array } | null {
  if (!room.lightmaps.length) return null;
  const { width, height } = room.lightmaps[0];
  const rgba = new Uint8Array(width * height * 4);
  const amb = iprf.ambient.rgb;
  const sum = new Float32Array(width * height * 3);
  for (let i = 0; i < width * height; i++) for (let a = 0; a < 3; a++) sum[i * 3 + a] = amb[a];
  for (const l of room.lightmaps) {
    if (l.width !== width || l.height !== height) throw new Error('iprf: lightmap layers of one room differ in size');
    const c = lightmapColour(iprf, l.group);
    for (let i = 0; i < width * height; i++) {
      const v = l.pixels[i];
      if (v) for (let a = 0; a < 3; a++) sum[i * 3 + a] += v * c[a];
    }
  }
  for (let i = 0; i < width * height; i++) {
    for (let a = 0; a < 3; a++) rgba[i * 4 + a] = Math.min(255, Math.round(sum[i * 3 + a]));
    rgba[i * 4 + 3] = 255;
  }
  return { width, height, rgba };
}
