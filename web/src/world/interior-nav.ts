/**
 * Interior nav: the floor prefabs (.iprf) a sector's .sidi places, and the INAV nav mesh inside each prefab.
 *
 * How the server numbers them (mxo-hd hds/world/Structures/NavMesh.cs, research/world-data/navmesh.py; read-only):
 * the k-th prefab placed by the sector's .sidi is region (outdoor region count + k), and the polygon is the index in
 * that prefab's INAV mesh, after undoing the placement's pivot and quarter turns. Retail's own-view records agree
 * (65 of 65 interior records, mxo-hd's WORLD-DATA notes).
 *
 * .sidi buffer 0 (interior prefab instances), walked record by record. The layout is the one Stage 1 established on
 * every .sidi of the install (stage1 branch src/formats/sidi.ts; this is a minimal copy for nav so the two branches
 * don't depend on each other at runtime: only the first 24 bytes of each record are kept, the rest is skipped):
 *   u32 count, then per record:
 *   u32 prefab rid, i16 pivot[3], boxMin[3], boxMax[3] (tens of units, sector-local), u16 rotation, u16 0,
 *   u32 .imap rid, u16 flags, u32 n + n x 74 bytes, u32 a + a x 26, u32 c + u32 + c x prop record,
 *   u32 m + m x 8, u32 k + k x 2, u32 r + r x (16 x char[4] + u8 + u16 + u16 + u16 + ISHD block),
 *   u32 b + b x 12 (six i16 arrays), u32 t + t x ISHD block.
 *
 * .iprf: a 0x800-byte table of (u32 offset, u32 size); entry 1 is the 'IPRF' chunk file whose root 'INAV' chunk holds
 * u16 polygon count, u16, then polygons exactly as in a .nav NVPS (plane, u32 edge count, 20-byte edges), in prefab-local
 * x / z / y.
 */
import { Reader } from '../formats/bin';
import { find, parseChunkFile, payload } from '../formats/chunk';
import { osidBuffers, readPropRecord } from '../formats/sid';
import type { NavEdge, NavPolygon } from './nav';

export interface InteriorPlacement {
  rid: number;
  /** World units, sector-local. */
  pivot: [number, number, number];
  boxMin: [number, number, number];
  boxMax: [number, number, number];
  /** Quarter turns: prefab (x, z) -> 0 (x, z), 1 (z, -x), 2 (-x, -z), 3 (-z, x). */
  rotation: number;
}

function skipIshd(r: Reader) {
  if (r.tag() !== 'ISHD') throw new Error(`sidi: expected ISHD at 0x${(r.pos - 4).toString(16)}`);
  r.u32();
  const size = r.u32();
  r.u32();
  r.skip(size);
}

function count(r: Reader, unit: number): number {
  const n = r.u32();
  if (n * unit > r.remaining) throw new Error(`sidi: count ${n} at 0x${(r.pos - 4).toString(16)} overruns the buffer`);
  return n;
}

/** The interior prefab placements of a .sidi buffer 0, in file order (index k = interior region outdoor + k). */
export function parseInteriorPlacementBuffer(buf: Uint8Array): InteriorPlacement[] {
  if (!buf.length) return [];
  const r = new Reader(buf);
  const n = r.u32();
  const out: InteriorPlacement[] = [];
  for (let i = 0; i < n; i++) {
    const rid = r.u32();
    const s = Array.from({ length: 9 }, () => r.i16() * 10);
    const rotation = r.u16();
    if (rotation > 3 || r.u16() !== 0) throw new Error(`sidi: placement ${i}: bad rotation`);
    r.u32(); // .imap rid
    r.u16(); // flags
    r.skip(count(r, 74) * 74);
    r.skip(count(r, 26) * 26);
    const c = count(r, 80);
    r.u32();
    for (let k = 0; k < c; k++) readPropRecord(r);
    r.skip(count(r, 8) * 8);
    r.skip(count(r, 2) * 2);
    const rooms = count(r, 87);
    for (let k = 0; k < rooms; k++) { r.skip(64 + 1 + 2 + 2 + 2); skipIshd(r); }
    r.skip(count(r, 12) * 12);
    const t = count(r, 16);
    for (let k = 0; k < t; k++) skipIshd(r);
    out.push({ rid, pivot: [s[0], s[1], s[2]], boxMin: [s[3], s[4], s[5]], boxMax: [s[6], s[7], s[8]], rotation });
  }
  if (r.pos !== buf.length) throw new Error(`sidi: ${buf.length - r.pos} bytes after ${n} placements`);
  return out;
}

