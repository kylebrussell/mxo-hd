import { describe, expect, it } from 'vitest';
import { Jitter, halton, jitterPhases, jitterProjection, jitterSequence, jitterToNdc } from '../src/render/post/jitter';
import { DynamicResolution } from '../src/render/post/dynres';
import { REFERENCE_ASPECT, capSize, horPlusFovY, horizontalFov, scaledSize } from '../src/render/post/view';
import {
  PRESETS, PRESET_NAMES, RESOLUTION_CAPS, STORAGE_KEY, SettingsStore, applyPreset, defaultSettings, deserialize, matchPreset, sanitize, serialize,
} from '../src/render/settings';
import { cascadeSplits, clipPlanesZ01, computeCascades, lightBasis, sliceSphere } from '../src/render/post/shadows';
import { invert4 } from '../src/render/post/chain';
import { autoUiScale } from '../src/render/settings-panel';
import { mul4, perspectiveReversedLH, viewLH } from '../src/render/math';

const apply = (m: Float32Array | Float64Array, v: number[]) => [0, 1, 2, 3].map((r) => m[r] * v[0] + m[4 + r] * v[1] + m[8 + r] * v[2] + m[12 + r] * v[3]);

describe('jitter', () => {
  it('halton radical inverse', () => {
    expect([1, 2, 3, 4].map((i) => halton(i, 2))).toEqual([0.5, 0.25, 0.75, 0.125]);
    expect(halton(1, 3)).toBeCloseTo(1 / 3);
    expect(halton(2, 3)).toBeCloseTo(2 / 3);
    expect(halton(4, 3)).toBeCloseTo(1 / 9 + 1 / 3);
  });
  it('sequence is centred, in range, and well distributed', () => {
    const s = jitterSequence(16);
    expect(s.length).toBe(16);
    for (const [x, y] of s) { expect(x).toBeGreaterThanOrEqual(-0.5); expect(x).toBeLessThan(0.5); expect(y).toBeGreaterThanOrEqual(-0.5); expect(y).toBeLessThan(0.5); }
    const mx = s.reduce((a, p) => a + p[0], 0) / s.length, my = s.reduce((a, p) => a + p[1], 0) / s.length;
    expect(Math.abs(mx)).toBeLessThan(0.05); expect(Math.abs(my)).toBeLessThan(0.05);
    // every 4x4 sub-pixel cell of the base-2 axis is hit exactly once by 16 points
    expect(new Set(s.map(([x]) => Math.floor((x + 0.5) * 16))).size).toBe(16);
    // no duplicates
    expect(new Set(s.map(([x, y]) => `${x},${y}`)).size).toBe(16);
  });
  it('phases grow with the upscale ratio', () => {
    expect(jitterPhases(1920, 1920)).toBe(8);
    expect(jitterPhases(960, 1920)).toBe(32);
    expect(jitterPhases(480, 3840)).toBe(64);
  });
  it('Jitter cycles', () => {
    const j = new Jitter(); j.setPhases(8);
    const a = Array.from({ length: 8 }, () => j.next());
    expect(j.next()).toEqual(a[0]);
  });
  it('jittered projection moves the image by the jitter in pixels', () => {
    const W = 1600, H = 900;
    const P = perspectiveReversedLH(1.1, W / H, 10);
    const [nx, ny] = jitterToNdc(0.25, -0.4, W, H);
    const J = jitterProjection(P, nx, ny);
    for (const p of [[100, 50, 900, 1], [-300, 20, 5000, 1], [0, 0, 12, 1]]) {
      const a = apply(P, p), b = apply(J, p);
      const px = (c: number[]) => [(c[0] / c[3] * 0.5 + 0.5) * W, (0.5 - c[1] / c[3] * 0.5) * H];
      const [ax, ay] = px(a), [bx, by] = px(b);
      expect(bx - ax).toBeCloseTo(0.25, 3);
      expect(by - ay).toBeCloseTo(-0.4, 3);
      expect(b[2] / b[3]).toBeCloseTo(a[2] / a[3], 9); // depth unchanged
    }
  });
});

