/**
 * fx_packed.fxb decoder tests on SYNTHETIC bytes built here from the documented layout (src/formats/fxb.ts).
 * No game data is read or embedded.
 */
import { describe, expect, it } from 'vitest';
import { W } from './synth';
import {
  FX_PROP_COUNTS, FxNameIndex, animCommandCandidates, decodeSoundKey, evalFloat, fxRecordBytes, fxReferences,
  parseAnimFxCommands, parseFxPack, parseFxRecord, propFloat, splitFxName,
} from '../src/formats/fxb';

// ---------------------------------------------------------------- builders
type Prop = Uint8Array | { kind: number; bytes: Uint8Array };
const propOf = (p: Prop) => (p instanceof Uint8Array ? { kind: 1, bytes: p } : p);
const u32 = (...v: number[]) => { const w = new W(); v.forEach((x) => w.u32(x)); return w.bytes(); };
const f32 = (...v: number[]) => { const w = new W(); v.forEach((x) => w.f32(x)); return w.bytes(); };
const idList = (...v: number[]) => { const w = new W().u16(v.length); v.forEach((x) => w.u32(x)); return w.bytes(); };
const keyed = (keys: [number, number][]) => { const w = new W().u16(keys.length); keys.forEach(([t, v]) => w.f32(t).f32(v)); return w.bytes(); };

/** Key block: u16 version, u16 size, u16 0xffff, f32 startNorm, f32 lengthNorm, N pairs, blob. */
function keyBlock(type: number, props: Prop[], startNorm = 0, lengthNorm = 1): Uint8Array {
  expect(props.length).toBe(FX_PROP_COUNTS[type]);
  const blob = new W();
  const pairs = new W();
  for (const q of props) { const p = propOf(q); pairs.u16(p.kind).u16(blob.length); blob.raw(p.bytes); }
  const body = new W().f32(startNorm).f32(lengthNorm).raw(pairs.bytes()).raw(blob.bytes()).bytes();
  return new W().u16(type === 9 ? 2 : 1).u16(body.length - (type === 1 ? 8 : 0)).u16(0xffff).raw(body).bytes();
}

interface SynthKey { type: number; start: number; end: number; props: Prop[] }

/** Effect record with one start and one end event per key, plus links. */
function fxRecord(duration: number, keys: SynthKey[], links: [number, number][] = []): Uint8Array {
  const blocks = keys.map((k) => keyBlock(k.type, k.props, k.start / duration, (k.end - k.start) / duration));
  const offs: number[] = [];
  let at = 0;
  for (const b of blocks) { offs.push(at); at += b.length; }
  const keyBytes = at;
  type Ev = [number, number, number, number, number];
  const ev: Ev[] = [];
  keys.forEach((k, i) => { ev.push([1, offs[i], k.type, i + 1, k.start]); ev.push([2, keyBytes, k.type, i + 1, k.end]); });
  ev.sort((a, b) => a[4] - b[4]);
  const size = 10 + 12 * ev.length + keyBytes + 6 * links.length;
  const w = new W().u16(2).u16(size).u16(ev.length).u16(links.length).u32(0x00120000).u32(keyBytes)
    .f32(500).u32(0xffffffff).u32(0xffffffff).u32(0).f32(100).f32(200).f32(100).f32(duration).u32(0);
  for (const [kind, off, type, key, t] of ev) w.u16(kind).u16(off).u16(type).u16(key).f32(t);
  for (const b of blocks) w.raw(b);
  for (const [a, b] of links) w.u16(a).u16(b).u16(0);
  return w.bytes();
}

/** Whole fx_packed.fxb: buckets, index, data blob, name section. */
function fxPack(effects: { id: number; name: string; rec: Uint8Array }[]): Uint8Array {
  const data = new W();
  const offset = new Map<number, number>();
  for (const e of effects) { offset.set(e.id, data.length); data.raw(e.rec); }
  const byBucket: number[][] = Array.from({ length: 128 }, () => []);
  for (const e of effects) byBucket[e.id & 0x7f].push(e.id);
  const w = new W();
  let n = 0;
  for (const b of byBucket) { w.u32(n * 8).u32(b.length); n += b.length; }
  w.u32(n * 8);
  for (const b of byBucket) for (const id of b) w.u32(id).u32(offset.get(id)!);
  w.u32(data.length).raw(data.bytes());
  w.u8(1);
  for (let i = 0; i < 128; i++) w.u16(i === 0 ? 0 : effects.length).u16(i === 0 ? effects.length : 0);
  const strings = new W();
  w.u32(effects.length);
  const strOff: number[] = [];
  for (const e of effects) { strOff.push(strings.length); strings.str(e.name).u8(0); }
  effects.forEach((e, i) => w.u32(strOff[i]).u32(e.id));
  w.u32(strings.length).raw(strings.bytes());
  return w.bytes();
}

