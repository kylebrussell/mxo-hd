import { describe, expect, it } from 'vitest';
import { NavWorld, POSITION_ABOVE_FLOOR, WALL, type NavPolygon } from '../src/world/nav';
import { decodeSectorNavPack, packSectorNav, unpackSectorNav, type SectorNavPack } from '../src/world/sector-nav-pack';
import { raycastJumpTarget } from '../src/game/hyperjump-aim';
import { climbingInterior } from '../src/world/objects-e2e';
import type { SectorInfo } from '../src/formats/metr';

function quad(
  x0: number, z0: number, x1: number, z1: number,
  y0: number, slopeX = 0,
  links: [number, number][] = [[WALL, 0], [WALL, 0], [WALL, 0], [WALL, 0]],
): NavPolygon {
  // Plane: slopeX * x - y + (y0 - slopeX * x0) = 0  =>  y = slopeX * (x - x0) + y0
  // Using a*x + b*y + c*z + d = 0 with b = 1: a = -slopeX, b = 1, c = 0, d = -(y0 - slopeX * x0)
  const a = -slopeX, b = 1, c = 0, d = -(y0 - slopeX * x0);
  const pts: [number, number][] = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
  const edges = pts.map(([x, z], i) => {
    const [nx0, nz0] = pts[(i + 1) % 4];
    const ex = nx0 - x, ez = nz0 - z, len = Math.hypot(ex, ez) || 1;
    return { region: links[i][0], polygon: links[i][1], nx: ez / len, nz: -ex / len, x, z };
  });
  return { a, b, c, d, edges, minX: x0, minZ: z0, maxX: x1, maxZ: z1, winding: 1 };
}

function makeFixture(): { info: SectorInfo; pack: SectorNavPack } {
  const info = {
    index: 915, name: 'slums_test', min: [10000, -1000, 2000], max: [15000, 3000, 7000],
    nav: 1, sid: 2, sidi: 3, sidg: 4,
  } as unknown as SectorInfo;
  // Outdoor region 0: two adjacent ground quads joined along x=1000 (edge 1 of poly 0 <-> edge 3 of poly 1)
  // plus a rooftop quad above poly 0 at y=600.
  const out0 = quad(0, 0, 1000, 1000, 400, 0, [[WALL, 0], [0, 1], [WALL, 0], [WALL, 0]]);
  const out1 = quad(1000, 0, 2000, 1000, 400, 0, [[WALL, 0], [1, 0], [WALL, 0], [0, 0]]);
  const roof = quad(100, 100, 900, 900, 600);
  // Indoor region 1 (placement 0): ground-level room at x=[2000, 2600] + climbing ramp up to y=800
  const in0 = quad(2000, 0, 2600, 1000, 400);
  const in1 = quad(2600, 0, 3400, 1000, 400, 1.0); // climbs 400 -> 1200 (centroid 800, span 400 >= 300)
  const pack: SectorNavPack = {
    regions: [[out0, out1, roof], [in0, in1]],
    outdoorRegions: 1,
    statics: [{ key: 'door1', mxoId: 42, sector: 915, staticId: 1, goid: 645, pos: [12000, 400, 2500], quat: [0, 0, 0, 1], yaw: 0, source: 'prefab', door: true } as any],
  };
  return { info, pack };
}

