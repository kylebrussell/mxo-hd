/**
 * Interior nav: the floor prefabs (.iprf) a sector's .sidi places, and the INAV nav mesh inside each prefab.
 *
 * How the server numbers them (mxo-hd hds/world/Structures/NavMesh.cs, research/world-data/navmesh.py; read-only):
 * the k-th prefab placed by the sector's .sidi is region (outdoor region count + k), and the polygon is the index in
 * that prefab's INAV mesh, after undoing the placement's pivot and quarter turns. Retail's own-view records agree
 * (65 of 65 interior records, per mxo-hd's notes). The client's outdoor .nav links into them: a doorway's outdoor
 * polygon has an edge whose neighbour is (outdoor count + k, INAV polygon), e.g. Slums sector 915 outdoor region 5
 * polygon 25 -> region 0x1d polygon 8 (tools/probe-walk-indoor.ts). INAV edges themselves link nothing: all 825,404
 * edges of the 670 Slums prefabs are 0xffff (tools/probe-interior-nav.ts).
 *
 * The .sidi placements (buffer 0) and the .iprf container come from Stage 1's parsers (src/formats/sidi.ts,
 * src/formats/iprf.ts, byte-exact on every file of the install); nav needs only each placement's rid, pivot and
 * rotation, and the INAV chunk of the 'IPRF' header entry (polygons as in a .nav NVPS, prefab-local x / z / y).
 */
import { find, parseChunkFile, payload } from '../formats/chunk';
import { iprfEntries, parseInav, type InavPolygon } from '../formats/iprf';
import { parseInteriorInstances, type InteriorInstance } from '../formats/sidi';
import type { NavEdge, NavPolygon } from './nav';
import { ByteLru, cachedBy } from './byte-lru';

/** What nav needs of a placement (sidi.ts InteriorInstance): world units, sector-local. */
export type InteriorPlacement = Pick<InteriorInstance, 'rid' | 'pivot' | 'boxMin' | 'boxMax' | 'rotation'>;

/** The interior prefab placements of a .sidi, in file order (index k = interior region outdoor + k). */
export function parseInteriorPlacements(sidi: Uint8Array): InteriorPlacement[] {
  return parseInteriorInstances(sidi).map(({ rid, pivot, boxMin, boxMax, rotation }) => ({ rid, pivot, boxMin, boxMax, rotation }));
}

export function polygon(a: number, b: number, c: number, d: number, edges: NavEdge[]): NavPolygon {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity, area2 = 0;
  for (let e = 0; e < edges.length; e++) {
    const v = edges[e], w = edges[(e + 1) % edges.length];
    minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x);
    minZ = Math.min(minZ, v.z); maxZ = Math.max(maxZ, v.z);
    area2 += v.x * w.z - w.x * v.z;
  }
  const winding = area2 >= 0 ? 1 : -1;
  // iprf.ts skips the stored edge normals; walking derives its own, these are for completeness (outward, unit).
  for (let e = 0; e < edges.length; e++) {
    const v = edges[e], w = edges[(e + 1) % edges.length], ex = w.x - v.x, ez = w.z - v.z, l = Math.hypot(ex, ez) || 1;
    if (!v.nx && !v.nz) { v.nx = (winding * ez) / l; v.nz = (-winding * ex) / l; }
  }
  return { a, b, c, d, edges, minX, minZ, maxX, maxZ, winding };
}

export function navPolygonsFromInav(inav: InavPolygon[]): NavPolygon[] {
  return inav.map((q) => polygon(q.plane[0], q.plane[1], q.plane[2], q.plane[3],
    q.vertices.map(([x, z], i) => ({ region: q.links[i][0], polygon: q.links[i][1], nx: 0, nz: 0, x, z }))));
}

/** The INAV nav mesh of an .iprf, prefab-local; null when the prefab has none. Reads only the header entry. */
export function parseIprfNav(bytes: Uint8Array): NavPolygon[] | null {
  const e = iprfEntries(bytes)[0];
  const head = bytes.subarray(e.offset, e.offset + e.size);
  if (String.fromCharCode(head[0], head[1], head[2], head[3]) !== 'IPRF') throw new Error('iprf: entry 1 is not IPRF');
  const inav = find(parseChunkFile(head), 'INAV');
  return inav ? navPolygonsFromInav(parseInav(payload(head, inav))) : null;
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
 * The client numbers them by the record walk, as retail does.
 *
 * NOT what the live server does: on the disposable server (2026-11-24) every indoor ?sector answer in Slums sector
 * 915, one of the sectors this flags (shift 1), named region outdoor + k with no shift (20 of 20 indoor points,
 * docs/WORLDOBJ.md). Kept for the record and for the probes; play.ts does not apply it.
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
  cache: Map<number, Promise<NavPolygon[] | null>> | ByteLru<number, Promise<NavPolygon[] | null>>, o: { serverShift?: boolean } = {}): Promise<LoadedSectorNav> {
  let placements: InteriorPlacement[] = [];
  let serverShift = 0;
  if (info.sidi && src.has(info.sidi)) {
    const sidi = await src.read(info.sidi);
    placements = parseInteriorPlacements(sidi);
    // docs/PERF.md: a byte-by-byte scan of the .sidi (~200 ms per load on the main thread); the game doesn't use it.
    if (o.serverShift !== false) serverShift = serverPlacementShift(sidi, (r) => src.has(r));
  }
  const interiors = await Promise.all(placements.map(async (p) => {
    const load = () => (src.has(p.rid) ? src.read(p.rid).then(parseIprfNav) : Promise.resolve(null));
    let c: Promise<NavPolygon[] | null> | undefined;
    if (cache instanceof ByteLru) c = cachedBy(cache, p.rid, load); // docs/PERF.md frame round 27: bounded in bytes
    else if (!(c = cache.get(p.rid))) { c = load().catch(() => null); cache.set(p.rid, c); }
    const polys = await c;
    return polys ? placePolygons(polys, p) : [];
  }));
  return { regions: [...outdoor, ...interiors], outdoorRegions: outdoor.length, placements, serverShift };
}
