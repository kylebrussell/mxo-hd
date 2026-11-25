/**
 * FX renderer CPU side (src/render/fx.ts) on SYNTHETIC effect records built here from the documented layouts.
 * No game data is read or embedded; no GPU is needed.
 */
import { describe, expect, it } from 'vitest';
import { W } from './synth';
import { FX_PROP_COUNTS, FxEffect, parseFxRecord } from '../src/formats/fxb';
import {
  FxSimulation, autoMoveOffset, blendFromRenderStyle, buildPlan, decodeEmitter, entryList, evalVec, keyTime, propVec,
  rotateYaw, spriteQuads,
} from '../src/render/fx';

// ---------------------------------------------------------------- builders (same layout as tests/fxb.test.ts)
type Prop = Uint8Array | { kind: number; bytes: Uint8Array };
const propOf = (p: Prop) => (p instanceof Uint8Array ? { kind: 1, bytes: p } : p);
const u32 = (...v: number[]) => { const w = new W(); v.forEach((x) => w.u32(x)); return w.bytes(); };
const f32 = (...v: number[]) => { const w = new W(); v.forEach((x) => w.f32(x)); return w.bytes(); };
const zero = () => u32(0);
/** Keyed track `u16 n, n x {f32 t, f32[k]}`. */
const keyed = (keys: [number, ...number[]][]) => { const w = new W().u16(keys.length); keys.forEach((k) => k.forEach((x) => w.f32(x))); return { kind: 3, bytes: w.bytes() }; };
/** Nested `{kind, offset} x m, blob` from constant props. */
function nested(props: Uint8Array[]): W {
  const w = new W();
  let off = 0;
  for (const p of props) { w.u16(1).u16(off); off += p.length; }
  for (const p of props) w.raw(p);
  return w;
}
/** Entry list: u16 n, n x u16 offset, entries {u16 type, nested}. */
function entries(list: { type: number; props: Uint8Array[] }[]): Uint8Array {
  const bodies = list.map((e) => new W().u16(e.type).raw(nested(e.props).bytes()).bytes());
  const w = new W().u16(list.length);
  let at = 2 + 2 * list.length;
  for (const b of bodies) { w.u16(at); at += b.length; }
  for (const b of bodies) w.raw(b);
  return w.bytes();
}

function keyBlock(type: number, props: Prop[], startNorm: number, lengthNorm: number): Uint8Array {
  expect(props.length).toBe(FX_PROP_COUNTS[type]);
  const blob = new W(), pairs = new W();
  for (const q of props) { const p = propOf(q); pairs.u16(p.kind).u16(blob.length); blob.raw(p.bytes); }
  const body = new W().f32(startNorm).f32(lengthNorm).raw(pairs.bytes()).raw(blob.bytes()).bytes();
  return new W().u16(type === 9 ? 2 : 1).u16(body.length - (type === 1 ? 8 : 0)).u16(0xffff).raw(body).bytes();
}
interface SynthKey { type: number; start: number; end: number; props: Prop[] }
function fxRecord(duration: number, keys: SynthKey[], links: [number, number][] = []): Uint8Array {
  const blocks = keys.map((k) => keyBlock(k.type, k.props, k.start / duration, (k.end - k.start) / duration));
  const offs: number[] = [];
  let at = 0;
  for (const b of blocks) { offs.push(at); at += b.length; }
  const ev: [number, number, number, number, number][] = [];
  keys.forEach((k, i) => { ev.push([1, offs[i], k.type, i + 1, k.start]); ev.push([2, at, k.type, i + 1, k.end]); });
  ev.sort((a, b) => a[4] - b[4]);
  const w = new W().u16(2).u16(10 + 12 * ev.length + at + 6 * links.length).u16(ev.length).u16(links.length).u32(0x00120000).u32(at)
    .f32(500).u32(0xffffffff).u32(0xffffffff).u32(0).f32(100).f32(200).f32(100).f32(duration).u32(0);
  for (const [kind, off, type, key, t] of ev) w.u16(kind).u16(off).u16(type).u16(key).f32(t);
  for (const b of blocks) w.raw(b);
  for (const [a, b] of links) w.u16(a).u16(b).u16(0);
  return w.bytes();
}

