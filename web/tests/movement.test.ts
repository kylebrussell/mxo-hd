/** Jump / Hyper Jump records, flight maths, run lock and movement scale (src/input/movement.ts), synthetic only. */
import { describe, expect, it } from 'vitest';
import {
  ACCEPT_TIMEOUT_MS, HYPER_PEAK, JUMP_PEAK, JUMP_REACH, MovementController, arcPosition, encodeJumpCancel, encodeJumpStart,
  jumpArcSeconds, jumpSeconds, navLanding, parseClockEcho, parseJumpStart, readJumpAttrs, type JumpNav, type V3,
} from '../src/input/movement';
import { pickClip, JUMP_CLIPS } from '../src/input/world-moves';

const flat: JumpNav = { landing: (_f, to) => ({ pos: [to[0], to[1], to[2]], nav: { sector: 7, region: 3, polygon: 42 } }) };
const echo = (tick: number) => { const b = new Uint8Array(6); b[0] = 0x80; b[1] = 0xc3; new DataView(b.buffer).setUint32(2, tick, true); return b; };

describe('jump records', () => {
  it('encodes the 41-byte start as the server reads it (JumpRecords.TryStart)', () => {
    const b = encodeJumpStart({ dest: [186670.5, -905, 50008.5], nav: { sector: 773, region: 4, polygon: 71 }, peak: 187, hyper: false, tick: 273308010 });
    expect(b.length).toBe(41);
    expect([b[0], b[1]]).toEqual([0x80, 0xc2]);
    const v = new DataView(b.buffer);
    expect(v.getFloat64(2, true)).toBe(186670.5);
    expect(v.getUint16(26, true)).toBe(773);
    expect(v.getFloat32(32, true)).toBe(187);
    expect(b[36]).toBe(0);
    expect(v.getUint32(37, true)).toBe(273308010);
    expect(parseJumpStart(b)).toEqual({ dest: [186670.5, -905, 50008.5], nav: { sector: 773, region: 4, polygon: 71 }, peak: 187, hyper: false, tick: 273308010 });
    expect(parseJumpStart(b.subarray(0, 40))).toBeNull();
  });
  it('encodes the 32-byte cancel and reads the 80 c3 echo', () => {
    const c = encodeJumpCancel([1, 2, 3], { sector: 847, region: 20, polygon: 5 });
    expect(c.length).toBe(32);
    expect([c[0], c[1]]).toEqual([0x80, 0xc4]);
    expect(Array.from(c.subarray(26))).toEqual([0x4f, 0x03, 0x14, 0x00, 0x05, 0x00]); // the capture's 847/20/5 tail
    expect(parseClockEcho(echo(0xfffffff0))).toBe(0xfffffff0);
    expect(parseClockEcho(new Uint8Array([0x80, 0xc2, 0, 0, 0, 0]))).toBeNull();
  });
  it('reads the own-view jump delta and MovementScale', () => {
    const f32 = (x: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, x, true); return b; };
    const u = (x: number, n: number) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (x >>> (8 * i)) & 0xff; return b; };
    const d = new Uint8Array(24); const dv = new DataView(d.buffer); dv.setFloat64(0, 1, true); dv.setFloat64(8, 2, true); dv.setFloat64(16, 3, true);
    expect(readJumpAttrs({ JumpPeakHeight: f32(10300), JumpFlags: u(4, 2), JumpEndTime: u(117742, 4), JumpDestination: d, InnerStrengthAvailable: u(284, 2), MovementScale: f32(0.45) }))
      .toEqual({ peak: 10300, flags: 4, endMs: 117742, dest: [1, 2, 3], innerStrength: 284, movementScale: Math.fround(0.45) });
  });
});

describe('flight maths (the server rules)', () => {
  it('times jumps as JumpTravelEndTime', () => {
    expect(jumpArcSeconds(187)).toBeCloseTo(2 * Math.sqrt(374 / 981), 9); // ~1.235 s
    expect(jumpArcSeconds(0)).toBe(0.5);
    expect(jumpSeconds(187, 460, false)).toBeCloseTo(jumpArcSeconds(187), 9);
    expect(jumpSeconds(HYPER_PEAK, 8000, true)).toBe(10);
    expect(jumpSeconds(HYPER_PEAK, 3850, true)).toBeCloseTo(4.8125, 9); // the PR689 38.5 m target
    expect(jumpSeconds(HYPER_PEAK, 1, true)).toBeCloseTo(jumpArcSeconds(HYPER_PEAK), 9); // vertical: ~9.16 s
    expect(jumpSeconds(245.828125, 7958, true)).toBeCloseTo(7958 / 800, 9);
  });
  it('flies the server route: a line plus 4 h p (1 - p)', () => {
    const a: V3 = [0, 95, 0], b: V3 = [800, 195, 0];
    expect(arcPosition(a, b, 187, 0)).toEqual(a);
    expect(arcPosition(a, b, 187, 1)).toEqual(b);
    expect(arcPosition(a, b, 187, 0.5)).toEqual([400, 145 + 187, 0]);
  });
});