describe('Hor+ field of view', () => {
  const v = (60 * Math.PI) / 180;
  it('keeps the vertical FOV for 4:3 and wider', () => {
    expect(horPlusFovY(v, 4 / 3)).toBe(v);
    expect(horPlusFovY(v, 16 / 9)).toBe(v);
    expect(horPlusFovY(v, 32 / 9)).toBe(v);
  });
  it('widescreen sees more to the sides', () => {
    const h43 = horizontalFov(v, 4 / 3), h169 = horizontalFov(horPlusFovY(v, 16 / 9), 16 / 9), h219 = horizontalFov(horPlusFovY(v, 21 / 9), 21 / 9);
    expect(h169).toBeGreaterThan(h43);
    expect(h219).toBeGreaterThan(h169);
    expect((h169 * 180) / Math.PI).toBeCloseTo(91.49, 1);
  });
  it('narrow windows keep the 4:3 horizontal FOV (no cropping)', () => {
    const h43 = horizontalFov(v, REFERENCE_ASPECT);
    for (const a of [1, 9 / 16, 0.5]) expect(horizontalFov(horPlusFovY(v, a), a)).toBeCloseTo(h43, 9);
    expect(horPlusFovY(v, 1)).toBeGreaterThan(v);
  });
  it('scaled render sizes', () => {
    expect(scaledSize(1920, 1080, 0.5)).toEqual([960, 540]);
    expect(scaledSize(3840, 2160, 2, 8192)).toEqual([7680, 4320]);
    const [w, h] = scaledSize(5120, 1440, 2, 8192);
    expect(w).toBeLessThanOrEqual(8192); expect(w / h).toBeCloseTo(5120 / 1440, 2);
    expect(scaledSize(1, 1, 0.5)).toEqual([1, 1]);
  });
  it('resolution cap keeps the aspect and stays under the pixel budget', () => {
    expect(capSize(1600, 900, 8192, 0)).toEqual([1600, 900]);
    expect(capSize(1600, 900, 8192, 1920 * 1080)).toEqual([1600, 900]); // under the cap: untouched
    const [w, h] = capSize(3072, 2304, 8192, 1920 * 1080);
    expect(w * h).toBeLessThanOrEqual(1920 * 1080);
    expect(w * h).toBeGreaterThan(1920 * 1080 * 0.99);
    expect(w / h).toBeCloseTo(3072 / 2304, 2);
    expect(capSize(3840, 2160, 8192, 1920 * 1080)).toEqual([1920, 1080]);
    expect(capSize(16000, 9000, 8192, 0)[0]).toBeLessThanOrEqual(8192);
    expect(capSize(0, 0, 8192, 1280 * 720)).toEqual([1, 1]);
  });
});

