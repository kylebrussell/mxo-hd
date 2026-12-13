/**
 * Ground and walls from the client's sector nav meshes (`.nav`, one per sector, rid in the .metr SCIN record).
 *
 * Layout (mxo-hd research/world-data/navmesh.py, read-only; confirmed against the install by tools/probe-nav.ts):
 *   u32 0, u32 0, u32 N, u32 0, then N x (u32 offset, u32 size).
 *   Section 0 is SNAV (sector edges). Section i >= 1 is the nav mesh of the sector's outdoor region i - 1:
 *   a chunk header, then 'NVPS', u32 size, u32 size | 0x81000000, u32 polygon count, and per polygon
 *   plane a, b, c, d (f32; floor y = -(a x + c z + d) / b), u32 edge count, and per edge
 *   u16 neighbour region, u16 neighbour polygon (0xffff = wall; 0x1000/0x2000/0x3000 + n = across a sector side),
 *   f32 normal x, f32 normal z, f32 x, f32 z (the edge's first vertex).
 *   x and z are sector-local: world x - the sector's min x, world z - its min z.
 *
 * Positions the server stores and relays stand 95 units above the floor (NavMesh.Locate: "retail's y is floor + 95").
 * Interiors: floor prefabs placed by the sector's .sidi carry INAV meshes (src/world/interior-nav.ts). They are moved
 * into the sector's frame and appended as regions outdoor count + k, so locate and walking treat them like any region.
 */
import type { SectorInfo } from '../formats/metr';

export const POSITION_ABOVE_FLOOR = 95;
export const WALL = 0xffff;

/** Load all adjoining floors before the walker reaches a sector boundary.
 * Sectors vary in size, so a fixed number of nearest centres can miss a neighbour. */
export function navNeighborhood(all: SectorInfo[], here: SectorInfo) {
  return all.filter(s => s.min[0] <= here.max[0] + 1 && s.max[0] >= here.min[0] - 1
    && s.min[2] <= here.max[2] + 1 && s.max[2] >= here.min[2] - 1);
}

export interface NavEdge {
  /** Neighbour region (0xffff: wall; 0x1000 and up: across a sector side) and polygon. */
  region: number; polygon: number;
  nx: number; nz: number;
  /** The edge's first vertex, sector-local. */
  x: number; z: number;
}

export interface NavPolygon {
  a: number; b: number; c: number; d: number;
  edges: NavEdge[];
  minX: number; minZ: number; maxX: number; maxZ: number;
  /** +1 for counter-clockwise (x right, z up), -1 for clockwise. */
  winding: number;
}

export const NAV_POLY_STRIDE = 9;
export const NAV_EDGE_F_STRIDE = 4;

/**
 * docs/PERF.md frame round 22: flat typed-array form of a sector's nav regions (matching sector-nav-pack v2),
 * kept directly on NavSector so loadNav does not expand ~100+ MiB of NavPolygon/NavEdge JS objects onto the heap.
 * Queries scan the flat arrays and materialize a single NavPolygon only for the winning hit.
 */
export interface RawPackedNavRegions {
  counts: Int32Array;
  poly: Float64Array;
  edgeCounts: Int32Array;
  edgeInt: Int32Array;
  edgeF: Float64Array;
}

export interface PackedNavRegions {
  counts: Int32Array;
  polyStart: Int32Array;
  poly: Float32Array;
  edgeCounts: Uint16Array;
  edgeStart: Int32Array;
  edgeInt: Uint16Array;
  edgeF: Float32Array;
}

const packedPolyRef = new WeakMap<NavPolygon, { packed: PackedNavRegions; pi: number }>();