const zero = () => u32(0);
/** Sprite (13 props): p1 render style, p2 texture, p10 a keyed colour (2 keys x 16 bytes). */
function sprite(rsa: number, txa: number): Prop[] {
  const colour = new W().u16(2).f32(0).f32(1).f32(1).f32(1).f32(1).f32(1).f32(0).f32(1).f32(1).f32(1).bytes();
  return [f32(1), u32(rsa), u32(txa), zero(), zero(), zero(), zero(), f32(0, 1, 0), f32(2), f32(2),
    { kind: 3, bytes: colour }, zero(), f32(1)];
}
/** Sound (19 props). */
function sound(wavs: number[], alt: number[] = []): Prop[] {
  return [u32(1), idList(...wavs), idList(...alt), new Uint8Array([3]), f32(500), f32(2000), f32(0.9),
    { kind: 3, bytes: keyed([[0, 1], [1, 0]]) }, u32(200), new W().u16(1).bytes(), u32(250), u32(0), f32(0.5),
    f32(0.5), f32(-0.1), f32(0.1), f32(0.05), f32(-0.05), new Uint8Array([1])];
}
/** PSys (14 props), whose block size field is 8 short. */
function psys(rsa: number, txa: number): Prop[] {
  const p: Prop[] = [f32(1), u32(rsa), u32(txa), zero(), zero(), zero(), u32(250), zero(), zero(), f32(2, 2)];
  p.push({ kind: 3, bytes: keyed([[0, 1], [1, 0]]) }, new Uint8Array(10), new Uint8Array(2), f32(0, 1));
  return p;
}
const modelRigid = (prop: number, tex: number[]): Prop[] => [f32(1), zero(), ...[0, 1, 2, 3].map((i) => u32(tex[i] ?? 0)),
  u32(prop), f32(0, 0, 0), f32(1), f32(1, 1, 1)];
const spawner = (ids: number[]): Prop[] => [f32(1), new Uint8Array(12), idList(...ids), new Uint8Array([1])];
const autoMove = (): Prop[] => [f32(1), new Uint8Array(22)];
/** Anim_Sprite (12 props): p9 frames = u16 n, n x {u32 txa, f32 time}. */
function animSprite(rsa: number, frames: number[]): Prop[] {
  const fw = new W().u16(frames.length); frames.forEach((t) => fw.u32(t).f32(1));
  return [f32(1), u32(rsa), zero(), f32(0, 0, 1), f32(270), f32(135), f32(1, 1, 1, 1), zero(), f32(0.125), fw.bytes(), zero(), zero()];
}