describe('compact typed-array NavWorld (frame round 22)', () => {
  it('matches unpacked NavWorld bit-for-bit across locate, exclude, move, route, raycastJumpTarget, and climbingInterior', () => {
    const { info, pack } = makeFixture();
    const bytes = packSectorNav(pack);

    const unpacked = unpackSectorNav(bytes);
    const decoded = decodeSectorNavPack(bytes);

    const navOld = new NavWorld();
    const navNew = new NavWorld();
    navOld.add(info, { regions: unpacked.regions }, unpacked.outdoorRegions);
    navNew.add(info, { regions: [], packed: decoded.packed }, decoded.outdoorRegions);

    expect(decoded.statics).toEqual(unpacked.statics);
    expect(navNew.sectors[0].nav.regions.length).toBe(0);
    expect(navNew.stats()).toEqual({
      sectors: 1,
      compactSectors: 1,
      packedBytes: expect.any(Number),
    });
    expect(navNew.stats().packedBytes).toBeGreaterThan(0);

    // 1. locate / locateFeet at ground, rooftop, shared edge, indoor, and outside
    const probes: [number, number, number][] = [
      [10500, 400 + POSITION_ABOVE_FLOOR, 2500],
      [10500, 600 + POSITION_ABOVE_FLOOR, 2500],
      [11000, 400 + POSITION_ABOVE_FLOOR, 2500], // shared edge
      [12300, 400 + POSITION_ABOVE_FLOOR, 2500], // indoors
      [13000, 600 + POSITION_ABOVE_FLOOR, 2500], // indoor ramp
      [14900, 400 + POSITION_ABOVE_FLOOR, 6900], // outside any poly
    ];
    for (const [x, y, z] of probes) {
      const a = navOld.locate(x, y, z);
      const b = navNew.locate(x, y, z);
      if (!a) {
        expect(b).toBeNull();
      } else {
        expect(b).not.toBeNull();
        expect(b!.region).toBe(a.region);
        expect(b!.polygon).toBe(a.polygon);
        expect(b!.floorY).toBe(a.floorY);
        expect(b!.poly).toEqual(a.poly);
      }
    }

    // 2. exclude skips the exact polygon materialized from packed arrays
    const onEdgeOld = navOld.locateFeet(11000, 400, 2500)!;
    const onEdgeNew = navNew.locateFeet(11000, 400, 2500)!;
    const otherOld = navOld.locateFeet(11000, 400, 2500, 200, onEdgeOld.poly)!;
    const otherNew = navNew.locateFeet(11000, 400, 2500, 200, onEdgeNew.poly)!;
    expect(otherNew.region).toBe(otherOld.region);
    expect(otherNew.polygon).toBe(otherOld.polygon);
    expect(otherNew.polygon).not.toBe(onEdgeNew.polygon);

    // 3. move: cross shared edge, slide on wall, and respect doorway gate
    const steps: [[number, number, number], [number, number, number]][] = [
      [[10900, 495, 2500], [11200, 495, 2500]], // cross shared outdoor edge
      [[11200, 495, 2500], [11200, 495, 1900]], // hit south wall and slide
      [[11950, 495, 2500], [12150, 495, 2500]], // cross into indoor placement
    ];
    for (const [from, to] of steps) {
      const mOld = navOld.move(from, to, 0.05);
      const mNew = navNew.move(from, to, 0.05);
      expect(mNew.pos).toEqual(mOld.pos);
      expect(mNew.grounded).toBe(mOld.grounded);
      expect(mNew.blocked).toBe(mOld.blocked);
      expect(mNew.hit?.region).toBe(mOld.hit?.region);
      expect(mNew.hit?.polygon).toBe(mOld.hit?.polygon);
    }

    // 4. route from outdoor poly 0 into indoor ramp
    const rOld = navOld.route([10500, 495, 2500], (h) => (h.region === 1 && h.polygon === 1 ? Infinity : null));
    const rNew = navNew.route([10500, 495, 2500], (h) => (h.region === 1 && h.polygon === 1 ? Infinity : null));
    expect(rNew).not.toBeNull();
    expect(rNew!.waypoints).toEqual(rOld!.waypoints);
    expect(rNew!.end.region).toBe(rOld!.end.region);
    expect(rNew!.end.polygon).toBe(rOld!.end.polygon);

    // 5. raycastJumpTarget (outdoor rooftop valid + indoor rejected)
    const feet: [number, number, number] = [10500, 495, 2500];
    const roofOld = raycastJumpTarget(navOld, [10500, 1200, 2500], [0, -1, 0], feet);
    const roofNew = raycastJumpTarget(navNew, [10500, 1200, 2500], [0, -1, 0], feet);
    expect(roofNew).toEqual(roofOld);
    expect(roofNew.valid).toBe(true);

    const indOld = raycastJumpTarget(navOld, [12300, 1200, 2500], [0, -1, 0], feet);
    const indNew = raycastJumpTarget(navNew, [12300, 1200, 2500], [0, -1, 0], feet);
    expect(indNew).toEqual(indOld);
    expect(indNew.valid).toBe(false);
    expect(indNew.reason).toBe('indoor');

    // 6. climbingInterior
    const cOld = climbingInterior(navOld, feet);
    const cNew = climbingInterior(navNew, feet);
    expect(cNew).toEqual(cOld);
    expect(cNew).not.toBeNull();
    expect(cNew!.region).toBe(1);
  });
});