export function indexPackedNavRegions(raw: RawPackedNavRegions): PackedNavRegions {
  const counts = new Int32Array(raw.counts);
  const polyStart = new Int32Array(counts.length);
  let p = 0;
  for (let i = 0; i < counts.length; i++) { polyStart[i] = p; p += counts[i]; }
  const edgeCounts = new Uint16Array(raw.edgeCounts);
  const edgeStart = new Int32Array(edgeCounts.length);
  let e = 0;
  for (let i = 0; i < edgeCounts.length; i++) { edgeStart[i] = e; e += edgeCounts[i]; }
  // Copy into compact Float32/Uint16 arrays matching the native .nav/.inav precision and release the
  // larger Float64/Int32 transfer buffer from decodeValue immediately.
  return {
    counts,
    polyStart,
    poly: new Float32Array(raw.poly),
    edgeCounts,
    edgeStart,
    edgeInt: new Uint16Array(raw.edgeInt),
    edgeF: new Float32Array(raw.edgeF),
  };
}

export function packedNavBytes(packed: PackedNavRegions): number {
  return packed.counts.byteLength + packed.polyStart.byteLength + packed.poly.byteLength
    + packed.edgeCounts.byteLength + packed.edgeStart.byteLength + packed.edgeInt.byteLength + packed.edgeF.byteLength;
}

/** How far outside packed polygon `pi` the sector-local point (x, z) is: <= 0 inside. */
export function outsidePacked(packed: PackedNavRegions, pi: number, x: number, z: number): number {
  const e0 = packed.edgeStart[pi];
  const n = packed.edgeCounts[pi];
  const winding = packed.poly[pi * NAV_POLY_STRIDE + 8];
  const ef = packed.edgeF;
  let worst = -Infinity;
  for (let j = 0; j < n; j++) {
    const o0 = (e0 + j) * NAV_EDGE_F_STRIDE;
    const o1 = (e0 + ((j + 1) % n)) * NAV_EDGE_F_STRIDE;
    const vx = ef[o0 + 2], vz = ef[o0 + 3];
    const ex = ef[o1 + 2] - vx, ez = ef[o1 + 3] - vz;
    const len = Math.hypot(ex, ez);
    if (len < 1e-6) continue;
    worst = Math.max(worst, (-winding * (ex * (z - vz) - ez * (x - vx))) / len);
  }
  return worst;
}

export function materializePackedPolygon(packed: PackedNavRegions, pi: number): NavPolygon {
  const o = pi * NAV_POLY_STRIDE;
  const e0 = packed.edgeStart[pi];
  const n = packed.edgeCounts[pi];
  const edges: NavEdge[] = new Array(n);
  const ei = packed.edgeInt, ef = packed.edgeF;
  for (let j = 0; j < n; j++) {
    const idx = e0 + j;
    const f = idx * NAV_EDGE_F_STRIDE;
    edges[j] = { region: ei[idx * 2], polygon: ei[idx * 2 + 1], nx: ef[f], nz: ef[f + 1], x: ef[f + 2], z: ef[f + 3] };
  }
  const poly = packed.poly;
  const p: NavPolygon = {
    a: poly[o], b: poly[o + 1], c: poly[o + 2], d: poly[o + 3], edges,
    minX: poly[o + 4], minZ: poly[o + 5], maxX: poly[o + 6], maxZ: poly[o + 7], winding: poly[o + 8],
  };
  packedPolyRef.set(p, { packed, pi });
  return p;
}

export interface SectorNav { regions: NavPolygon[][]; packed?: PackedNavRegions }

const tag = (b: Uint8Array, at: number) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);