// ---------------------------------------------------------------- tests
describe('fx_packed.fxb', () => {
  const hit = fxRecord(2.1, [{ type: 9, start: 0, end: 2.1, props: sound([0x860009a0, 0x860009a1]) }]);
  const cast = fxRecord(3, [
    { type: 2, start: 0, end: 2, props: sprite(0x2200001d, 0x4000048b) },
    { type: 8, start: 0, end: 2, props: autoMove() },
    { type: 1, start: 1, end: 2, props: psys(0x2200001e, 0xb00002b9) },
    { type: 4, start: 0, end: 3, props: modelRigid(0x280011ff, [0x280012b1, 0x280012b2]) },
    { type: 6, start: 0.5, end: 3, props: spawner([0x86000017]) },
    { type: 11, start: 0, end: 1, props: animSprite(0x02000070, [0x4c000933, 0x4a000298]) },
  ], [[2, 1]]);
  const effects = [
    { id: 0x86000017, name: 'fx_handcombat.fxl | fx_handcombat_Hit_HB', rec: hit },
    { id: 0x280005b9, name: 'fx_character.fxl | fx_character_level_up', rec: cast },
    { id: 0x28000080, name: 'fx_handcombat.fxl | sounds_Dodge_Swoosh', rec: hit },
  ];
  const file = fxPack(effects);

  it('reads the bucketed index and the name table', () => {
    const pack = parseFxPack(file);
    expect(pack.records.size).toBe(3);
    expect(pack.names.get(0x280005b9)).toBe('fx_character.fxl | fx_character_level_up');
    expect(splitFxName(pack.names.get(0x86000017)!)).toEqual({ library: 'fx_handcombat.fxl', name: 'fx_handcombat_Hit_HB' });
    expect(fxRecordBytes(pack, file, 0x280005b9)).toEqual(cast);
    expect(fxRecordBytes(pack, file, 0x12345678)).toBeUndefined();
  });

  it('rejects an id filed under the wrong bucket', () => {
    const bad = file.slice();
    const v = new DataView(bad.buffer);
    // first index entry is in bucket 0x00 (0x28000080); make its id hash to bucket 1
    const firstIdAt = 0x404;
    expect(v.getUint32(firstIdAt, true) & 0x7f).toBe(0);
    v.setUint32(firstIdAt, 0x28000081, true);
    expect(() => parseFxPack(bad)).toThrow(/bucket/);
  });

  it('decodes header, events, keys and links', () => {
    const fx = parseFxRecord(cast, 0x280005b9);
    expect(fx.duration).toBeCloseTo(3);
    expect(fx.flags).toBe(0x00120000);
    expect(fx.unknown.extents).toEqual([100, 200, 100]);
    expect(fx.events).toHaveLength(12);
    expect(fx.keys.map((k) => k.typeName)).toEqual(['Sprite', 'Auto_Move', 'PSys', 'Model_Rigid', 'FX_Spawner', 'Anim_Sprite']);
    const ps = fx.keys[2];
    expect(ps.start).toBe(1); expect(ps.end).toBe(2);
    expect(ps.startNorm).toBeCloseTo(1 / 3); expect(ps.lengthNorm).toBeCloseTo(1 / 3);
    expect(ps.props).toHaveLength(14);
    expect(fx.keys[0].props[10].kind).toBe(3);
    expect(fx.links).toEqual([{ a: 2, b: 1, c: 0 }]);
  });

  it('rejects inconsistent record sizes', () => {
    const bad = cast.slice();
    new DataView(bad.buffer).setUint16(2, 1, true);
    expect(() => parseFxRecord(bad)).toThrow(/sizes/);
  });

  it('lists references by slot', () => {
    const refs = fxReferences(parseFxRecord(cast)).map((r) => `${r.kind}:${r.id.toString(16)}@${r.key}.${r.prop}`);
    expect(refs).toEqual([
      'renderStyle:2200001d@1.1', 'texture:4000048b@1.2',
      'renderStyle:2200001e@3.1', 'texture:b00002b9@3.2',
      'texture:280012b1@4.2', 'texture:280012b2@4.3', 'mesh:280011ff@4.6',
      'effect:86000017@5.2',
      'renderStyle:2000070@6.1', 'texture:4c000933@6.9', 'texture:4a000298@6.9',
    ]);
  });

  it('decodes Sound keys', () => {
    const fx = parseFxRecord(hit);
    const s = decodeSoundKey(fx.keys[0])!;
    expect(fx.keys[0].version).toBe(2);
    expect(s.sounds).toEqual([0x860009a0, 0x860009a1]);
    expect(s.altSounds).toEqual([]);
    expect(s.mode).toBe(1);
    expect(s.innerRadius!.keys[0].v).toBe(500);
    expect(s.outerRadius!.keys[0].v).toBe(2000);
    expect(s.loop).toBe(true);
    expect(s.p10Ms).toBe(250);
    expect(s.pitchRandom).toEqual([expect.closeTo(-0.1), expect.closeTo(0.1)]);
    expect(s.volumeRandom).toEqual([expect.closeTo(-0.05), expect.closeTo(0.05)]);
    expect(s.volume!.kind).toBe(3);
    expect(evalFloat(s.volume!, 0.25)).toBeCloseTo(0.75);
    expect(fxReferences(fx).map((r) => r.kind)).toEqual(['sound', 'sound']);
  });

  it('evaluates constant, step and linear float tracks', () => {
    expect(evalFloat(propFloat({ kind: 1, bytes: f32(2.5) })!, 0.7)).toBe(2.5);
    const step = propFloat({ kind: 2, bytes: keyed([[0, 1], [0.5, 3], [1, 5]]) })!;
    expect(evalFloat(step, 0.4)).toBe(1);
    expect(evalFloat(step, 0.6)).toBe(3);
    expect(evalFloat(step, 1)).toBe(5);
    const lin = propFloat({ kind: 3, bytes: keyed([[0, 0], [0.5, 10], [1, 0]]) })!;
    expect(evalFloat(lin, 0.25)).toBeCloseTo(5);
    expect(evalFloat(lin, 0.75)).toBeCloseTo(5);
    expect(propFloat({ kind: 4, bytes: new Uint8Array(10) })).toBeUndefined();
  });

  it('maps animation event commands to effect names', () => {
    const cmds = parseAnimFxCommands('sound left_footstep;mc Fist_Swing300ms; FX hyperjump_trails_left_foot attached');
    expect(cmds).toEqual([
      { verb: 'sound', name: 'left_footstep', args: [] },
      { verb: 'mc', name: 'Fist_Swing300ms', args: [] },
      { verb: 'fx', name: 'hyperjump_trails_left_foot', args: ['attached'] },
    ]);
    expect(animCommandCandidates(cmds[0], 'Wood')).toContain('fx_footsteps_footsteps_wood_left');
    expect(animCommandCandidates({ verb: 'mc', name: 'Hit_HB', args: [] })).toEqual(['sounds_hit_hb', 'fx_handcombat_hit_hb']);
    expect(animCommandCandidates({ verb: 'wc', name: 'Shot_MF', args: [] })).toEqual(['fx_weapon_bullet_impacts_shot_mf']);
    const idx = new FxNameIndex(parseFxPack(file).names);
    expect(idx.find('sounds_dodge_swoosh')).toEqual([0x28000080]);
    expect(idx.find('hit_hb')).toEqual([0x86000017]);
    expect(idx.find('nothing')).toEqual([]);
  });
});
