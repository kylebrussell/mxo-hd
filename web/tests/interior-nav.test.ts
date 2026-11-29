/**
 * Interior nav: .iprf INAV meshes placed by .sidi, walking from outdoors into an interior and up a ramp, walls, the
 * door gate, routes, and the server's placement numbering. Every fixture is SYNTHETIC, built here from the documented
 * layouts (src/world/interior-nav.ts); no game data is read, copied or embedded.
 */
import { describe, expect, it } from 'vitest';
import { W, chunkFile } from './synth';
import { NavWorld, WALL, floorAt, parseNav } from '../src/world/nav';
import {
  loadSectorNav, navPolygonsFromInav, parseInteriorPlacements, parseIprfNav, placePolygons, placeXZ, serverPlacementShift,
  type InteriorPlacement,
} from '../src/world/interior-nav';
import type { SectorInfo } from '../src/formats/metr';

// ---------------------------------------------------------------- builders
interface SP { verts: [number, number][]; plane?: [number, number, number, number]; floor?: number; links?: [number, number][] }
/** Polygons in NVPS layout (shared by .nav and INAV). */
function polys(ps: SP[]): W {
  const w = new W();
  for (const p of ps) {
    (p.plane ?? [0, -1, 0, p.floor ?? 0]).forEach((v) => w.f32(v));
    w.u32(p.verts.length);
    p.verts.forEach(([x, z], i) => { const l = p.links?.[i] ?? [WALL, WALL]; w.u16(l[0]).u16(l[1]).f32(0).f32(0).f32(x).f32(z); });
  }
  return w;
}
function navFile(regions: SP[][]): Uint8Array {
  const secs = [new W().tag('SNAV').u32(0).u32(0).bytes(), ...regions.map((r) => {
    const b = polys(r).bytes();
    return new W().tag('NVMS').u32(0).u32(0).tag('NVPS').u32(b.length + 4).u32((b.length + 4) | 0x81000000).u32(r.length).raw(b).tag('NVPL').bytes();
  })];
  const head = 16 + secs.length * 8;
  const w = new W().u32(0).u32(0).u32(secs.length).u32(0);
  let at = head;
  for (const s of secs) { w.u32(at).u32(s.length); at += s.length; }
  for (const s of secs) w.raw(s);
  return w.bytes();
}
/** An .iprf with only its header entry: the 0x800-byte table, then 'IPRF' { IRBH, INAV }. */
function iprfFile(ps: SP[] | null): Uint8Array {
  const roots = [{ tag: 'IRBH', children: [] }] as { tag: string; children?: never[]; data?: Uint8Array; flags?: number }[];
  if (ps) roots.push({ tag: 'INAV', data: new W().u16(ps.length).u16(0).raw(polys(ps).bytes()).bytes(), flags: 1 });
  const head = chunkFile('IPRF', roots);
  const t = new W().u32(0).u32(0).u32(0x800).u32(head.length);
  while (t.length < 0x800) t.u8(0);
  return t.raw(head).bytes();
}
/** A .sidi whose buffer 0 holds bare IPI records (no game objects, props, rooms…); `pre` bytes go before buffer 0. */
function sidiFile(ipis: { rid: number; pivot: [number, number, number]; size: [number, number, number]; rot: number }[], pre: Uint8Array = new Uint8Array(0)): Uint8Array {
  const b0 = new W().u32(ipis.length);
  for (const e of ipis) {
    b0.u32(e.rid);
    const p = e.pivot.map((v) => v / 10), s = e.size.map((v) => v / 10);
    [...p, ...p, p[0] + s[0], p[1] + s[1], p[2] + s[2]].forEach((v) => b0.i16(v));
    b0.u16(e.rot).u16(0).u32(0).u16(0);
    for (let k = 0; k < 7; k++) b0.u32(0); // game objects, 26-byte entries, props (+ u32), 8-byte, u16 entries, rooms
    b0.u32(0).u32(0);                      // boxes, trailing ISHD blocks
  }
  const buf0 = b0.bytes();
  const head = new W().tag('OSID').u32(0x115).u32(0).u32(0x10 + pre.length).raw(pre);
  const bufs = [buf0, ...Array.from({ length: 9 }, () => new Uint8Array(0))];
  for (const b of bufs) { const at = head.length; head.u32(b.length).u32(at + 8).raw(b); }
  return head.bytes();
}

const sq = (x0: number, z0: number, x1: number, z1: number): [number, number][] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];