export function parseNav(bytes: Uint8Array): SectorNav {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 16) throw new Error('nav: too short');
  const n = dv.getUint32(8, true);
  if (n > 4096 || 16 + n * 8 > bytes.length) throw new Error(`nav: bad section count ${n}`);
  const regions: NavPolygon[][] = [];
  for (let s = 1; s < n; s++) {
    const off = dv.getUint32(16 + s * 8, true), size = dv.getUint32(20 + s * 8, true);
    if (off + size > bytes.length) throw new Error(`nav: section ${s} overruns the file`);
    let p = -1;
    for (let i = off; i + 4 <= off + size; i++) if (bytes[i] === 0x4e && tag(bytes, i) === 'NVPS') { p = i; break; }
    if (p < 0) { regions.push([]); continue; }
    const count = dv.getUint32(p + 12, true);
    let q = p + 16;
    const polys: NavPolygon[] = [];
    for (let k = 0; k < count; k++) {
      if (q + 20 > bytes.length) throw new Error(`nav: polygon ${k} of section ${s} overruns the file`);
      const a = dv.getFloat32(q, true), b = dv.getFloat32(q + 4, true), c = dv.getFloat32(q + 8, true), d = dv.getFloat32(q + 12, true);
      const ne = dv.getUint32(q + 16, true);
      q += 20;
      if (ne > 256 || q + ne * 20 > bytes.length) throw new Error(`nav: bad edge count ${ne}`);
      const edges: NavEdge[] = [];
      let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
      for (let e = 0; e < ne; e++, q += 20) {
        const edge = {
          region: dv.getUint16(q, true), polygon: dv.getUint16(q + 2, true),
          nx: dv.getFloat32(q + 4, true), nz: dv.getFloat32(q + 8, true),
          x: dv.getFloat32(q + 12, true), z: dv.getFloat32(q + 16, true),
        };
        edges.push(edge);
        minX = Math.min(minX, edge.x); maxX = Math.max(maxX, edge.x);
        minZ = Math.min(minZ, edge.z); maxZ = Math.max(maxZ, edge.z);
      }
      let area2 = 0;
      for (let e = 0; e < ne; e++) {
        const v = edges[e], w = edges[(e + 1) % ne];
        area2 += v.x * w.z - w.x * v.z;
      }
      polys.push({ a, b, c, d, edges, minX, minZ, maxX, maxZ, winding: area2 >= 0 ? 1 : -1 });
    }
    regions.push(polys);
  }
  return { regions };
}

export const floorAt = (p: NavPolygon, x: number, z: number) => (p.b === 0 ? -p.d : -(p.a * x + p.c * z + p.d) / p.b);

/** How far outside a convex polygon (x, z) is: <= 0 inside. */
export function outside(p: NavPolygon, x: number, z: number): number {
  const n = p.edges.length;
  let worst = -Infinity;
  for (let j = 0; j < n; j++) {
    const v = p.edges[j], w = p.edges[(j + 1) % n];
    const ex = w.x - v.x, ez = w.z - v.z, len = Math.hypot(ex, ez);
    if (len < 1e-6) continue;
    worst = Math.max(worst, (-p.winding * (ex * (z - v.z) - ez * (x - v.x))) / len);
  }
  return worst;
}

export interface NavSector {
  info: SectorInfo; originX: number; originZ: number;
  /** Outdoor regions first, then one region per interior prefab placement (src/world/interior-nav.ts), as the server. */
  nav: SectorNav;
  /** Regions below this are outdoors; region outdoorRegions + k is the sector's k-th interior placement. */
  outdoorRegions: number;
  /** What the server adds to our interior region numbers (interior-nav.ts serverPlacementShift). */
  serverShift: number;
}

export interface NavHit {
  sector: NavSector; region: number; polygon: number; poly: NavPolygon;
  /** World floor height at the point. */
  floorY: number;
}

/** Edge slack as the server's (players stand on edges). */
const EDGE_SLACK = 2;
/** The server's MaxFloorDistance: a floor further than this from (y - 95) doesn't count. */
export const MAX_FLOOR_DISTANCE = 200;

export interface MoveResult {
  /** New position (server convention: floor + 95 when grounded). */
  pos: [number, number, number];
  grounded: boolean;
  /** A wall stopped (part of) the move. */
  blocked: boolean;
  hit: NavHit | null;
}

/** Walking rules. Units are the world's (about 1 cm). */
export const WALK_RULES = {
  stepUp: 60,      // a floor this much higher still counts as walkable
  stepDown: 45,    // dropping further than this is a fall
  gravity: 2400,   // units / s^2 (snappier than 980, as games do)
  maxFall: 5000,   // terminal speed
};