describe('dynamic resolution', () => {
  it('drops in proportion to the overload and recovers with GPU headroom', () => {
    const dr = new DynamicResolution({ targetMs: 16.6, min: 0.5, max: 1, gpuTimed: true });
    // GPU cost model: 24 ms at scale 1, proportional to pixels
    const cost = (s: number) => 24 * s * s;
    for (let i = 0; i < 300; i++) dr.update(cost(dr.scale));
    expect(cost(dr.scale)).toBeLessThan(16.6);
    expect(dr.scale).toBeGreaterThanOrEqual(0.7);
    expect(dr.scale).toBeLessThanOrEqual(0.85);
    // load goes away: back up to max
    for (let i = 0; i < 600; i++) dr.update(6 * dr.scale * dr.scale);
    expect(dr.scale).toBe(1);
  });
  it('respects min / max and quantises', () => {
    const dr = new DynamicResolution({ targetMs: 8, min: 0.6, max: 0.9, step: 0.05, gpuTimed: true });
    for (let i = 0; i < 500; i++) dr.update(100);
    expect(dr.scale).toBe(0.6);
    for (let i = 0; i < 500; i++) dr.update(0.5);
    expect(dr.scale).toBe(0.9);
    expect(Math.abs(dr.scale / 0.05 - Math.round(dr.scale / 0.05))).toBeLessThan(1e-9);
  });
  it('does not oscillate around the target', () => {
    const dr = new DynamicResolution({ targetMs: 16.6, min: 0.5, max: 1, gpuTimed: true });
    const seen: number[] = [];
    for (let i = 0; i < 2000; i++) { dr.update(20 * dr.scale * dr.scale); if (i > 500) seen.push(dr.scale); }
    expect(new Set(seen).size).toBeLessThanOrEqual(2);
  });
  it('CPU-timed: steps down when over, probes up, backs off after a failed probe', () => {
    const dr = new DynamicResolution({ targetMs: 16.6, min: 0.5, max: 1, gpuTimed: false });
    // vsync-like: 16.6 ms when cheap enough (scale <= 0.8), else 33 ms
    const t = (s: number) => (s <= 0.8 + 1e-9 ? 16.6 : 33.3);
    let ups = 0, prev = dr.scale;
    for (let i = 0; i < 6000; i++) { dr.update(t(dr.scale)); if (dr.scale > prev) ups++; prev = dr.scale; }
    expect(dr.scale).toBeLessThanOrEqual(0.8 + 1e-9);
    expect(dr.scale).toBeGreaterThanOrEqual(0.75);
    // probes become rare (exponential back-off): far fewer than 6000 / 120
    expect(ups).toBeLessThan(15);
  });
  it('ignores garbage samples', () => {
    const dr = new DynamicResolution({ targetMs: 16, min: 0.5, max: 1 });
    dr.update(NaN); dr.update(-1); dr.update(Infinity);
    expect(dr.scale).toBe(1);
  });
});

describe('settings', () => {
  it('presets are distinct and recognised', () => {
    for (const p of PRESET_NAMES) expect(matchPreset(applyPreset(defaultSettings(), p))).toBe(p);
    expect(PRESETS.classic.hdr).toBe(false);
    expect(PRESETS.classic.bloom || PRESETS.classic.ssao || PRESETS.classic.atmosphere).toBe(false);
    expect(PRESETS.classic.shadows).toBe('off');
    expect(PRESETS.remastered.aa).toBe('taa');
    expect(PRESETS.remastered.hdr && PRESETS.remastered.bloom && PRESETS.remastered.ssao).toBe(true);
    expect(PRESETS.remastered.shadows).toBe('high');
    // resolution cap: classic and remastered native; low / medium / high at 720p / 1080p / 4K pixel counts
    expect([PRESETS.classic.maxPixels, PRESETS.remastered.maxPixels]).toEqual([0, 0]);
    expect([PRESETS.low.maxPixels, PRESETS.medium.maxPixels, PRESETS.high.maxPixels]).toEqual([1280 * 720, 1920 * 1080, 3840 * 2160]);
    for (const p of PRESET_NAMES) expect(RESOLUTION_CAPS).toContain(PRESETS[p].maxPixels);
  });
  it('merged world shadows (worldBundles): off by default, in no preset, and not part of matching one', () => {
    expect(defaultSettings().worldBundles).toBe(false);
    for (const p of PRESET_NAMES) expect(defaultSettings(p).worldBundles).toBe(false);
    expect(matchPreset({ ...defaultSettings('high'), worldBundles: true })).toBe('high');
    expect(sanitize({ worldBundles: true }).worldBundles).toBe(true);
    expect(sanitize({ worldBundles: 'yes' }).worldBundles).toBe(false);
  });
  it('resolution cap: saved values outside the steps and settings saved before it existed', () => {
    expect(sanitize({ maxPixels: 12345 }).maxPixels).toBe(defaultSettings().maxPixels);
    expect(sanitize({ maxPixels: 0 }).maxPixels).toBe(0);
    // settings saved before the cap: the saved preset's cap, so the preset still matches
    const old = { ...defaultSettings('medium') } as Record<string, unknown>;
    delete old.maxPixels;
    const back = deserialize(JSON.stringify({ v: 1, preset: 'medium', settings: old }));
    expect(back.preset).toBe('medium');
    expect(back.settings.maxPixels).toBe(1920 * 1080);
  });
  it('round-trips through serialisation', () => {
    const s = { ...applyPreset(defaultSettings(), 'remastered'), fovDeg: 70, uiScale: 1.5, targetFps: 144 };
    const back = deserialize(serialize(s));
    expect(back.settings).toEqual(s);
    expect(back.preset).toBe('remastered');
    const c = { ...s, bloomIntensity: 0.9 };
    expect(deserialize(serialize(c)).preset).toBe('custom');
  });
  it('repairs bad input', () => {
    expect(deserialize('not json').settings).toEqual(defaultSettings());
    expect(deserialize(JSON.stringify({ v: 99, settings: {} })).settings).toEqual(defaultSettings());
    const s = sanitize({ renderScale: 9, aa: 'ssaa', anisotropy: 3, exposure: -10, shadows: 'ultra', fovDeg: 'wide', uiScale: 0, junk: 1 });
    expect(s.renderScale).toBe(2);
    expect(s.aa).toBe(defaultSettings().aa);
    expect(s.anisotropy).toBe(defaultSettings().anisotropy);
    expect(s.exposure).toBe(-3);
    expect(s.shadows).toBe(defaultSettings().shadows);
    expect(s.fovDeg).toBe(defaultSettings().fovDeg);
    expect(s.uiScale).toBe(0);
    expect('junk' in s).toBe(false);
  });
  it('store persists and applies URL presets without saving them', () => {
    const mem = new Map<string, string>();
    const ls = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    const a = new SettingsStore(ls);
    a.usePreset('classic');
    a.set({ fovDeg: 75 });
    const b = new SettingsStore(ls);
    expect(b.preset).toBe('classic');
    expect(b.settings.fovDeg).toBe(75);
    const c = new SettingsStore(ls, 'remastered');
    expect(c.preset).toBe('remastered');
    expect(c.settings.fovDeg).toBe(75); // personal fields survive preset changes
    expect(deserialize(mem.get(STORAGE_KEY)).preset).toBe('classic');
    let calls = 0;
    c.subscribe(() => calls++);
    c.set({ bloom: false });
    expect(calls).toBe(1);
    expect(c.preset).toBe('custom');
  });
  it('automatic HUD scale', () => {
    expect(autoUiScale(800)).toBe(1);
    expect(autoUiScale(1080)).toBe(1);
    expect(autoUiScale(1440)).toBe(1.25);
    expect(autoUiScale(2160)).toBe(2);
    expect(autoUiScale(9000)).toBe(2.5);
  });
});

