/**
 * Game clock maths and the sun / moon billboard maths (pure functions; no GPU, no game data).
 */
import { describe, expect, it } from 'vitest';
import { DAY_LENGTH_S, GameClock, START_DAY_OFFSET, clockAt, formatTimeOfDay, isNight } from '../src/world/game-clock';
import { billboardBasis, billboardCorners, bodyDirection, bodyElevation, bodyUniform, bodyVisible, spriteHalfTan, type V3 } from '../src/world/sky-bodies';
import type { SkyState } from '../src/formats/sky';

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: V3) => Math.hypot(...a);
const deg = (a: V3, b: V3) => (Math.acos(Math.min(1, Math.max(-1, dot(a, b) / (len(a) * len(b))))) * 180) / Math.PI;

describe('game clock', () => {
  it('uses the client defaults: 3600 s days, offset 0.33', () => {
    expect(DAY_LENGTH_S).toBe(3600);
    expect(START_DAY_OFFSET).toBe(0.33);
    const r = clockAt(0, 28);
    expect(r.day).toBe(0);
    expect(r.fraction).toBeCloseTo(0.33, 10);
  });

  it('advances one day per dayLength and wraps at the calendar length', () => {
    expect(clockAt(1800, 28).fraction).toBeCloseTo(0.83, 10);
    const r = clockAt(3600 * 0.67, 28); // exactly the next midnight
    expect(r.day).toBe(1);
    expect(r.fraction).toBeCloseTo(0, 9);
    expect(clockAt(3600 * 27.9, 28).day).toBe(0); // 27.9 + 0.33 = 28.23 -> day 28 mod 28
    expect(clockAt(3600 * 27.9, 28).fraction).toBeCloseTo(0.23, 9);
    expect(clockAt(3600 * 5, 1).day).toBe(0); // one-day skies
    expect(clockAt(3600 * 3, 7).day).toBe(3);
  });

  it('handles negative times and odd inputs', () => {
    const r = clockAt(-3600 * 0.5, 28); // -0.5 + 0.33 = -0.17 -> day -1 = 27, 0.83
    expect(r.day).toBe(27);
    expect(r.fraction).toBeCloseTo(0.83, 9);
    expect(clockAt(100, 0).day).toBe(0);
    expect(clockAt(100, 28, 0).fraction).toBeCloseTo(100 / 3600 + 0.33, 9); // bad day length -> default
    expect(clockAt(30, 1, 30, 0).fraction).toBe(0);
  });

  it('formats HH:MM', () => {
    expect(formatTimeOfDay(0)).toBe('00:00');
    expect(formatTimeOfDay(0.5)).toBe('12:00');
    expect(formatTimeOfDay(0.75 + 0.5 / 1440)).toBe('18:00');
    expect(formatTimeOfDay(19.5 / 24)).toBe('19:30');
    expect(formatTimeOfDay(1)).toBe('00:00');
  });

  it('falls back to the wall clock, then follows set / sim time with the local clock', () => {
    let mono = 1000, wall = 3600 * 1000 * 10; // 10 h since the epoch
    const c = new GameClock({ monotonic: () => mono, wall: () => wall });
    expect(c.source).toBe('wall');
    expect(c.seconds()).toBe(36000);
    expect(c.read(28).day).toBe(10);
    expect(c.read(28).fraction).toBeCloseTo(0.33, 9);
    c.fromSimTime(1_800_000, 1000); // 1800 s of sim time, received at mono 1000
    expect(c.source).toBe('sim');
    expect(c.seconds()).toBe(1800);
    mono = 1000 + 900_000; // 900 s later
    expect(c.seconds()).toBe(2700);
    expect(c.read(28).fraction).toBeCloseTo((2700 / 3600 + 0.33) % 1, 9);
    c.setTime(0);
    expect(c.source).toBe('set');
    expect(c.read(1).fraction).toBeCloseTo(0.33, 9);
    c.setTime(NaN); // ignored
    expect(c.seconds()).toBe(0);
    c.useWallClock();
    wall = 0;
    expect(c.seconds()).toBe(0);
    expect(c.source).toBe('wall');
  });

  it('reads ?time=, ?daylength= and ?day= overrides', () => {
    const c = GameClock.fromUrl('?auto&time=19.5&daylength=120&day=30', { monotonic: () => 0, wall: () => 0 });
    expect(c.dayLength).toBe(120);
    expect(c.fixedHour).toBe(19.5);
    expect(c.read(28).fraction).toBeCloseTo(19.5 / 24, 9);
    expect(c.read(28).day).toBe(2);
    expect(c.timeOfDay()).toBe('19:30');
    const d = GameClock.fromUrl(new URLSearchParams('time=&daylength=-5&day=x'), { wall: () => 0 });
    expect(d.fixedHour).toBeNull();
    expect(d.dayLength).toBe(3600);
    expect(d.fixedDay).toBeNull();
    expect(GameClock.fromUrl('?time=36').fixedHour).toBe(12);
    // the day length drives the wall-clock fallback too
    const e = GameClock.fromUrl('?daylength=60', { wall: () => 30_000 });
    expect(e.read(1).fraction).toBeCloseTo((0.5 + 0.33) % 1, 9);
  });
});

describe('night', () => {
  const state = (exteriorLights: boolean, sunEw: number): SkyState => ({ exteriorLights, sun: { angles: [sunEw, 110] } } as unknown as SkyState);
  it('is the exterior-lights switch, or the sun below the horizon', () => {
    expect(isNight(state(false, 90))).toBe(false);
    expect(isNight(state(true, 90))).toBe(true);
    expect(isNight(state(false, 270))).toBe(true);
    expect(isNight(state(false, 5))).toBe(false);
    expect(isNight(null)).toBe(false);
  });
});