/**
 * The nav meshes of loaded sectors, in world coordinates. Sector origins are the .metr box min x and z, which match
 * the server's sector_properties.csv min_x / min_z (checked by tools/probe-nav.ts).
 */
export class NavWorld {
  readonly sectors: NavSector[] = [];
  private byIndex = new Map<number, NavSector>();
  vy = 0;
  /** Where the last move ended (see move). Cleared when the walker is put somewhere else (teleport, respawn). */
  current: NavHit | null = null;

  /** `outdoorRegions`: how many of nav.regions are outdoor (the rest are interior placements in sector-local space). */
  add(info: SectorInfo, nav: SectorNav, outdoorRegions = nav.packed ? nav.packed.counts.length : nav.regions.length, serverShift = 0) {
    if (this.byIndex.has(info.index)) return;
    const s: NavSector = { info, originX: info.min[0], originZ: info.min[2], nav, outdoorRegions, serverShift };
    this.sectors.push(s);
    this.byIndex.set(info.index, s);
  }

  has(index: number) { return this.byIndex.has(index); }

  stats(): { sectors: number; compactSectors: number; packedBytes: number } {
    let compactSectors = 0, packedBytes = 0;
    for (const s of this.sectors) {
      if (s.nav.packed) { compactSectors++; packedBytes += packedNavBytes(s.nav.packed); }
    }
    return { sectors: this.sectors.length, compactSectors, packedBytes };
  }

  /** Drops every sector (a world change: the next world's nav comes in through add). */
  clear() { this.sectors.length = 0; this.byIndex.clear(); this.current = null; this.vy = 0; }

  /**
   * Blocks walking between outdoors and an interior (or between two interior placements) where this returns true:
   * set by the world-objects layer to keep closed doors shut (src/world/objects.ts). World position, feet height.
   */
  gate: ((x: number, feet: number, z: number, from: NavHit, to: NavHit) => boolean) | null = null;
  doorClearance?: (from: [number, number, number], dx: number, dz: number, radius?: number) => number;

  static indoors(h: NavHit) { return h.region >= h.sector.outdoorRegions; }

  // An office wall often has a walkable polygon just beyond it one storey below.
  // As in route(), require an adjacent interior floor, while keeping outdoor ledges walkable.
  private floorSearch(h: NavHit, step: number) {
    return NavWorld.indoors(h) ? step : Math.max(step, 400);
  }

  /** The region number the server's ?sector reports for a hit (its interior numbering can be shifted). */
  static serverRegion(h: NavHit) { return NavWorld.indoors(h) ? h.region + h.sector.serverShift : h.region; }

  /**
   * Whether a walker may step over edge `e` of `from` onto `to` (found just beyond it, within a step).
   * Outdoors the .nav links decide: 0xffff is a wall. INAV meshes link nothing (all 825,404 edges of the Slums
   * prefabs are 0xffff, tools/probe-interior-nav.ts), so indoors, and at the doorways where an interior's edge meets an
   * outdoor polygon, a floor just beyond the edge is what makes it open; an interior wall has none (or one a storey
   * away). Crossings between outdoors and an interior, or between two placements (a room and an elevator core), pass
   * the door gate.
   */
  private crossable(from: NavHit, e: NavEdge, to: NavHit, x: number, feet: number, z: number): boolean {
    const a = NavWorld.indoors(from), b = NavWorld.indoors(to);
    if (!a && !b) return e.region !== WALL;
    const sameMesh = a && b && from.sector === to.sector && from.region === to.region;
    if (sameMesh) return true;
    return !this.gate?.(x, feet, z, from, to);
  }

  sectorAt(x: number, z: number): NavSector | undefined {
    for (const s of this.sectors) {
      const i = s.info;
      if (x >= i.min[0] && x < i.max[0] && z >= i.min[2] && z < i.max[2]) return s;
    }
    return undefined;
  }