describe('shadow cascades', () => {
  const base = { eye: [1000, 500, -2000] as [number, number, number], forward: [0, 0, 1] as [number, number, number], fovY: 1.1, aspect: 16 / 9, near: 10, sunDir: [0.4, 0.8, 0.3] as [number, number, number], cascades: 4, size: 2048, distance: 16000 };
  it('splits are increasing and end at the shadow distance', () => {
    const s = cascadeSplits(10, 16000, 4);
    for (let i = 1; i < s.length; i++) expect(s[i]).toBeGreaterThan(s[i - 1]);
    expect(s[3]).toBe(16000);
    expect(s[0]).toBeLessThan(16000 / 4); // log-weighted: first cascade is short
  });
  it('slice sphere encloses the slice corners', () => {
    const fov = 1.1, a = 16 / 9;
    for (const [d0, d1] of [[10, 300], [300, 2000], [2000, 16000]]) {
      const { centre, radius } = sliceSphere(d0, d1, fov, a);
      const t = Math.tan(fov / 2);
      for (const d of [d0, d1]) for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
        const x = sx * t * a * d, y = sy * t * d;
        expect(Math.hypot(x, y, d - centre)).toBeLessThanOrEqual(radius + 1e-6);
      }
    }
  });
  it('light basis is orthonormal and looks down the sun', () => {
    const { right, up, fwd } = lightBasis([0.4, 0.8, 0.3]);
    const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    expect(dot(right, up)).toBeCloseTo(0); expect(dot(right, fwd)).toBeCloseTo(0); expect(dot(up, fwd)).toBeCloseTo(0);
    expect(dot(fwd, fwd)).toBeCloseTo(1);
    expect(fwd[1]).toBeLessThan(0);
  });
  it('points in the view slice land inside their cascade', () => {
    const cs = computeCascades(base);
    expect(cs.length).toBe(4);
    let d0 = base.near;
    for (const c of cs) {
      for (const d of [d0 + 1, (d0 + c.split) / 2, c.split - 1]) {
        const p = [base.eye[0] + 0.3 * d, base.eye[1] - 0.2 * d, base.eye[2] + d, 1];
        const q = apply(c.viewProj, p);
        expect(Math.abs(q[0])).toBeLessThanOrEqual(1); expect(Math.abs(q[1])).toBeLessThanOrEqual(1);
        expect(q[2]).toBeGreaterThanOrEqual(0); expect(q[2]).toBeLessThanOrEqual(1);
      }
      d0 = c.split;
    }
  });
  it('is stable: rotation keeps the texel size, translation moves by whole texels', () => {
    const a = computeCascades(base);
    const rotated = computeCascades({ ...base, forward: [Math.sin(0.7), 0, Math.cos(0.7)] });
    a.forEach((c, i) => expect(rotated[i].texel).toBe(c.texel));
    const moved = computeCascades({ ...base, eye: [base.eye[0] + 37.3, base.eye[1], base.eye[2] + 11.9] });
    a.forEach((c, i) => {
      const dx = (moved[i].viewProj[12] - c.viewProj[12]) * 2048 / 2, dy = (moved[i].viewProj[13] - c.viewProj[13]) * 2048 / 2;
      expect(Math.abs(dx - Math.round(dx))).toBeLessThan(1e-2);
      expect(Math.abs(dy - Math.round(dy))).toBeLessThan(1e-2);
    });
  });
  it('clip planes accept inside and reject outside', () => {
    const c = computeCascades(base)[1];
    const planes = clipPlanesZ01(c.viewProj);
    const inside = (p: number[]) => planes.every((pl) => pl[0] * p[0] + pl[1] * p[1] + pl[2] * p[2] + pl[3] >= 0);
    expect(inside([base.eye[0], base.eye[1], base.eye[2] + c.split * 0.8])).toBe(true);
    expect(inside([base.eye[0] + 1e6, base.eye[1], base.eye[2]])).toBe(false);
  });
});