// Sector at world (1000, 0, 2000). Outdoors: one street polygon, x 0..100, floor 400; its east edge (edge 1) links
// to interior region 1 polygon 0, as a doorway does in the client's .nav (outdoor count + placement, INAV polygon).
// Interior prefab placed at pivot (100, 400, 0), no turn: a lobby (x 0..100, floor 0), a ramp (x 100..200 rising
// 50) and a landing (x 200..300 at 50), all edges unlinked (INAV), walls wherever no floor is beyond.
const info: SectorInfo = { index: 9, path: 'x/t_9.sid', name: 't_9', min: [1000, 0, 2000], max: [2000, 1000, 3000], ssr: 0, sid: 0, sidi: 5, sidg: 0, nav: 4, cod: 0 };
const street: SP = { verts: sq(0, 0, 100, 100), floor: 400, links: [[WALL, WALL], [1, 0], [WALL, WALL], [WALL, WALL]] };
// ramp floor y = 0.5 * (x - 100): plane a x + b y + c z + d = 0 with b = -1: a = 0.5, d = -50
const inavPolys: SP[] = [
  { verts: sq(0, 0, 100, 100), floor: 0 },
  { verts: sq(100, 0, 200, 100), plane: [0.5, -1, 0, -50] },
  { verts: sq(200, 0, 300, 100), floor: 50 },
];
const files = new Map<number, Uint8Array>([
  [4, navFile([[street]])],
  [5, sidiFile([{ rid: 0x38000001, pivot: [100, 400, 0], size: [300, 400, 100], rot: 0 }])],
  [0x38000001, iprfFile(inavPolys)],
]);
const src = { has: (r: number) => files.has(r), read: async (r: number) => files.get(r)! };
async function world(): Promise<NavWorld> {
  const w = new NavWorld();
  const l = await loadSectorNav(src, info, parseNav(files.get(4)!).regions, new Map());
  w.add(info, { regions: l.regions }, l.outdoorRegions, l.serverShift);
  return w;
}
function walk(w: NavWorld, from: [number, number, number], tx: number, tz: number) {
  let p = from, blocked = false;
  for (let i = 0; i < 400; i++) {
    const d = Math.hypot(tx - p[0], tz - p[2]);
    if (d < 0.5) break;
    const k = Math.min(1, 10 / d);
    const r = w.move(p, [p[0] + (tx - p[0]) * k, p[1], p[2] + (tz - p[2]) * k], 1 / 30);
    blocked ||= r.blocked;
    if (r.blocked && Math.hypot(r.pos[0] - p[0], r.pos[2] - p[2]) < 0.01) { p = r.pos; break; }
    p = r.pos;
  }
  return { pos: p, blocked, hit: w.locate(...p) };
}