  /**
   * The polygon under a world position, as the server's NavMesh.Locate: of the polygons containing (x, z), the one
   * whose floor is nearest to `feet`, within maxDistance; on the same floor the one the point is further inside.
   */
  locateFeet(x: number, feet: number, z: number, maxDistance = MAX_FLOOR_DISTANCE, exclude?: NavPolygon): NavHit | null {
    const s = this.sectorAt(x, z);
    if (!s) return null;
    const lx = x - s.originX, lz = z - s.originZ;
    let best = maxDistance, bestOutside = EDGE_SLACK;
    const packed = s.nav.packed;
    if (packed) {
      const exRef = exclude ? packedPolyRef.get(exclude) : undefined;
      const excludePi = exRef && exRef.packed === packed ? exRef.pi : -1;
      const { counts, polyStart, poly } = packed;
      let bestG = -1, bestK = -1, bestPi = -1, bestFloor = 0;
      for (let g = 0; g < counts.length; g++) {
        const base = polyStart[g], count = counts[g];
        for (let k = 0; k < count; k++) {
          const pi = base + k;
          if (pi === excludePi) continue;
          const o = pi * NAV_POLY_STRIDE;
          if (lx < poly[o + 4] - EDGE_SLACK || lx > poly[o + 6] + EDGE_SLACK || lz < poly[o + 5] - EDGE_SLACK || lz > poly[o + 7] + EDGE_SLACK) continue;
          const out = outsidePacked(packed, pi, lx, lz);
          if (out > EDGE_SLACK) continue;
          const b = poly[o + 1];
          const floor = b === 0 ? -poly[o + 3] : -(poly[o] * lx + poly[o + 2] * lz + poly[o + 3]) / b;
          const dist = Math.abs(floor - feet);
          if (dist < best - 0.01 || (dist <= best + 0.01 && out <= bestOutside + 0.01)) {
            best = dist; bestOutside = out;
            bestG = g; bestK = k; bestPi = pi; bestFloor = floor;
          }
        }
      }
      return bestPi >= 0 ? { sector: s, region: bestG, polygon: bestK, poly: materializePackedPolygon(packed, bestPi), floorY: bestFloor } : null;
    }
    let hit: NavHit | null = null;
    s.nav.regions.forEach((polys, g) => {
      for (let k = 0; k < polys.length; k++) {
        const p = polys[k];
        if (p === exclude) continue;
        if (lx < p.minX - EDGE_SLACK || lx > p.maxX + EDGE_SLACK || lz < p.minZ - EDGE_SLACK || lz > p.maxZ + EDGE_SLACK) continue;
        const out = outside(p, lx, lz);
        if (out > EDGE_SLACK) continue;
        const floor = floorAt(p, lx, lz), dist = Math.abs(floor - feet);
        if (dist < best - 0.01 || (dist <= best + 0.01 && out <= bestOutside + 0.01)) {
          best = dist; bestOutside = out;
          hit = { sector: s, region: g, polygon: k, poly: p, floorY: floor };
        }
      }
    });
    return hit;
  }

