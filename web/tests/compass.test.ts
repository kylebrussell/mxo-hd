import { describe, expect, it } from 'vitest';
import { rotatedBox, transformAngle } from '../src/game/page-snap';
import { byteToYaw } from '../src/net/protocol';

/**
 * The HUD compass (Compass.uia): the ring (Compass_BG, _v2_compass_ring with N / NE / E … at their places) turns by
 * -yaw under the base's fixed orange pointer at 12 o'clock (Compass_Base), so the heading is at the top. Evidence
 * snapshots (page-snap.ts) used to draw the ring unrotated: a quarter or half turn has the same bounding box.
 */
const ringAngle = (yaw: number) => -yaw; // hud.ts renderCompass: rotate(-yaw rad)
/** Which of the ring's letters is under the pointer: the one at -ringAngle from N, clockwise. */
function atTop(angle: number) {
  const names = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const turn = (((-angle / (2 * Math.PI)) % 1) + 1) % 1;
  return names[Math.round(turn * 8) % 8];
}

describe('compass', () => {
  it('shows the heading at the top: ?tp - 00 north, - 40 east, - 80 south, - c0 west', () => {
    expect(atTop(ringAngle(byteToYaw(0x00)))).toBe('N');
    expect(atTop(ringAngle(byteToYaw(0x40)))).toBe('E');
    expect(atTop(ringAngle(byteToYaw(0x80)))).toBe('S');
    expect(atTop(ringAngle(byteToYaw(0xc0)))).toBe('W');
    expect(atTop(ringAngle(byteToYaw(0x20)))).toBe('NE');
  });

  it('page snapshots read the rotation of computed transforms', () => {
    expect(transformAngle('none')).toBe(0);
    expect(transformAngle('matrix(1.5, 0, 0, 1.5, 10, 20)')).toBe(0); // the HUD's scale + translate
    // rotate(-1.5708rad), as Chrome reports it: facing east
    expect(transformAngle('matrix(2.67949e-08, -1, 1, 2.67949e-08, 0, 0)')).toBeCloseTo(-Math.PI / 2);
    expect(transformAngle('matrix(-1, 0, 0, -1, 0, 0)')).toBeCloseTo(Math.PI);
    expect(transformAngle('matrix3d(0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)')).toBeCloseTo(Math.PI / 2);
  });

  it("draws a rotated element at its own size about its box's centre", () => {
    // A 112 × 112 ring at 1.5x HUD scale, turned 45°: the bounding box grows, the drawn ring doesn't.
    const s = 112 * 1.5, aabb = s * Math.SQRT2;
    const b = rotatedBox({ x: 100, y: 200, width: aabb, height: aabb }, 112, 112, Math.PI / 4);
    expect(b.origin).toBe('centre');
    expect(b.w).toBeCloseTo(s);
    expect(b.cx).toBeCloseTo(100 + aabb / 2);
    const flat = rotatedBox({ x: 5, y: 6, width: 30, height: 40 }, 20, 26, 0);
    expect(flat).toMatchObject({ cx: 5, cy: 6, w: 30, h: 40, origin: 'corner' });
  });
});
