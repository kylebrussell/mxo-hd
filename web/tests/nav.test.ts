import { describe, expect, it } from 'vitest';
import { W } from './synth';
import { NavWorld, WALL, parseNav } from '../src/world/nav';
import type { SectorInfo } from '../src/formats/metr';

// A SYNTHETIC .nav built from the layout in src/world/nav.ts (mxo-hd research/world-data/navmesh.py).
interface P { x0: number; z0: number; x1: number; z1: number; floor: number; nb?: [number, number, number, number] }
function navFile(polys: P[]): Uint8Array {
  const body = new W();
  for (const p of polys) {
    body.f32(0).f32(-1).f32(0).f32(p.floor).u32(4); // flat plane: floor = d
    const v = [[p.x0, p.z0], [p.x1, p.z0], [p.x1, p.z1], [p.x0, p.z1]];
    const n = [[0, -1], [1, 0], [0, 1], [-1, 0]];
    for (let i = 0; i < 4; i++) {
      const nb = p.nb?.[i] ?? -1;
      body.u16(nb < 0 ? WALL : 0).u16(nb < 0 ? WALL : nb).f32(n[i][0]).f32(n[i][1]).f32(v[i][0]).f32(v[i][1]);
    }
  }
  const b = body.bytes();
  const sec1 = new W().tag('NVMS').u32(0).u32(0).tag('NVPS').u32(b.length + 4).u32((b.length + 4) | 0x81000000).u32(polys.length).raw(b).tag('NVPL').bytes();
  const sec0 = new W().tag('SNAV').u32(0).u32(0).bytes();
  const head = 16 + 2 * 8;
  return new W().u32(0).u32(0).u32(2).u32(0).u32(head).u32(sec0.length).u32(head + sec0.length).u32(sec1.length).raw(sec0).raw(sec1).bytes();
}

// Sector at world (1000, 2000), 1000 x 1000. Polygon index in brackets; edges: 0 bottom, 1 right, 2 top, 3 left.
//   z 100..200:  [3] floor 600 (too high)   [4] floor 250 (a drop)
//   z   0..100:  [0] floor 400              [1] floor 400              [2] floor 430 (a step)
const polys: P[] = [
  { x0: 0, z0: 0, x1: 100, z1: 100, floor: 400, nb: [-1, 1, 3, -1] },
  { x0: 100, z0: 0, x1: 200, z1: 100, floor: 400, nb: [-1, 2, 4, 0] },
  { x0: 200, z0: 0, x1: 300, z1: 100, floor: 430, nb: [-1, -1, -1, 1] },
  { x0: 0, z0: 100, x1: 100, z1: 200, floor: 600, nb: [0, -1, -1, -1] },
  { x0: 100, z0: 100, x1: 200, z1: 200, floor: 250, nb: [1, -1, -1, -1] },
];
const info: SectorInfo = { index: 7, path: 'x/test_1.sid', name: 'test_1', min: [1000, 0, 2000], max: [2000, 1000, 3000], ssr: 0, sid: 0, sidi: 0, sidg: 0, nav: 1, cod: 0 };
const world = () => { const w = new NavWorld(); w.add(info, parseNav(navFile(polys))); return w; };

describe('nav: .nav decode and walking', () => {
  it('decodes sections, planes and edges', () => {
    const n = parseNav(navFile(polys));
    expect(n.regions.length).toBe(1);
    expect(n.regions[0].length).toBe(5);
    expect(n.regions[0][1].edges.map((e) => e.polygon)).toEqual([WALL, 2, 4, 0]);
    expect(n.regions[0][2].edges[0]).toMatchObject({ x: 200, z: 0, nx: 0, nz: -1 });
  });

  it('locates like the server (position = floor + 95)', () => {
    const w = world();
    expect(w.locate(1050, 495, 2050)).toMatchObject({ region: 0, polygon: 0, floorY: 400 });
    expect(w.locate(1050, 695, 2150)).toMatchObject({ polygon: 3, floorY: 600 });
    expect(w.locate(1150, 345, 2150)).toMatchObject({ polygon: 4, floorY: 250 });
    expect(w.locate(1500, 495, 2500)).toBeNull(); // in the sector, on no polygon
    expect(w.locate(5000, 495, 2500)).toBeNull(); // no sector
  });

  it('crosses open edges and slides along walls', () => {
    const w = world();
    const a = w.move([1050, 495, 2050], [1150, 495, 2050], 0.1);
    expect(a).toMatchObject({ blocked: false, grounded: true });
    expect(a.pos).toEqual([1150, 495, 2050]);
    // into the left wall at an angle: x stops at the wall, z keeps going
    const b = w.move([1050, 495, 2050], [950, 495, 2080], 0.1);
    expect(b.blocked).toBe(true);
    expect(b.pos[0]).toBeGreaterThanOrEqual(1000);
    expect(b.pos[0]).toBeLessThan(1001);
    expect(b.pos[2]).toBeCloseTo(2080, 3);
  });

  it('steps up small rises, refuses tall ones', () => {
    const w = world();
    const up = w.move([1150, 495, 2050], [1250, 495, 2050], 0.1);
    expect(up.pos).toEqual([1250, 525, 2050]);
    const tall = w.move([1050, 495, 2050], [1050, 495, 2150], 0.1);
    expect(tall.blocked).toBe(true);
    expect(tall.pos[2]).toBeLessThanOrEqual(2100);
    expect(tall.pos[1]).toBe(495);
  });

  it('falls with gravity off a drop and lands on the floor', () => {
    const w = world();
    let r = w.move([1150, 495, 2050], [1150, 495, 2150], 0.1);
    expect(r.grounded).toBe(false);
    expect(r.pos[1]).toBeLessThan(495);
    expect(r.pos[1]).toBeGreaterThan(345);
    let steps = 0;
    while (!r.grounded && steps++ < 50) r = w.move(r.pos, r.pos, 0.05);
    expect(r.pos[1]).toBe(345);
    expect(steps).toBeLessThan(20);
  });

  it('lets the player move freely where there is no mesh', () => {
    const w = world();
    expect(w.move([5000, 495, 5000], [5100, 495, 5000], 0.1)).toMatchObject({ pos: [5100, 495, 5000], hit: null });
  });
});