  /**
   * A walking route over the mesh (breadth first over polygons): from a position (floor + 95) to the reachable polygon
   * that `goal` scores highest (null: not a goal), at most `maxNodes` polygons searched. Polygons join where walking
   * joins them: an outdoor edge's link unless it is a wall, else (indoors, doorways) a floor within a step just past
   * the edge's midpoint. Doors are not considered (the gate is the caller's business). Waypoints are world x, z, two per
   * crossing: 2 units before the middle of the shared edge, then 20 units into the next polygon (straight lines between
   * them stay inside the convex polygons, so a walker following them never cuts a corner into a wall). A goal score of Infinity stops the search
   * there (the nearest such polygon); `within` keeps the search to the polygons it accepts.
   */
  route(from: [number, number, number], goal: (h: NavHit) => number | null, maxNodes = 30000, rules = WALK_RULES,
    within?: (h: NavHit) => boolean):
    { waypoints: [number, number][]; end: NavHit; polygons: number; searched: number } | null {
    const start = this.locate(from[0], from[1], from[2]);
    if (!start) return null;
    const key = (h: NavHit) => `${h.sector.info.index}/${h.region}/${h.polygon}`;
    const prev = new Map<string, { from: string | null; bx: number; bz: number; wx: number; wz: number; h: NavHit }>([[key(start), { from: null, bx: from[0], bz: from[2], wx: from[0], wz: from[2], h: start }]]);
    const queue: NavHit[] = [start];
    let best: string | null = null, bestScore = -Infinity;
    for (let qi = 0; qi < queue.length && prev.size < maxNodes; qi++) {
      const h = queue[qi], k = key(h);
      const sc = goal(h);
      if (sc !== null && sc > bestScore) { bestScore = sc; best = k; }
      if (sc === Infinity) break; // the first polygon that scores Infinity ends the search
      const p = h.poly, s = h.sector, inside = NavWorld.indoors(h);
      for (let i = 0; i < p.edges.length; i++) {
        const e = p.edges[i];
        if (!inside && e.region === WALL) continue;
        const u = p.edges[(i + 1) % p.edges.length];
        const ex = u.x - e.x, ez = u.z - e.z, len = Math.hypot(ex, ez);
        if (len < 30) continue; // narrower than a body
        const nx = (p.winding * ez) / len, nz = (-p.winding * ex) / len;
        const mx = (e.x + u.x) / 2, mz = (e.z + u.z) / 2, fl = floorAt(p, mx, mz);
        const n = this.locateFeet(mx + nx + s.originX, fl, mz + nz + s.originZ, rules.stepUp, p);
        if (!n || Math.abs(n.floorY - fl) > rules.stepUp) continue;
        const nk = key(n);
        if (prev.has(nk) || (within && !within(n))) continue;
        prev.set(nk, { from: k, bx: mx - nx * 2 + s.originX, bz: mz - nz * 2 + s.originZ, wx: mx + nx * 20 + s.originX, wz: mz + nz * 20 + s.originZ, h: n });
        queue.push(n);
      }
    }
    if (!best) return null;
    const chain: { bx: number; bz: number; wx: number; wz: number; h: NavHit }[] = [];
    for (let k: string | null = best; k; k = prev.get(k)!.from) chain.unshift(prev.get(k)!);
    return { waypoints: chain.slice(1).flatMap((c): [number, number][] => [[c.bx, c.bz], [c.wx, c.wz]]), end: chain[chain.length - 1].h, polygons: chain.length, searched: prev.size };
  }

  /** As the server's ?sector: position y is floor + 95. */
  locate(x: number, y: number, z: number) { return this.locateFeet(x, y - POSITION_ABOVE_FLOOR, z); }

  /** Straight horizontal clearance from the player, in centimetres. Follow the same edges as walking,
   * stopping at the first obstruction without sliding or changing the walker's polygon or velocity. */
  clearance(from: [number, number, number], dx: number, dz: number): number {
    const total = Math.hypot(dx, dz);
    if (!total) return 0;
    const length = this.doorClearance?.(from, dx, dz) ?? total;
    let [x, y, z] = from;
    let hit = this.current;
    if (!hit || Math.abs(hit.floorY + POSITION_ABOVE_FLOOR - y) > WALK_RULES.stepDown ||
        outside(hit.poly, x - hit.sector.originX, z - hit.sector.originZ) > EDGE_SLACK) {
      hit = this.locate(x, y, z);
    }
    if (!hit) return length;
    const ux = dx / total, uz = dz / total;
    let walked = 0;
    for (let i = 0; i < 32 && walked < length; i++) {
      const { sector, poly } = hit;
      const left = length - walked;
      const exit = exitEdge(poly, x - sector.originX, z - sector.originZ, ux * left, uz * left);
      if (!exit) return length;
      walked += left * exit.t;
      x = from[0] + ux * walked;
      z = from[2] + uz * walked;
      const floor = floorAt(poly, x - sector.originX, z - sector.originZ);
      const px = x + ux * .5 + exit.nx * .05, pz = z + uz * .5 + exit.nz * .05;
      const next = this.locateFeet(px, floor, pz, WALK_RULES.stepUp, poly);
      if (!next || !this.crossable(hit, poly.edges[exit.edge], next, px, floor, pz)) return walked;
      hit = next;
    }
    return walked;
  }