describe('MovementController', () => {
  const make = (o: Partial<{ canHyperJump: () => true | string }> = {}) => {
    let t = 1000;
    const sent: Uint8Array[] = [];
    const m = new MovementController({ send: (r) => sent.push(r), now: () => t, ...o });
    return { m, sent, advance: (ms: number) => { t += ms; }, at: () => t };
  };
  it('runs, walks and run-locks with the server movement scale', () => {
    const { m } = make();
    expect(m.speed(false, 450, 1600)).toBe(450);
    expect(m.speed(true, 450, 1600)).toBe(1600);
    m.toggleRunLock();
    expect(m.speed(false, 450, 1600)).toBe(1600);
    expect(m.speed(true, 450, 1600)).toBe(450);
    m.onOwnAttrs({ MovementScale: new Uint8Array(new Float32Array([0.45]).buffer) });
    expect(m.speed(false, 450, 1600)).toBeCloseTo(1600 * 1.45, 3);
    m.onOwnAttrs({ MovementScale: new Uint8Array(4) });
    expect(m.movementScale).toBe(0);
  });
  it('a running jump goes 460 ahead at once, flies the arc and lands', () => {
    const { m, sent, advance } = make();
    const r = m.jump('jump', [0, 95, 0], [0, 1], 1, flat);
    expect(typeof r).toBe('object');
    expect(sent).toHaveLength(1);
    const s = parseJumpStart(sent[0])!;
    expect(s).toMatchObject({ dest: [0, 95, JUMP_REACH], peak: JUMP_PEAK, hyper: false, nav: { sector: 7, region: 3, polygon: 42 } });
    expect(m.flying).toBe(true);
    expect(m.jump('jump', [0, 95, 0], [0, 1], 1, flat)).toBe('already in the air');
    advance(jumpArcSeconds(JUMP_PEAK) * 500);
    const mid = m.step();
    expect(mid.pos![1]).toBeCloseTo(95 + JUMP_PEAK, 3);
    expect(m.onRpc(echo(s.tick))).toBe(true);
    expect(m.jumps[0].echoed).toBe(true);
    advance(jumpArcSeconds(JUMP_PEAK) * 600);
    const end = m.step();
    expect(end).toEqual({ pos: [0, 95, JUMP_REACH], landed: true });
    expect(m.flying).toBe(false);
    expect(m.jumps[0].landed).toEqual([0, 95, JUMP_REACH]);
  });
  it('a standing jump lands where it started', () => {
    const { m, sent } = make();
    m.jump('jump', [5, 95, 5], [0, 0], 0, flat);
    expect(parseJumpStart(sent[0])!.dest).toEqual([5, 95, 5]);
  });
  it('a Hyper Jump waits for the server echo, then flies 8000 in 10 s', () => {
    const { m, sent, advance } = make();
    m.jump('hyper', [0, 95, 0], [1, 0], 0, flat);
    const s = parseJumpStart(sent[0])!;
    expect(s).toMatchObject({ dest: [8000, 95, 0], peak: HYPER_PEAK, hyper: true });
    expect(m.flying).toBe(false);
    expect(m.busy).toBe(true);
    advance(30);
    m.onRpc(echo(s.tick ^ 1)); // someone else's echo
    expect(m.flying).toBe(false);
    m.onRpc(echo(s.tick));
    expect(m.flying).toBe(true);
    expect(m.flight!.seconds).toBe(10);
    advance(5000);
    expect(m.step().pos![1]).toBeCloseTo(95 + HYPER_PEAK, 3);
    advance(5001);
    expect(m.step().landed).toBe(true);
  });
  it('an unanswered Hyper Jump counts as refused; client-side refusals send nothing', () => {
    const { m, sent, advance } = make();
    m.jump('hyper', [0, 95, 0], [1, 0], 0, flat);
    advance(ACCEPT_TIMEOUT_MS + 1);
    expect(m.step().refused).toBeTruthy();
    expect(m.busy).toBe(false);
    expect(m.jumps[0].refused).toMatch(/refused/);
    const c = make({ canHyperJump: () => 'You cannot Hyper-Jump in combat.' });
    expect(c.m.jump('hyper', [0, 95, 0], [1, 0], 0, flat)).toBe('You cannot Hyper-Jump in combat.');
    expect(c.sent).toHaveLength(0);
    expect(make().m.jump('jump', [0, 95, 0], [0, 1], 1, { landing: () => null })).toBe('no floor to land on');
  });
  it('a server correction aborts the flight', () => {
    const { m } = make();
    m.jump('jump', [0, 95, 0], [0, 1], 1, flat);
    m.abort('the server set our position');
    expect(m.flying).toBe(false);
    expect(m.jumps[0].refused).toBe('the server set our position');
  });
});

describe('nav landing', () => {
  // A fake nav: walkable for x < 1000 (a wall there), floor 0.
  const nav = {
    current: null as unknown, vy: 0,
    move(from: V3, to: V3) { const x = Math.min(to[0], 999); return { pos: [x, 95, to[2]] as V3, hit: { sector: { info: { index: 9 } }, polygon: x > 500 ? 2 : 1 } }; },
    locate() { return { sector: { info: { index: 9 } }, polygon: 1 }; },
  };
  it('walks the line in legs and stops at walls', () => {
    const l = navLanding(nav, () => 4);
    expect(l.landing([0, 95, 0], [8000, 95, 0], HYPER_PEAK)).toEqual({ pos: [999, 95, 0], nav: { sector: 9, region: 4, polygon: 2 } });
    expect(l.landing([0, 95, 0], [460, 95, 0], JUMP_PEAK)!.pos).toEqual([460, 95, 0]);
    nav.current = 'kept';
    l.landing([0, 95, 0], [10, 95, 0], JUMP_PEAK);
    expect(nav.current).toBe('kept');
  });
});

describe('jump clips', () => {
  it('picks the first clip by pattern order', () => {
    expect(pickClip(['Stand_Idle1', 'Stand_JumpF', 'Stand_HyperJump'], JUMP_CLIPS.hyper)).toBe('Stand_HyperJump');
    expect(pickClip(['Stand_Idle1', 'Stand_JumpF'], JUMP_CLIPS.jump)).toBe('Stand_JumpF');
    expect(pickClip(['Stand_Idle1'], JUMP_CLIPS.jump)).toBeNull();
  });
});