const ADD = 0x2200001d, ALPHA = 0x2200001e;
/** Sprite: p8/p9 size, p10 ARGB colour, p11 roll. */
function sprite(tex: number, o: { size?: Prop; color?: Prop; rot?: Prop; rsa?: number } = {}): Prop[] {
  return [f32(1), u32(o.rsa ?? ADD), u32(tex), zero(), zero(), zero(), zero(), f32(0, 0, 1), o.size ?? f32(80), o.size ?? f32(80),
    o.color ?? f32(1, 1, 0.5, 0.25), o.rot ?? f32(0), f32(1)];
}
/** Auto_Move: p1 = one motion-2 entry with a vec3 offset (constant or keyed). */
function autoMove(offset: Prop): Prop[] {
  const p = propOf(offset);
  const entry = new W().u16(2).u16(p.kind).u16(0).raw(p.bytes).bytes();
  return [f32(1), new W().u16(1).u16(4).raw(entry).bytes()];
}
/** PSys with an emitter sub-table and optional modifiers. */
function psys(tex: number, emitter: Uint8Array, o: { max?: number; size?: Uint8Array; color?: Uint8Array; mods?: Uint8Array } = {}): Prop[] {
  return [f32(1), u32(ADD), u32(tex), zero(), zero(), zero(), u32(o.max ?? 250), zero(), zero(), o.size ?? f32(10, 2),
    o.color ?? f32(1, 1, 0, 0, 0, 0, 0, 1), emitter, o.mods ?? new Uint8Array(2), new Uint8Array(2)];
}
const pointEmitter = (interval: number, life: number, speed: number) => new W().u16(7).raw(nested([f32(interval), f32(life, life), f32(speed, speed)]).bytes()).bytes();
const spawner = (ids: number[]): Prop[] => { const l = new W().u16(ids.length); ids.forEach((i) => l.u32(i)); return [f32(1), new Uint8Array(12), l.bytes(), new Uint8Array([1])]; };
const sound = (): Prop[] => Array.from({ length: 19 }, () => zero());

const lib = (effects: FxEffect[]) => { const m = new Map(effects.map((e) => [e.id, e])); return { effect: (id: number) => m.get(id >>> 0) }; };
/** Deterministic random. */
function seeded(seed = 1) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const close = (a: number[], b: number[], d = 1e-4) => a.forEach((x, i) => expect(x).toBeCloseTo(b[i], -Math.log10(d)));

// ---------------------------------------------------------------- tests
describe('fx tracks and tables', () => {
  it('evaluates constant, linear and step vector tracks', () => {
    const lin = propVec(keyed([[0, 0, 10, 0], [0.5, 10, 10, 0], [1, 10, 30, 0]]))!;
    expect(lin.width).toBe(3);
    close(evalVec(lin, 0.25), [5, 10, 0]);
    close(evalVec(lin, 0.75), [10, 20, 0]);
    close(evalVec(lin, 2), [10, 30, 0]);
    const step = propVec({ kind: 2, bytes: keyed([[0, 1], [0.5, 2]]).bytes })!;
    expect(evalVec(step, 0.49)[0]).toBe(1);
    expect(evalVec(step, 0.5)[0]).toBe(2);
    expect(evalVec(propVec({ kind: 1, bytes: f32(3, 4) })!, 0.7)).toEqual([3, 4]);
    expect(propVec({ kind: 4, bytes: new Uint8Array(16) })).toBeUndefined();
  });

  it('reads Auto_Move offsets and entry lists', () => {
    const fx = parseFxRecord(fxRecord(1, [{ type: 8, start: 0, end: 1, props: autoMove(f32(0, 72, 12)) }]));
    expect(evalVec(autoMoveOffset(fx.keys[0])!, 0)).toEqual([0, 72, 12]);
    const list = entryList({ kind: 1, bytes: entries([{ type: 0, props: [f32(0, 0, 1), f32(8)] }, { type: 2, props: [f32(1, 2, 3)] }]) }, { 0: 2, 2: 1 });
    expect(list.map((e) => e.type)).toEqual([0, 2]);
    expect(list[0].props.map((p) => p.bytes.length)).toEqual([12, 4]);
    // inferred pair count (no table) gives the same split
    expect(entryList({ kind: 1, bytes: entries([{ type: 5, props: [f32(0, 0, 1), f32(8)] }]) })[0].props.map((p) => p.bytes.length)).toEqual([12, 4]);
  });

  it('decodes emitter shapes', () => {
    const cone = decodeEmitter({ kind: 1, bytes: new W().u16(1).raw(nested([f32(0.05), f32(0.8, 0.8), f32(0, 1, 0), f32(0.6), f32(15, 20)]).bytes()).bytes() })!;
    expect(cone.type).toBe(1);
    expect(cone.interval!.keys[0].v).toEqual([expect.closeTo(0.05, 6)]);
    expect(cone.speed!.keys[0].v).toEqual([15, 20]);
    const burst = decodeEmitter({ kind: 1, bytes: new W().u16(6).raw(nested([f32(0), u32(100), f32(2, 2), f32(0, 1, 0), f32(2.35), f32(283, 373)]).bytes()).bytes() })!;
    expect(burst.count).toBe(100);
    expect(decodeEmitter({ kind: 1, bytes: new W().u16(9).u16(1).u16(0).bytes() })).toBeUndefined();
  });

  it('reads the blend mode of a render style', () => {
    const rsa = (mode: number) => { const b = new Uint8Array(653); new DataView(b.buffer).setUint32(653 - 49, mode, true); return b; };
    expect(blendFromRenderStyle(rsa(9))).toBe('add');
    expect(blendFromRenderStyle(rsa(3))).toBe('alpha');
    expect(blendFromRenderStyle(rsa(0))).toBe('alpha');
    expect(blendFromRenderStyle(rsa(0x77e5c400))).toBeUndefined();
  });

  it('rotates owner-frame offsets by yaw (0 faces +Z, positive towards +X)', () => {
    close(rotateYaw([0, 0, 10], Math.PI / 2), [10, 0, 0]);
    close(rotateYaw([10, 5, 0], Math.PI / 2), [0, 5, -10]);
  });
});