  /**
   * Walks from `from` towards (`to`.x, `to`.z) over the mesh: crossing an edge whose neighbour is a wall, or onto a
   * floor more than stepUp higher, slides along it instead; leaving the floor by more than stepDown starts a fall
   * (gravity over `dt`). Positions use the server convention (floor + 95). Off the mesh (no nav loaded, or standing
   * nowhere) the move is free, so a bad spawn can't trap the player.
   */
  move(from: [number, number, number], to: [number, number, number], dt: number, rules = WALK_RULES): MoveResult {
    const feet0 = from[1] - POSITION_ABOVE_FLOOR;
    // Stay on the polygon the last move ended on while it still holds us: on a shared edge locate would pick the later
    // polygon (the server's tie rule), which would step through a doorway without crossing it (and past its gate).
    const c = this.current;
    let start: NavHit | null = null;
    if (c) {
      const lx = from[0] - c.sector.originX, lz = from[2] - c.sector.originZ;
      if (outside(c.poly, lx, lz) <= EDGE_SLACK && Math.abs(floorAt(c.poly, lx, lz) - feet0) <= rules.stepDown) start = { ...c, floorY: floorAt(c.poly, lx, lz) };
    }
    start ??= this.locateFeet(from[0], feet0, from[2], Math.max(MAX_FLOOR_DISTANCE, rules.stepDown + 1));
    if (!start) { this.vy = 0; this.current = null; return { pos: [to[0], from[1], to[2]], grounded: false, blocked: false, hit: null }; }
    let x = from[0], z = from[2], dx = to[0] - x, dz = to[2] - z;
    let cur = start, blocked = false;
    // Some interior doorways share a single mesh. They never cross a region gate.
    if (this.doorClearance && NavWorld.indoors(start) && (dx || dz)) {
      const distance = Math.hypot(dx, dz);
      const clear = this.doorClearance(from, dx, dz, 45);
      if (clear < distance) {
        const fraction = Math.max(0, clear - .5) / distance;
        dx *= fraction; dz *= fraction;
        blocked = true;
      }
    }
    // Edge walking: at most a few slides and crossings per step.
    for (let iter = 0; iter < 8 && (Math.abs(dx) > 1e-4 || Math.abs(dz) > 1e-4); iter++) {
      const s = cur.sector, p = cur.poly;
      const lx = x - s.originX, lz = z - s.originZ;
      const exit = exitEdge(p, lx, lz, dx, dz);
      if (!exit) { x += dx; z += dz; dx = dz = 0; break; }
      // Move to the edge.
      x += dx * exit.t; z += dz * exit.t;
      const rx = dx * (1 - exit.t), rz = dz * (1 - exit.t);
      const e = p.edges[exit.edge];
      const feetHere = floorAt(p, x - s.originX, z - s.originZ);
      let next: NavHit | null = null;
      // Step a hair past the edge and find the floor there, near this one.
      const len = Math.hypot(rx, rz) || 1;
      const px = x + (rx / len) * 0.5 + exit.nx * 0.05, pz = z + (rz / len) * 0.5 + exit.nz * 0.05;
      const cand = this.locateFeet(px, feetHere, pz, this.floorSearch(cur, rules.stepUp), p);
      if (cand && cand.floorY - feetHere <= rules.stepUp && this.crossable(cur, e, cand, px, feetHere, pz)) next = cand;
      if (next) { cur = next; dx = rx; dz = rz; continue; }
      // A wall: back off the edge a little and slide along it.
      blocked = true;
      x -= exit.nx * 0.5; z -= exit.nz * 0.5;
      const dot = rx * exit.nx + rz * exit.nz;
      dx = rx - exit.nx * dot; dz = rz - exit.nz * dot;
    }
    // Make sure we ended somewhere walkable; otherwise stay put.
    const feetGuess = cur.floorY;
    // The polygon walked onto holds the end point (it is where the edge walk left us); else locate.
    const lcx = x - cur.sector.originX, lcz = z - cur.sector.originZ;
    let end: NavHit | null = outside(cur.poly, lcx, lcz) <= EDGE_SLACK ? { ...cur, floorY: floorAt(cur.poly, lcx, lcz) }
      : this.locateFeet(x, feetGuess, z, this.floorSearch(cur, rules.stepUp));
    if (!end || end.floorY - feetGuess > rules.stepUp) { x = from[0]; z = from[2]; end = start; blocked = true; }
    this.current = end;
    const floor = end.floorY;
    let feet = feet0;
    let grounded = true;
    if (feet - floor > rules.stepDown || this.vy > 0) {
      // Falling (or still in the air).
      this.vy = Math.min(rules.maxFall, this.vy + rules.gravity * dt);
      feet -= this.vy * dt;
      if (feet <= floor) { feet = floor; this.vy = 0; } else grounded = false;
    } else { feet = floor; this.vy = 0; }
    return { pos: [x, feet + POSITION_ABOVE_FLOOR, z], grounded, blocked, hit: end };
  }
}

