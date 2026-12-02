/**
 * Unit tests for Hyper Jump click-aim (`src/game/hyperjump-aim.ts`, `src/input/movement.ts`):
 *  - `hyperJumpLimits` (`client.dll 0x62662e00` distance/height clamp formulas)
 *  - `screenRay` / `projectPoint` exact round-trip under left-handed reversed-Z camera
 *  - `raycastJumpTarget` outdoor hit, rooftop priority, indoor rejection, range/height limits, sky miss
 *  - `MovementController.jumpTo` aimed `80 c2` packet with `HYPER_AIMED_PEAK` (1000.0), echo, and arc landing
 */
import { describe, expect, it } from 'vitest';
import {
  HYPER_AIMED_PEAK, HYPER_MAX_HEIGHT, HYPER_RANGE, MovementController,
  hyperJumpLimits, jumpSeconds, parseJumpStart,
} from '../src/input/movement';
import { projectPoint, raycastJumpTarget, screenRay } from '../src/game/hyperjump-aim';
import { NavWorld, POSITION_ABOVE_FLOOR, WALL, type NavPolygon } from '../src/world/nav';
import type { Camera } from '../src/render/math';

function makeQuadPoly(minX: number, maxX: number, minZ: number, maxZ: number, floorY: number): NavPolygon {
  // Plane: 0*x + 1*y + 0*z + (-floorY) = 0  =>  y = floorY
  const verts: [number, number][] = [[minX, minZ], [maxX, minZ], [maxX, maxZ], [minX, maxZ]];
  const edges = verts.map(([x, z], i) => {
    const [nx, nz] = verts[(i + 1) % 4];
    const ex = nx - x, ez = nz - z, len = Math.hypot(ex, ez) || 1;
    return { region: WALL, polygon: WALL, nx: -ez / len, nz: ex / len, x, z };
  });
  return { a: 0, b: 1, c: 0, d: -floorY, edges, minX, minZ, maxX, maxZ, winding: 1 };
}

function makeNavWorld(outdoorPolys: NavPolygon[], indoorPolys: NavPolygon[] = []): NavWorld {
  const nav = new NavWorld();
  const regions = [outdoorPolys, ...(indoorPolys.length ? [indoorPolys] : [])];
  nav.add(
    { index: 915, min: [0, 0, 0], max: [20000, 10000, 20000] } as any,
    { regions },
    1, // outdoorRegions = 1 (region 0 is outdoor, region 1+ is interior)
    10, // serverShift for interior regions
  );
  return nav;
}

describe('Hyper Jump limits and aimed jump packet (client.dll 0x62662e00 / 0x62220450)', () => {
  it('computes native distance and height clamps from Super Jump skill level', () => {
    expect(hyperJumpLimits(0)).toEqual({ maxDist: 900, maxHeight: 300 });
    expect(hyperJumpLimits(10)).toEqual({ maxDist: 1900, maxHeight: 4300 });
    expect(hyperJumpLimits(100)).toEqual({ maxDist: HYPER_RANGE, maxHeight: HYPER_MAX_HEIGHT });
    expect(hyperJumpLimits()).toEqual({ maxDist: HYPER_RANGE, maxHeight: HYPER_MAX_HEIGHT });
  });

  it('sends aimed 80 c2 with HyperJumpAimedPeakHeight (1000), waits for 80 c3 echo, and lands on target', () => {
    let t = 5000;
    const sent: Uint8Array[] = [];
    const m = new MovementController({ send: (b) => sent.push(b), now: () => t });
    const from: [number, number, number] = [1000, 495, 1000];
    const dest: [number, number, number] = [3000, 895, 1000]; // 2000 units horiz, +400 units up (rooftop)
    const navPt = { sector: 915, region: 0, polygon: 2 };

    const rec = m.jumpTo('hyper', from, dest, navPt);
    expect(typeof rec).not.toBe('string');
    if (typeof rec === 'string') return;
    expect(sent).toHaveLength(1);

    const parsed = parseJumpStart(sent[0])!;
    expect(parsed.hyper).toBe(true);
    expect(parsed.peak).toBe(HYPER_AIMED_PEAK);
    expect(parsed.dest).toEqual(dest);
    expect(parsed.nav).toEqual(navPt);
    expect(rec.seconds).toBeCloseTo(jumpSeconds(HYPER_AIMED_PEAK, 2000, true), 5);
    expect(m.pending).not.toBeNull();
    expect(m.flying).toBe(false);

    // Server clock echo 80 c3 <tick>
    const echo = new Uint8Array(6);
    echo[0] = 0x80; echo[1] = 0xc3;
    new DataView(echo.buffer).setUint32(2, parsed.tick, true);
    t += 20;
    expect(m.onRpc(echo)).toBe(true);
    expect(m.flying).toBe(true);

    // Mid-flight rises above chord by HYPER_AIMED_PEAK (1000)
    t += rec.seconds * 500;
    const mid = m.step();
    expect(mid.landed).toBe(false);
    expect(mid.pos![0]).toBeCloseTo(2000, 1);
    expect(mid.pos![1]).toBeCloseTo((495 + 895) / 2 + HYPER_AIMED_PEAK, 1);

    // Landing
    t += rec.seconds * 500 + 10;
    const end = m.step();
    expect(end.landed).toBe(true);
    expect(end.pos).toEqual(dest);
    expect(m.busy).toBe(false);
  });
});