describe('reprojection math', () => {
  it('invert4 inverts a view-projection', () => {
    const vp = mul4(perspectiveReversedLH(1.1, 1.6, 10), viewLH({ pos: [12000, 1800, -3000], yaw: 0.4, pitch: -0.2 }));
    const inv = invert4(vp);
    const p = [12500, 1500, -1000, 1];
    const c = apply(vp, p);
    const back = apply(inv, c);
    expect(back[0] / back[3]).toBeCloseTo(p[0], 1);
    expect(back[1] / back[3]).toBeCloseTo(p[1], 1);
    expect(back[2] / back[3]).toBeCloseTo(p[2], 1);
  });
  it('camera reprojection gives the screen motion of a static point', () => {
    const P = perspectiveReversedLH(1.1, 1.6, 10);
    const a = mul4(P, viewLH({ pos: [0, 0, 0], yaw: 0, pitch: 0 }));
    const b = mul4(P, viewLH({ pos: [0, 0, 0], yaw: 0.01, pitch: 0 }));
    // reproj = prev * inv(cur): current clip -> previous clip
    const inv = invert4(b);
    const reproj = new Float64Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * inv[c * 4 + k]; reproj[c * 4 + r] = s; }
    const p = [50, 20, 1000, 1];
    const cur = apply(b, p), prev = apply(a, p);
    const ndc = [cur[0] / cur[3], cur[1] / cur[3], cur[2] / cur[3], 1];
    const q = apply(reproj, ndc);
    expect(q[0] / q[3]).toBeCloseTo(prev[0] / prev[3], 5);
    expect(q[1] / q[3]).toBeCloseTo(prev[1] / prev[3], 5);
    // and at infinity (depth 0) rotation-only motion still works in homogeneous coordinates
    const far = apply(reproj, [ndc[0], ndc[1], 0, 1]);
    expect(Number.isFinite(far[0] / far[3])).toBe(true);
  });
});