/**
 * Where a segment from (x, z) by (dx, dz) leaves a convex polygon: the edge and the fraction t in [0, 1]. Polygons
 * often have several collinear edges (a side split where neighbours meet it, e.g. a doorway's link between two wall
 * pieces), which all give the same t: the one whose segment holds the crossing point wins.
 */
function exitEdge(p: NavPolygon, x: number, z: number, dx: number, dz: number): { edge: number; t: number; nx: number; nz: number } | null {
  const n = p.edges.length;
  let best: { edge: number; t: number; nx: number; nz: number; on: boolean } | null = null;
  for (let j = 0; j < n; j++) {
    const v = p.edges[j], w = p.edges[(j + 1) % n];
    const ex = w.x - v.x, ez = w.z - v.z, len = Math.hypot(ex, ez);
    if (len < 1e-6) continue;
    // Outward normal from the winding.
    const nx = (p.winding * ez) / len, nz = (-p.winding * ex) / len;
    const denom = nx * dx + nz * dz;
    if (denom <= 1e-9) continue; // not heading out through this edge
    const t = (nx * (v.x - x) + nz * (v.z - z)) / denom;
    if (t >= 1) continue;
    const tc = Math.max(0, t);
    const along = ((x + dx * tc - v.x) * ex + (z + dz * tc - v.z) * ez) / len;
    const on = along >= -0.01 && along <= len + 0.01;
    // A line crossed ahead of us but outside its segment is not where we leave (see below); only a start already
    // past an edge's line (t <= 0) keeps such an edge, as the fallback.
    if (!on && t > 1e-6) continue;
    // An edge whose segment holds the crossing beats one crossed only on its line's extension, even when that line is
    // a little nearer: nearly collinear neighbours (a wall piece and a link piece of one side, Slums sector 915 region 5
    // polygon 3, slopes 0.5777 and 0.5771) give t values far more than 1e-6 apart, and the wall's extension used to win,
    // stopping the e2e's walk 20 units short of the waypoint (docs/SESSION.md, tools/probe-flaky-leg.ts).
    if (!best || (on && !best.on) || (on === best.on && (tc < best.t - 1e-6 || (Math.abs(tc - best.t) <= 1e-6 && on && !best.on)))) best = { edge: j, t: tc, nx, nz, on };
  }
  return best && { edge: best.edge, t: best.t, nx: best.nx, nz: best.nz };
}