describe('interior nav: .iprf INAV placed by .sidi', () => {
  it('reads INAV polygons from an .iprf and placements from a .sidi', () => {
    const ps = parseIprfNav(files.get(0x38000001)!)!;
    expect(ps.length).toBe(3);
    expect(ps[1].edges.map((e) => e.region)).toEqual([WALL, WALL, WALL, WALL]);
    expect(floorAt(ps[1], 150, 50)).toBeCloseTo(25, 5);
    expect(parseIprfNav(iprfFile(null))).toBeNull();
    expect(parseInteriorPlacements(files.get(5)!)).toEqual([{ rid: 0x38000001, pivot: [100, 400, 0], boxMin: [100, 400, 0], boxMax: [400, 800, 100], rotation: 0 }]);
  });

  it('places polygons by pivot and quarter turn, planes included', () => {
    const local = navPolygonsFromInav([{ plane: [0.25, -1, -0.5, 7], vertices: sq(10, 20, 60, 90), links: sq(0, 0, 0, 0).map(() => [WALL, WALL]) }])[0];
    for (let rot = 0; rot < 4; rot++) {
      const pl: InteriorPlacement = { rid: 1, pivot: [300, 120, -40], boxMin: [0, 0, 0], boxMax: [0, 0, 0], rotation: rot };
      const [placed] = placePolygons([local], pl);
      for (const [u, v] of [[10, 20], [35, 55], [60, 90]]) {
        const [x, z] = placeXZ(pl, u, v);
        expect(floorAt(placed, x, z)).toBeCloseTo(floorAt(local, u, v) + 120, 4);
      }
      // corners map to corners, winding recomputed
      expect(placed.edges.map((e) => [Math.round(e.x), Math.round(e.z)])).toEqual(local.edges.map((e) => placeXZ(pl, e.x, e.z).map(Math.round)));
    }
  });

  it('numbers interiors after the outdoor regions and locates on them', async () => {
    const w = await world();
    const h = w.locate(1250, 400 + 25 + 95, 2050)!;
    expect(h).toMatchObject({ region: 1, polygon: 1 });
    expect(NavWorld.indoors(h)).toBe(true);
    expect(h.floorY).toBeCloseTo(425, 4);
    expect(NavWorld.indoors(w.locate(1050, 495, 2050)!)).toBe(false);
  });

  it('walks from the street through the doorway, up the ramp, and stops at interior walls', async () => {
    const w = await world();
    const a = walk(w, [1050, 495, 2050], 1350, 2050);
    expect(a.hit).toMatchObject({ region: 1, polygon: 2 });
    expect(a.pos[1]).toBeCloseTo(450 + 95, 3);
    // north out of the landing: no floor beyond, a wall
    const b = walk(w, a.pos, 1350, 2200);
    expect(b.blocked).toBe(true);
    expect(b.pos[2]).toBeLessThan(2100.5);
    expect(b.hit).toMatchObject({ region: 1, polygon: 2 });
  });

  it('keeps a doorway shut while the gate says so', async () => {
    const w = await world();
    const seen: number[] = [];
    w.gate = (x) => { seen.push(x); return true; };
    const a = walk(w, [1050, 495, 2050], 1250, 2050);
    expect(a.blocked).toBe(true);
    expect(a.hit).toMatchObject({ region: 0 });
    expect(seen.length).toBeGreaterThan(0);
    expect(Math.min(...seen)).toBeGreaterThan(1099);
    w.gate = () => false;
    expect(walk(w, [1050, 495, 2050], 1250, 2050).hit).toMatchObject({ region: 1 });
  });

  it('finds a route to the highest reachable interior floor', async () => {
    const w = await world();
    const r = w.route([1050, 495, 2050], (h) => (h.region === 1 ? h.floorY : null))!;
    expect(r.end).toMatchObject({ region: 1, polygon: 2 });
    expect(r.polygons).toBe(4); // street, lobby, ramp, landing
    let p: [number, number, number] = [1050, 495, 2050];
    for (const [x, z] of r.waypoints) p = walk(w, p, x, z).pos;
    expect(p[1]).toBeCloseTo(545, 3);
  });

  it('counts the server packer’s false placements in front of buffer 0', () => {
    // 26 bytes shaped like a placement (rid 0x02000000, pivot = box min, a box 256 x 512 x 2816, turn 0), as the DSHD
    // schema header of real .sidi files happens to be.
    const fake = new W().u32(0x02000000);
    [0, 0, 0, 0, 0, -2816, 256, 512, 0].forEach((v) => fake.i16(v));
    fake.u8(0).u8(0).u8(0).u8(0);
    const sidi = sidiFile([{ rid: 0x38000001, pivot: [100, 400, 0], size: [300, 400, 100], rot: 0 }], fake.bytes());
    const known = (r: number) => r === 0x02000000 || r === 0x38000001;
    expect(serverPlacementShift(sidi, known)).toBe(1);
    expect(serverPlacementShift(files.get(5)!, known)).toBe(0);
    expect(parseInteriorPlacements(sidi).length).toBe(1);
  });
});

// The walking tests above route crossings through NavWorld.move; a polygon list with a collinear split must cross
// at the piece that holds the crossing point (a doorway between two wall pieces).
describe('nav: collinear edges', () => {
  it('crosses a doorway piece between two wall pieces on one line', () => {
    // outdoor A: x 0..300, z 100..200, south side split in three: wall, open (to B), wall; B below the open piece
    const A: SP = { verts: [[0, 100], [100, 100], [200, 100], [300, 100], [300, 200], [0, 200]], floor: 400,
      links: [[WALL, WALL], [0, 1], [WALL, WALL], [WALL, WALL], [WALL, WALL], [WALL, WALL]] };
    const B: SP = { verts: sq(100, 0, 200, 100), floor: 400, links: [[WALL, WALL], [WALL, WALL], [0, 0], [WALL, WALL]] };
    const w = new NavWorld();
    w.add(info, parseNav(navFile([[A, B]])));
    const r = walk(w, [1150, 495, 2150], 1150, 2050);
    expect(r.hit).toMatchObject({ region: 0, polygon: 1 });
    const blocked = walk(w, [1050, 495, 2150], 1050, 2050);
    expect(blocked.blocked).toBe(true);
    expect(blocked.hit).toMatchObject({ region: 0, polygon: 0 });
  });
});