describe('sun and moon placement', () => {
  it('follows the tsec angle convention (EW along the arc, NS tilts it)', () => {
    const noon = bodyDirection(90, 110);
    expect(noon[0]).toBeCloseTo(0, 9);
    expect(noon[1]).toBeCloseTo(Math.sin((110 * Math.PI) / 180), 9);
    expect(noon[2]).toBeCloseTo(Math.cos((110 * Math.PI) / 180), 9);
    expect(len(noon)).toBeCloseTo(1, 9);
    expect(bodyElevation(270, 110)).toBeLessThan(-0.9); // midnight sun far below
    expect(bodyElevation(5.8, 110)).toBeGreaterThan(0); // just risen at 06:00
    expect(bodyElevation(185, 110)).toBeLessThan(0); // set
    bodyDirection(0, 110).forEach((x, i) => expect(x).toBeCloseTo([1, 0, 0][i], 12));
    expect(bodyDirection(90, 90)[1]).toBeCloseTo(1, 9);
  });

  it('agrees with the directional light by day (same side, within the authored NS tilt)', () => {
    // default.tsec: sun NS 110, light NS 135; EW nearly equal by day (the light keeps a little height at dawn/dusk)
    for (const [sunEw, lightEw] of [[47.9, 52.4], [90, 90], [132.1, 127.6]]) {
      const s = bodyDirection(sunEw, 110), l = bodyDirection(lightEw, 135);
      expect(dot(s, l)).toBeGreaterThan(0.85);
      expect(deg(s, l)).toBeLessThan(30);
      expect(Math.sign(s[0] || 1)).toBe(Math.sign(l[0] || 1));
      expect(Math.sign(s[2])).toBe(Math.sign(l[2]));
    }
  });

  it('sizes by WR_SkyBox_Base_Sprite_Size / _Dist', () => {
    expect(spriteHalfTan(1)).toBeCloseTo(0.1, 12);
    expect(spriteHalfTan(1.25)).toBeCloseTo(0.125, 12);
    expect(spriteHalfTan(-1)).toBe(0);
    expect(2 * Math.atan(spriteHalfTan(1)) * 180 / Math.PI).toBeCloseTo(11.42, 2);
  });
});

describe('billboards', () => {
  it('build an upright orthonormal basis facing the viewer', () => {
    for (const d of [bodyDirection(30, 110), bodyDirection(90, 110), bodyDirection(160, 135), [0, 0, 1] as V3, [0, 1, 0] as V3, [0, -1, 0] as V3]) {
      const { right, up } = billboardBasis(d);
      expect(len(right)).toBeCloseTo(1, 9);
      expect(len(up)).toBeCloseTo(1, 9);
      expect(dot(right, d)).toBeCloseTo(0, 9);
      expect(dot(up, d)).toBeCloseTo(0, 9);
      expect(dot(right, up)).toBeCloseTo(0, 9);
      if (Math.abs(d[1]) < 0.99) { expect(right[1]).toBeCloseTo(0, 9); expect(up[1]).toBeGreaterThan(0); }
    }
    // looking along +z (LithTech forward) the billboard's right is +x and up is +y
    const { right, up } = billboardBasis([0, 0, 1]);
    expect(right).toEqual([1, 0, 0]);
    expect(up).toEqual([0, 1, 0]);
  });

  it('corners span the body\'s angular size around its direction', () => {
    const d = bodyDirection(60, 110);
    const cs = billboardCorners(d, 1);
    expect(cs).toHaveLength(4);
    const h = spriteHalfTan(1);
    for (const c of cs) expect(deg(c, d)).toBeCloseTo((Math.atan(h * Math.SQRT2) * 180) / Math.PI, 6);
    // opposite corners are symmetric about the centre
    const mid = cs[0].map((x, i) => (x + cs[3][i]) / 2) as V3;
    mid.forEach((x, i) => expect(x).toBeCloseTo(d[i], 9));
    // corner 0 is bottom-left (uv 0,1), corner 3 top-right (uv 1,0)
    const { right, up } = billboardBasis(d);
    expect(dot(cs[3], up)).toBeGreaterThan(dot(cs[0], up));
    expect(dot(cs[3], right)).toBeGreaterThan(dot(cs[0], right));
  });

  it('packs the uniform and skips invisible bodies', () => {
    const u = bodyUniform([90, 110], 1.25, [1, 0.5, 0.25], 1.4, true);
    expect(u.length).toBe(20);
    expect(u[3]).toBeCloseTo(0.125, 6);
    expect([...u.slice(12, 16)]).toEqual([1, 0.5, 0.25, 1]); // alpha clamped
    expect(u[16]).toBe(1);
    expect(bodyUniform([90, 110], 1, [1, 1, 1], 0.5, false)[16]).toBe(0);
    const b = { texture: 7, scale: 1, alpha: 1, color: [1, 1, 1] as [number, number, number] };
    expect(bodyVisible(b, true)).toBe(true);
    expect(bodyVisible({ ...b, scale: 0 }, true)).toBe(false);
    expect(bodyVisible({ ...b, texture: 0 }, false)).toBe(false);
    expect(bodyVisible({ ...b, alpha: 0 }, false)).toBe(false);
    expect(bodyVisible({ ...b, color: [0, 0, 0] }, true)).toBe(false); // the midnight sun: black, additive
    expect(bodyVisible({ ...b, color: [0, 0, 0] }, false)).toBe(true); // a black alpha-blended body still covers
  });
});