describe('Hyper Jump screen raycast & landing validation (client.dll 0x6209f960)', () => {
  it('round-trips projectPoint and screenRay accurately across viewport positions', () => {
    const cam: Camera = { pos: [1000, 660, 1000], yaw: 0.7, pitch: -0.25 };
    const fovY = 1.1, w = 1024, h = 768;
    const worldPts: [number, number, number][] = [
      [2500, 400, 2200],
      [1800, 800, 3200],
      [3100, 400, 1900],
    ];
    for (const pt of worldPts) {
      const proj = projectPoint(cam, fovY, w, h, pt)!;
      expect(proj).not.toBeNull();
      const ray = screenRay(cam, fovY, w, h, proj[0], proj[1]);
      // The ray passes directly through `pt`
      const dx = pt[0] - ray.origin[0], dy = pt[1] - ray.origin[1], dz = pt[2] - ray.origin[2];
      const len = Math.hypot(dx, dy, dz);
      expect(ray.dir[0]).toBeCloseTo(dx / len, 5);
      expect(ray.dir[1]).toBeCloseTo(dy / len, 5);
      expect(ray.dir[2]).toBeCloseTo(dz / len, 5);
    }
  });

  it('hits outdoor ground, prioritizes closer outdoor rooftops, and rejects indoor / out-of-range / sky targets', () => {
    const street = makeQuadPoly(0, 15000, 0, 15000, 400);
    const rooftop = makeQuadPoly(2500, 3500, 2500, 3500, 1400);
    const indoorRoom = makeQuadPoly(1600, 2200, 1600, 2200, 600);
    const nav = makeNavWorld([street, rooftop], [indoorRoom]);
    const fromFeet: [number, number, number] = [1000, 495, 1000];
    const camOrigin: [number, number, number] = [1000, 660, 1000];
    const rayTo = (target: [number, number, number]) => {
      const dx = target[0] - camOrigin[0], dy = target[1] - camOrigin[1], dz = target[2] - camOrigin[2];
      const l = Math.hypot(dx, dy, dz);
      return [dx / l, dy / l, dz / l] as [number, number, number];
    };

    // 1. Valid outdoor street target
    const s1 = raycastJumpTarget(nav, camOrigin, rayTo([3000, 400, 1000]), fromFeet);
    expect(s1.valid).toBe(true);
    expect(s1.dest).toEqual([3000, 400 + POSITION_ABOVE_FLOOR, 1000]);
    expect(s1.nav).toEqual({ sector: 915, region: 0, polygon: 0 });
    expect(s1.peak).toBe(HYPER_AIMED_PEAK);

    // 2. Rooftop above street (aiming from higher vantage picks rooftop first, not street beneath)
    const highCam: [number, number, number] = [1000, 2200, 1000];
    const roofDir = (() => {
      const dx = 3000 - highCam[0], dy = 1400 - highCam[1], dz = 3000 - highCam[2];
      const l = Math.hypot(dx, dy, dz);
      return [dx / l, dy / l, dz / l] as [number, number, number];
    })();
    const sRoof = raycastJumpTarget(nav, highCam, roofDir, fromFeet);
    expect(sRoof.valid).toBe(true);
    expect(sRoof.dest![1]).toBeCloseTo(1400 + POSITION_ABOVE_FLOOR, 3);
    expect(sRoof.nav!.polygon).toBe(1);

    // 3. Indoor floor closer than street behind it -> rejected as 'indoor'
    const sIn = raycastJumpTarget(nav, [1900, 900, 1200], (() => {
      const dx = 0, dy = 600 - 900, dz = 1900 - 1200;
      const l = Math.hypot(dx, dy, dz);
      return [dx / l, dy / l, dz / l] as [number, number, number];
    })(), fromFeet);
    expect(sIn.valid).toBe(false);
    expect(sIn.reason).toBe('indoor');

    // 4. Outdoor street beyond maxDist (10,000 units > 8,000) -> rejected as 'range'
    const sFar = raycastJumpTarget(nav, camOrigin, rayTo([11000, 400, 1000]), fromFeet);
    expect(sFar.valid).toBe(false);
    expect(sFar.reason).toBe('range');
    expect(sFar.horizDist!).toBeGreaterThan(HYPER_RANGE);

    // 5. Sky ray -> rejected as 'none'
    const sSky = raycastJumpTarget(nav, camOrigin, [0, 0.8, 0.6], fromFeet);
    expect(sSky.valid).toBe(false);
    expect(sSky.reason).toBe('none');

    // 6. Custom maxHeight cap -> rejected as 'height'
    const sHigh = raycastJumpTarget(nav, highCam, roofDir, fromFeet, { maxHeight: 500 });
    expect(sHigh.valid).toBe(false);
    expect(sHigh.reason).toBe('height');
  });
});