describe('sprites', () => {
  // 2 s effect: sprite 1 (0.5..1.5 s) grows 0 -> 100 and fades (ARGB 1 -> 0), moved by Auto_Move 2 (0,72,12) -> (0,100,12);
  // sprite 3 (alpha style) has no texture (skipped); sound key 4 is ignored.
  const fx = parseFxRecord(fxRecord(2, [
    { type: 2, start: 0.5, end: 1.5, props: sprite(0x40000477, { size: keyed([[0, 0], [1, 100]]), color: keyed([[0, 1, 1, 0.5, 0], [1, 0, 1, 0.5, 0]]), rot: keyed([[0, 0], [1, Math.PI]]) }) },
    { type: 8, start: 0, end: 2, props: autoMove(keyed([[0, 0, 72, 12], [1, 0, 100, 12]])) },
    { type: 2, start: 0, end: 2, props: sprite(0, { rsa: ALPHA }) },
    { type: 9, start: 0, end: 2, props: sound() },
  ], [[1, 2]]), 0x28000001);
  const plan = buildPlan(fx);

  it('plans visual keys, links movers and counts skipped keys', () => {
    expect(plan.sprites).toHaveLength(1);
    expect(plan.skipped).toBe(1);
    expect(plan.textures).toEqual([0x40000477]);
    expect(plan.renderStyles).toEqual([ADD]);
    expect(plan.sprites[0].moverKey?.index).toBe(2);
    expect(keyTime(fx.keys[0], 1)).toBeCloseTo(0.5);
    expect(keyTime(fx.keys[0], 0.4)).toBeUndefined();
  });

  it('evaluates position, size, colour and roll over the key time', () => {
    expect(spriteQuads(plan, 0.25, [0, 95, 0])).toEqual([]);
    const [q] = spriteQuads(plan, 1, [100, 95, 50], Math.PI / 2);
    // Auto_Move at its own normalised time 0.5: (0, 86, 12), rotated by yaw 90 degrees -> (+12 x)
    close(q.pos, [112, 181, 50]);
    close(q.size, [50, 50]);
    close(q.color, [1, 0.5, 0, 0.5]); // ARGB (0.5, 1, 0.5, 0) -> RGBA
    expect(q.rotation).toBeCloseTo(Math.PI / 2);
    expect(q.texture).toBe(0x40000477);
    expect(q.blend).toBe('add');
    expect(spriteQuads(plan, 1.5, [0, 0, 0])).toEqual([]); // alpha 0 at the end: not drawn
  });
});