export function parseInteriorPlacements(sidi: Uint8Array): InteriorPlacement[] {
  return parseInteriorPlacementBuffer(osidBuffers(sidi)[0]);
}

/** Polygons in NVPS layout (plane, u32 edge count, edges) from `r`, `n` of them. */
export function readNavPolygons(r: Reader, n: number): NavPolygon[] {
  const out: NavPolygon[] = [];
  for (let k = 0; k < n; k++) {
    const [a, b, c, d] = r.f32s(4);
    const ne = r.u32();
    if (ne > 256 || ne * 20 > r.remaining) throw new Error(`nav: polygon ${k}: bad edge count ${ne}`);
    const edges: NavEdge[] = [];
    for (let e = 0; e < ne; e++) {
      edges.push({ region: r.u16(), polygon: r.u16(), nx: r.f32(), nz: r.f32(), x: r.f32(), z: r.f32() });
    }
    out.push(polygon(a, b, c, d, edges));
  }
  return out;
}

export function polygon(a: number, b: number, c: number, d: number, edges: NavEdge[]): NavPolygon {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity, area2 = 0;
  for (let e = 0; e < edges.length; e++) {
    const v = edges[e], w = edges[(e + 1) % edges.length];
    minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x);
    minZ = Math.min(minZ, v.z); maxZ = Math.max(maxZ, v.z);
    area2 += v.x * w.z - w.x * v.z;
  }
  return { a, b, c, d, edges, minX, minZ, maxX, maxZ, winding: area2 >= 0 ? 1 : -1 };
}

/** The INAV nav mesh of an .iprf, prefab-local; null when the prefab has none. */
export function parseIprfNav(bytes: Uint8Array): NavPolygon[] | null {
  if (bytes.length < 0x800) throw new Error('iprf: shorter than its table');
  const t = new Reader(bytes, 8);
  const off = t.u32(), size = t.u32();
  if (!off || off + size > bytes.length) throw new Error('iprf: bad entry 1');
  const head = bytes.subarray(off, off + size);
  if (String.fromCharCode(head[0], head[1], head[2], head[3]) !== 'IPRF') throw new Error('iprf: entry 1 is not IPRF');
  const inav = find(parseChunkFile(head), 'INAV');
  if (!inav) return null;
  const r = new Reader(payload(head, inav));
  const n = r.u16();
  r.u16();
  const polys = readNavPolygons(r, n);
  if (r.remaining) throw new Error(`iprf: ${r.remaining} bytes after ${n} INAV polygons`);
  return polys;
}

/** Prefab-local (x, z) -> sector-local, as the client places prefabs (quarterTurn + pivot). */
export function placeXZ(p: InteriorPlacement, x: number, z: number): [number, number] {
  switch (p.rotation & 3) {
    case 1: return [z + p.pivot[0], -x + p.pivot[2]];
    case 2: return [-x + p.pivot[0], -z + p.pivot[2]];
    case 3: return [-z + p.pivot[0], x + p.pivot[2]];
    default: return [x + p.pivot[0], z + p.pivot[2]];
  }
}

/** Directions turn without the pivot. */
function turnXZ(rot: number, x: number, z: number): [number, number] {
  switch (rot & 3) {
    case 1: return [z, -x];
    case 2: return [-x, -z];
    case 3: return [-z, x];
    default: return [x, z];
  }
}

/**
 * A prefab's INAV polygons moved into the sector's frame, so outdoor and indoor polygons walk with the same code.
 * Plane: prefab floor y' = -(a u + c v + d) / b with (u, v) the prefab-local point and world y = y' + pivot y.
 * Undoing the placement, (u, v) = turn^-1(lx - px, lz - pz), which is linear in (lx, lz): substitute and collect.
 */
export function placePolygons(polys: NavPolygon[], p: InteriorPlacement): NavPolygon[] {
  const [px, py, pz] = p.pivot;
  return polys.map((q) => {
    // u, v as functions of (lx, lz): inverse quarter turn (as the server's Locate does).
    // rotation 1: u = -dz, v = dx; 2: u = -dx, v = -dz; 3: u = dz, v = -dx; 0: u = dx, v = dz.
    let a: number, c: number;
    switch (p.rotation & 3) {
      case 1: a = q.c; c = -q.a; break;
      case 2: a = -q.a; c = -q.c; break;
      case 3: a = -q.c; c = q.a; break;
      default: a = q.a; c = q.c;
    }
    // a' lx + c' lz + d' must equal a u + c v + d - b py with dx = lx - px, dz = lz - pz.
    const d = q.d - a * px - c * pz - q.b * py;
    const edges = q.edges.map((e) => {
      const [x, z] = placeXZ(p, e.x, e.z);
      const [nx, nz] = turnXZ(p.rotation, e.nx, e.nz);
      return { ...e, x, z, nx, nz };
    });
    return polygon(a, q.b, c, d, edges);
  });
}

