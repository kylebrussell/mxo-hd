import { describe, expect, it } from 'vitest';
import { COOLDOWN_WIPE_COLOR, cooldownSweep } from '../src/ui/uia/toolbar-cooldown';

describe('ToolBar.uia CUIWipe cooldown sweep (client.dll 0x6243a2d0 / 0x6243a510 / 0x6243af90)', () => {
  it('is inactive when missing, zero-duration, or already expired', () => {
    expect(cooldownSweep(undefined, 1000)).toEqual({
      active: false, progress: 1, remaining: 0, remainDeg: 0, background: '',
    });
    expect(cooldownSweep({ until: 5000, seconds: 0 }, 1000).active).toBe(false);
    expect(cooldownSweep({ until: 1000, seconds: 10 }, 1000).active).toBe(false);
    expect(cooldownSweep({ until: 900, seconds: 10 }, 1000).active).toBe(false);
  });

  it('covers 100% of the icon with half-opaque black (0x80000000) at t=0', () => {
    const s = cooldownSweep({ until: 11000, seconds: 10 }, 1000);
    expect(s.active).toBe(true);
    expect(s.progress).toBeCloseTo(0, 5);
    expect(s.remaining).toBeCloseTo(10, 5);
    expect(s.remainDeg).toBe(360);
    expect(s.background).toBe(COOLDOWN_WIPE_COLOR);
  });

  it('sweeps counter-clockwise from 12 oclock as elapsed time advances (270 / 180 / 90 deg)', () => {
    const cd = { until: 11000, seconds: 10 }; // start=1000, end=11000

    // 25% elapsed: top-left quadrant uncovered (270..360 deg clear), 0..270 deg dark
    const q1 = cooldownSweep(cd, 3500);
    expect(q1.active).toBe(true);
    expect(q1.progress).toBeCloseTo(0.25, 5);
    expect(q1.remainDeg).toBe(270);
    expect(q1.background).toBe(
      `conic-gradient(from 0deg, ${COOLDOWN_WIPE_COLOR} 0deg 270deg, transparent 270deg 360deg)`,
    );

    // 50% elapsed: left half uncovered, right half (0..180 deg) dark
    const q2 = cooldownSweep(cd, 6000);
    expect(q2.progress).toBeCloseTo(0.5, 5);
    expect(q2.remainDeg).toBe(180);
    expect(q2.background).toContain('0deg 180deg, transparent 180deg 360deg');

    // 75% elapsed: only top-right quadrant (0..90 deg) remains dark
    const q3 = cooldownSweep(cd, 8500);
    expect(q3.progress).toBeCloseTo(0.75, 5);
    expect(q3.remainDeg).toBe(90);
    expect(q3.background).toContain('0deg 90deg, transparent 90deg 360deg');
  });

  it('clamps future start times to 360 deg and ends cleanly near zero remaining angle', () => {
    // Clock slightly before start: remaining clamped to total duration (360 deg)
    const early = cooldownSweep({ until: 12000, seconds: 10 }, 1000);
    expect(early.active).toBe(true);
    expect(early.remainDeg).toBe(360);
    expect(early.background).toBe(COOLDOWN_WIPE_COLOR);

    // Monotonically shrinking across sub-second frames
    const cd = { until: 11000, seconds: 10 };
    const a = cooldownSweep(cd, 1500).remainDeg;
    const b = cooldownSweep(cd, 1800).remainDeg;
    const c = cooldownSweep(cd, 2100).remainDeg;
    expect(a).toBeGreaterThan(b);
    expect(b).toBeGreaterThan(c);

    // Sub-0.125 deg remaining rounds to 0 -> inactive
    expect(cooldownSweep({ until: 11000, seconds: 10 }, 10999).active).toBe(false);
  });
});