describe('simulation', () => {
  const child = parseFxRecord(fxRecord(1, [{ type: 2, start: 0, end: 1, props: sprite(0x40000002) }]), 0x28000002);
  const parent = parseFxRecord(fxRecord(2, [
    { type: 1, start: 0, end: 1, props: psys(0x40000001, pointEmitter(0.1, 0.5, 100)) },
    { type: 6, start: 0.5, end: 1, props: spawner([0x28000002]) },
  ]), 0x28000003);
  const audioOnly = parseFxRecord(fxRecord(1, [{ type: 9, start: 0, end: 1, props: sound() }]), 0x28000004);
  const burst = parseFxRecord(fxRecord(1, [{ type: 1, start: 0, end: 1, props: psys(0x40000001, pointEmitter(0, 2, 0), { max: 300 }) }]), 0x28000005);
  const fall = parseFxRecord(fxRecord(1, [{ type: 1, start: 0, end: 0.1, props: psys(0x40000001, pointEmitter(1, 1, 0), { mods: entries([{ type: 1, props: [f32(0, -100, 0)] }]) }) }]), 0x28000006);
  const effects = lib([child, parent, audioOnly, burst, fall]);

  it('returns undefined for effects with nothing visual', () => {
    const sim = new FxSimulation(effects, { random: seeded() });
    expect(sim.play(0x28000004, { position: [0, 0, 0] })).toBeUndefined();
    expect(sim.play(0x12345678, { position: [0, 0, 0] })).toBeUndefined();
  });

  it('emits particles at the interval, ages them out, and spawns child effects at the anchor', () => {
    const sim = new FxSimulation(effects, { random: seeded(7) });
    let anchor: [number, number, number] = [0, 95, 0];
    const h = sim.play(0x28000003, { anchor: () => anchor })!;
    expect(h).toBeGreaterThan(0);
    expect(sim.particleCount).toBe(1); // first step into the key emits one
    for (let i = 0; i < 30; i++) sim.update(1 / 60); // 0.5 s: 5 more intervals
    expect(sim.particleCount).toBeGreaterThanOrEqual(5);
    expect(sim.particleCount).toBeLessThanOrEqual(6);
    // spawner fired at 0.5 s: the child sprite follows the parent's anchor
    anchor = [500, 95, 0];
    sim.update(1 / 60);
    expect(sim.active).toBe(2);
    const sprites = sim.collect().filter((q) => q.texture === 0x40000002);
    expect(sprites).toHaveLength(1);
    close(sprites[0].pos, [500, 95, 0]);
    // particles move at 100 cm/s from where they were born (they don't follow the anchor)
    const ps = sim.collect().filter((q) => q.texture === 0x40000001);
    const fromBirth = (q: { pos: number[] }, x: number) => Math.hypot(q.pos[0] - x, q.pos[1] - 95, q.pos[2]);
    expect(ps.filter((q) => fromBirth(q, 0) <= 100 * 0.5 + 1e-3).length).toBeGreaterThanOrEqual(4);
    for (const q of ps) expect(Math.min(fromBirth(q, 0), fromBirth(q, 500))).toBeLessThanOrEqual(100 * 0.5 + 1e-3);
    // colour goes from birth (ARGB 1,1,0,0 -> red) to death (0,0,0,1 -> transparent blue), size 10 -> 2
    expect(ps.every((q) => q.color[0] > q.color[2] || q.color[3] < 0.5)).toBe(true);
    for (let i = 0; i < 120; i++) sim.update(1 / 60);
    expect(sim.particleCount).toBe(0);
    expect(sim.active).toBe(0);
  });

  it('stop() ends the instance and its children', () => {
    const sim = new FxSimulation(effects, { random: seeded(3) });
    const h = sim.play(0x28000003, { position: [0, 0, 0] })!;
    for (let i = 0; i < 40; i++) sim.update(1 / 60);
    expect(sim.active).toBe(2);
    sim.stop(h);
    expect(sim.collect().filter((q) => q.texture === 0x40000002)).toHaveLength(0);
    for (let i = 0; i < 60; i++) sim.update(1 / 60);
    expect(sim.active).toBe(0);
  });

  it('bursts at interval 0 and respects the per-emitter and global particle caps', () => {
    const sim = new FxSimulation(effects, { random: seeded(), maxParticles: 500 });
    sim.play(0x28000005, { position: [0, 0, 0] });
    expect(sim.particleCount).toBe(300);
    sim.play(0x28000005, { position: [0, 0, 0] });
    expect(sim.particleCount).toBe(500);
    sim.update(0.1);
    expect(sim.particleCount).toBe(500); // no re-burst
  });

  it('applies acceleration modifiers in the owner frame', () => {
    const sim = new FxSimulation(effects, { random: seeded() });
    sim.play(0x28000006, { position: [0, 0, 0] });
    for (let i = 0; i < 30; i++) sim.update(1 / 60);
    const [q] = sim.collect();
    // v = a t, x = sum of v dt: about -0.5 * 100 * 0.5^2 = -12.5
    expect(q.pos[1]).toBeLessThan(-11);
    expect(q.pos[1]).toBeGreaterThan(-14);
  });
});