// ---------------------------------------------------------------- the server's numbering

/** The .iprf rid types the server's placement scan accepts without an index entry (navmesh.py PREFAB_PACKS). */
const PREFAB_PACKS = new Set([0x04, 0x06, 0x08, 0x0c, 0x1a, 0x2c, 0x32, 0x38, 0x70, 0x82, 0x8a, 0x8e, 0x92, 0x98, 0xa4, 0xa8, 0xac, 0xba]);

/**
 * How many "placements" mxo-hd's packer (research/world-data/navmesh.py placements()) finds before the real ones.
 * It finds placements by their shape anywhere in the .sidi, and in 290 of the 1,493 Slums sectors (tools/probe-interior-nav.ts)
 * a run of the DSHD schema header in front of buffer 0 passes for one (rid 0x02000000, a box of zeros and 256/512):
 * there the server's interior region numbers are one higher than the client's (k-th placement = outdoor + k + 1).
 * The client numbers them by the record walk, as retail does. Used to compare with the server's ?sector answer.
 */
export function serverPlacementShift(sidi: Uint8Array, has: (rid: number) => boolean): number {
  let buffer0: number;
  try {
    const dv0 = new DataView(sidi.buffer, sidi.byteOffset, sidi.byteLength);
    buffer0 = dv0.getUint32(12, true) + 8;
  } catch { return 0; }
  const dv = new DataView(sidi.buffer, sidi.byteOffset, sidi.byteLength);
  let n = 0, last = -24;
  for (let s = 0; s + 4 <= sidi.length && s - 22 < buffer0; s++) {
    if (!(sidi[s] <= 3 && sidi[s + 1] === 0 && sidi[s + 2] === 0 && sidi[s + 3] === 0)) continue;
    const i = s - 22;
    if (i < last + 24 || i < 0 || i + 26 > sidi.length || i >= buffer0) continue;
    const b = Array.from({ length: 9 }, (_, k) => dv.getInt16(i + 4 + 2 * k, true));
    if (b[3] < b[6] && b[4] < b[7] && b[5] < b[8] && 0 < b[7] - b[4] && b[7] - b[4] <= 2000 && b[6] - b[3] <= 3300 &&
        b[8] - b[5] <= 3300 && (b[0] === b[3] || b[0] === b[6]) && (b[2] === b[5] || b[2] === b[8]) && b[1] === b[4]) {
      const rid = dv.getUint32(i, true);
      if (has(rid) || (PREFAB_PACKS.has(rid >>> 24) && !(rid & 0x00ff0000) && [0, 1, 2].every((j) => (b[6 + j] - b[3 + j]) % 20 === 0))) {
        n++; last = i;
      }
    }
  }
  return n;
}

// ---------------------------------------------------------------- loading

export interface SectorNavSource {
  has(rid: number): boolean;
  read(rid: number): Promise<Uint8Array>;
}

export interface LoadedSectorNav {
  /** Outdoor regions, then one per interior placement (placed into the sector's frame). */
  regions: NavPolygon[][];
  outdoorRegions: number;
  placements: InteriorPlacement[];
  /** See serverPlacementShift. */
  serverShift: number;
}

/**
 * A sector's outdoor .nav and its interiors (.sidi placements, each .iprf's INAV), ready for NavWorld.add. INAV meshes
 * are cached by prefab rid across sectors (`cache`). An interior that fails to load is an empty region, so the
 * numbering of the others is kept.
 */
export async function loadSectorNav(src: SectorNavSource, info: { nav: number; sidi: number }, outdoor: NavPolygon[][],
  cache: Map<number, Promise<NavPolygon[] | null>>): Promise<LoadedSectorNav> {
  let placements: InteriorPlacement[] = [];
  let serverShift = 0;
  if (info.sidi && src.has(info.sidi)) {
    const sidi = await src.read(info.sidi);
    placements = parseInteriorPlacements(sidi);
    serverShift = serverPlacementShift(sidi, (r) => src.has(r));
  }
  const interiors = await Promise.all(placements.map(async (p) => {
    let c = cache.get(p.rid);
    if (!c) {
      c = src.has(p.rid) ? src.read(p.rid).then(parseIprfNav).catch(() => null) : Promise.resolve(null);
      cache.set(p.rid, c);
    }
    const polys = await c;
    return polys ? placePolygons(polys, p) : [];
  }));
  return { regions: [...outdoor, ...interiors], outdoorRegions: outdoor.length, placements, serverShift };
}
