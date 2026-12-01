/**
 * Client effects (`fx_packed.fxb`, see docs/STAGE6.md section 4) drawn in the world pass: Sprite and Anim_Sprite
 * billboards, PSys particles and FX_Spawner children, positioned by their linked Auto_Move keys.
 *
 * Split in two so the CPU side is testable without a GPU:
 * - `FxSimulation`: instances, key timing, tracks, particles, spawner recursion -> a list of `FxQuad`s per frame.
 * - `FxRenderer` (Drawable): owns an FxSimulation, loads .txa/.rsa resources on demand and draws the quads as
 *   camera-facing, depth-tested (no depth write) instanced billboards, one draw per texture/blend run.
 *
 * Property meanings come from tools/probe-fx-props.ts (whole-install census). Confidence: V verified, I inferred,
 * U unknown. Evidence counts are in docs/STAGE6.md / the probe output; the short version:
 *
 * Sprite (type 2, 14,508 keys)
 *   p1 .rsa render style (V) · p2 .txa (V) · p3-p5 always 0 · p6 u32 0/1 (U: 3,658 ones) · p7 vec3 unit normal (I,
 *   unused: drawn camera-facing) · p8 / p9 width / height in cm (I: 80, 10, 50, 20 most common; 1..3000) ·
 *   p10 colour, ARGB floats 0..1 (I: component 0 is ~1 in 6,951/7,252 constants and is the one that fades to 0 in
 *   keyed tracks) · p11 roll in radians (I: pi, 3pi/2, 2pi... keyed up to 94 = 15 turns) · p12 ~1 (U) · p0 always 1.
 * PSys (type 1, 3,455 keys)
 *   p1 .rsa, p2 .txa (V) · p6 u32 max particles (I: 250 in 2,717) · p9 vec2 particle size start/end (I) ·
 *   p10 2 x ARGB colour at particle birth / death (I: 32-byte values) · p11 emitter sub-table (u16 shape type 0..7,
 *   then {kind, offset} pairs and a blob, see decodeEmitter) · p12 modifier list (type 1 = acceleration vec3, I) ·
 *   p13 U.
 * Auto_Move (type 8, 14,156 keys; links a <- b: key a is moved by Auto_Move key b, 13,939 Sprite <- Auto_Move)
 *   p1 entry list: u16 n, n x u16 entry offset; entry = u16 motion type, {kind, offset} pairs, blob.
 *   Motion 2 = position offset vec3 (constant or keyed) in the owner's frame: x right, y up, z forward (I, strong:
 *   fx_handcombat_Hit_{H,M,L}{F,B,L,R}_power and the bullet-impact grid put it at y 72 / 33 / -39, z +12..25 front,
 *   z -9..-22 back, x -16..-33 left, +16..33 right, i.e. head / chest / knees around the server position, which is
 *   95 cm above the feet). Motion 0 = spin (axis vec3, rate), motion 1 = 3 props: not applied.
 * Anim_Sprite (type 11, 159 keys): p1 .rsa, p3 normal, p4/p5 size (I), p6 ARGB colour, p7 roll, p8 frames per second
 *   (I: 15, 12, 1), p9 frames `u16 n, n x {u32 .txa, f32 time}` (V layout).
 * FX_Spawner (type 6, 530 keys): p2 `u16 n, n x u32` effect ids (V); one is picked at random (I: 7 keys list 2).
 * Render style (.rsa): u32 at (file length - 49) is the blend mode (I: LithTech ERStyle_BlendMode order; 0x2200001d
 *   used by 13,252 keys has 9, 0x2200001e (4,163) has 3 and the two files differ only there and in one junk byte).
 *   3 = alpha blend (src alpha, 1 - src alpha); 0 = no blend (drawn alpha-blended here); others additive.
 *
 * Coordinates: world units are cm, Y up, left-handed; yaw 0 faces +Z, positive yaw turns towards +X.
 */
import type { Drawable, FrameContext } from './renderer';
import type { AssetStore } from '../assets';
import type { FxLibrary } from '../combat/fxlib';
import { FxEffect, FxKey, FxProp, propIdList, propU32 } from '../formats/fxb';
import { parseTxa } from '../formats/txa';
import { txaToRgba } from '../ui/install/pixels';
import { sampleCountFor } from './post/contract';

export type V3 = [number, number, number];
export type FxBlend = 'add' | 'alpha';

// ================================================================== tracks

/** A float vector property: constant (kind 1) or keyed (2 step / 3 linear: `u16 n, n x {f32 t, f32[width]}`). */
export interface VecTrack { kind: number; width: number; keys: { t: number; v: number[] }[] }

const dv = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

export function propVec(p: FxProp | undefined): VecTrack | undefined {
  if (!p || !p.bytes.length) return undefined;
  const v = dv(p.bytes);
  if (p.kind === 1) {
    if (p.bytes.length % 4) return undefined;
    const vals: number[] = [];
    for (let i = 0; i < p.bytes.length; i += 4) vals.push(v.getFloat32(i, true));
    return { kind: 1, width: vals.length, keys: [{ t: 0, v: vals }] };
  }
  if ((p.kind === 2 || p.kind === 3) && p.bytes.length >= 2) {
    const n = v.getUint16(0, true);
    if (!n || (p.bytes.length - 2) % n) return undefined;
    const per = (p.bytes.length - 2) / n;
    if (per < 8 || per % 4) return undefined;
    const width = per / 4 - 1;
    const keys: { t: number; v: number[] }[] = [];
    for (let i = 0; i < n; i++) {
      const at = 2 + i * per;
      const vals: number[] = [];
      for (let j = 0; j < width; j++) vals.push(v.getFloat32(at + 4 + 4 * j, true));
      keys.push({ t: v.getFloat32(at, true), v: vals });
    }
    return { kind: p.kind, width, keys };
  }
  return undefined; // kind 4: layout not decoded
}

/** Evaluate at normalised key time t (0..1): step for kind 2, linear for kind 3 (as client 0x622ffa60). */
export function evalVec(tr: VecTrack, t: number, out: number[] = []): number[] {
  const k = tr.keys;
  out.length = tr.width;
  let a = k[0], b = k[0], f = 0;
  if (tr.kind !== 1 && k.length > 1 && t > k[0].t) {
    a = b = k[k.length - 1];
    for (let i = 0; i + 1 < k.length; i++) {
      if (t < k[i + 1].t) {
        a = k[i]; b = k[i + 1];
        const span = b.t - a.t;
        f = tr.kind === 2 ? 0 : span > 0 ? (t - a.t) / span : 1;
        break;
      }
    }
  }
  for (let j = 0; j < tr.width; j++) out[j] = a.v[j] + (b.v[j] - a.v[j]) * f;
  return out;
}

const evalNum = (tr: VecTrack | undefined, t: number, def: number) => (tr ? evalVec(tr, t)[0] ?? def : def);

// ================================================================== nested tables

/**
 * A nested `{u16 kind, u16 offset} x m, blob` property table inside a property (Auto_Move p1 entries, PSys p11 and
 * p12 entries). `m` comes from `count`, or is inferred: pairs are read while the kind is 1..4 and offsets ascend from
 * 0 within the remaining bytes.
 */
export function nestedProps(b: Uint8Array, at: number, end: number, count?: number): FxProp[] | undefined {
  const v = dv(b);
  const pairs: [number, number][] = [];
  if (count === undefined) {
    for (let p = at; p + 4 <= end; p += 4) {
      const kind = v.getUint16(p, true), off = v.getUint16(p + 2, true);
      if (kind < 1 || kind > 4) break;
      if (pairs.length === 0 ? off !== 0 : off < pairs[pairs.length - 1][1]) break;
      if (p + 4 + off > end) break;
      pairs.push([kind, off]);
    }
  } else {
    if (at + 4 * count > end) return undefined;
    for (let i = 0; i < count; i++) pairs.push([v.getUint16(at + 4 * i, true), v.getUint16(at + 4 * i + 2, true)]);
  }
  if (!pairs.length) return undefined;
  const blob = at + 4 * pairs.length;
  const out: FxProp[] = [];
  for (let i = 0; i < pairs.length; i++) {
    const s = blob + pairs[i][1], e = i + 1 < pairs.length ? blob + pairs[i + 1][1] : end;
    if (s > e || e > end) return undefined;
    out.push({ kind: pairs[i][0], bytes: b.subarray(s, e) });
  }
  return out;
}

export interface FxEntry { type: number; props: FxProp[] }

/** `u16 n, n x u16 entry offset`, entries `u16 type, nested props` (Auto_Move p1 motions, PSys p12 modifiers). */
export function entryList(p: FxProp | undefined, counts: Record<number, number> = {}): FxEntry[] {
  if (!p || p.kind !== 1 || p.bytes.length < 4) return [];
  const b = p.bytes, v = dv(b);
  const n = v.getUint16(0, true);
  if (!n || 2 + 2 * n > b.length) return [];
  const offs: number[] = [];
  for (let i = 0; i < n; i++) offs.push(v.getUint16(2 + 2 * i, true));
  const out: FxEntry[] = [];
  for (let i = 0; i < n; i++) {
    const at = offs[i], end = i + 1 < n ? offs[i + 1] : b.length;
    if (at + 2 > end || end > b.length) return out;
    const type = v.getUint16(at, true);
    const props = nestedProps(b, at + 2, end, counts[type]);
    if (props) out.push({ type, props });
  }
  return out;
}

/** Auto_Move motion types: 0 spin (axis, rate), 1 (3 props, unknown), 2 offset vec3. */
const MOTION_PROPS: Record<number, number> = { 0: 2, 1: 3, 2: 1 };

/** The position offset track (owner frame: x right, y up, z forward) of an Auto_Move key, if it has one. */
export function autoMoveOffset(k: FxKey): VecTrack | undefined {
  for (const e of entryList(k.props[1], MOTION_PROPS)) {
    if (e.type === 2) { const tr = propVec(e.props[0]); if (tr && tr.width === 3) return tr; }
  }
  return undefined;
}

// ================================================================== emitters (PSys p11)

/** Pair counts per emitter shape type, measured on every PSys key of the install. */
const EMITTER_PROPS: Record<number, number> = { 0: 4, 1: 5, 2: 4, 3: 6, 4: 6, 5: 4, 6: 6, 7: 3 };
/** Which slot holds what, per shape (I; see the header). */
const EMITTER_LAYOUT: Record<number, string[]> = {
  0: ['box', 'interval', 'life', 'velocity'],
  1: ['interval', 'life', 'dir', 'spread', 'speed'],
  2: ['interval', 'life', 'radius', 'speed'],
  3: ['interval', 'life', 'radius', 'height', 'dir', 'speed'],
  4: ['interval', 'life', 'radius', 'height', 'dir', 'speed'],
  5: ['interval', 'count', 'life', 'speed'],
  6: ['interval', 'count', 'life', 'dir', 'spread', 'speed'],
  7: ['interval', 'life', 'speed'],
};

export interface FxEmitter {
  /** Shape: 0 box (+ velocity), 1 point cone, 2 sphere (radial speed), 3 disc, 4 ring, 5 point burst, 6 cone burst, 7 point. */
  type: number;
  /** Seconds between particles (0: one burst at the key start). */
  interval?: VecTrack;
  /** Total particles (types 5/6). */
  count?: number;
  /** Particle lifetime range in seconds [min, max]. */
  life?: VecTrack;
  radius?: VecTrack;
  height?: VecTrack;
  dir?: VecTrack;
  /** Cone half-angle in radians. */
  spread?: VecTrack;
  /** Speed range [min, max] in cm/s (negative: inwards, for the sphere). */
  speed?: VecTrack;
  box?: VecTrack;
  velocity?: VecTrack;
}

export function decodeEmitter(p: FxProp | undefined): FxEmitter | undefined {
  if (!p || p.kind !== 1 || p.bytes.length < 6) return undefined;
  const type = dv(p.bytes).getUint16(0, true);
  const layout = EMITTER_LAYOUT[type];
  if (!layout) return undefined;
  const props = nestedProps(p.bytes, 2, p.bytes.length, EMITTER_PROPS[type]);
  if (!props) return undefined;
  const e: FxEmitter = { type };
  layout.forEach((name, i) => {
    const q = props[i];
    if (!q) return;
    if (name === 'count') { const c = propU32(q); if (c !== undefined) e.count = c; return; }
    const tr = propVec(q);
    if (tr) (e as unknown as Record<string, VecTrack>)[name] = tr;
  });
  return e;
}

/** PSys p12 modifier types: 1 = acceleration vec3 (owner frame). */
const MODIFIER_PROPS: Record<number, number> = { 0: 1, 1: 1 };

// ================================================================== render styles

/** Blend mode of an .rsa (u32 at length - 49, LithTech ERStyle_BlendMode): 3 alpha, 0 opaque, the rest additive. */
export function blendFromRenderStyle(rsa: Uint8Array): FxBlend | undefined {
  if (rsa.length < 64) return undefined;
  const m = dv(rsa).getUint32(rsa.length - 49, true);
  if (m > 10) return undefined;
  return m === 3 || m === 0 ? 'alpha' : 'add';
}

/** Until a style is loaded: the two styles used by 92% of keys, measured. */
const KNOWN_BLEND: Record<number, FxBlend> = { 0x2200001d: 'add', 0x2200001e: 'alpha', 0x2200014a: 'alpha', 0x2200006a: 'add' };

// ================================================================== plans

interface SpriteK { key: FxKey; tex: number; rsa: number; w?: VecTrack; h?: VecTrack; color?: VecTrack; rot?: VecTrack; mover?: VecTrack; moverKey?: FxKey }
interface AnimK extends SpriteK { frames: { tex: number; time: number }[]; fps: number }
interface PSysK { key: FxKey; tex: number; rsa: number; max: number; size?: VecTrack; color?: VecTrack; emitter?: FxEmitter; accel?: VecTrack; mover?: VecTrack; moverKey?: FxKey }
interface SpawnK { key: FxKey; ids: number[]; mover?: VecTrack; moverKey?: FxKey }

export interface FxPlan {
  id: number;
  duration: number;
  sprites: SpriteK[];
  anims: AnimK[];
  psys: PSysK[];
  spawners: SpawnK[];
  /** Keys skipped (missing texture or undecodable). */
  skipped: number;
  /** Every texture rid the plan may draw. */
  textures: number[];
  renderStyles: number[];
}

export function buildPlan(fx: FxEffect): FxPlan {
  const byIndex = new Map(fx.keys.map((k) => [k.index, k]));
  const moverOf = new Map<number, FxKey>();
  for (const l of fx.links) {
    const b = byIndex.get(l.b);
    if (b && b.type === 8 && !moverOf.has(l.a)) moverOf.set(l.a, b);
  }
  const offsets = new Map<number, VecTrack | undefined>();
  const mover = (k: FxKey) => {
    const m = moverOf.get(k.index);
    if (!m) return {};
    if (!offsets.has(m.index)) offsets.set(m.index, autoMoveOffset(m));
    const tr = offsets.get(m.index);
    return tr ? { mover: tr, moverKey: m } : {};
  };
  const plan: FxPlan = { id: fx.id, duration: fx.duration, sprites: [], anims: [], psys: [], spawners: [], skipped: 0, textures: [], renderStyles: [] };
  const tex = new Set<number>(), rs = new Set<number>();
  for (const k of fx.keys) {
    const p = k.props;
    if (k.type === 2 || k.type === 20) {
      const t = propU32(p[2]) ?? 0, r = propU32(p[1]) ?? 0;
      if (!t) { plan.skipped++; continue; }
      plan.sprites.push({ key: k, tex: t, rsa: r, w: propVec(p[8]), h: propVec(p[9]), color: propVec(p[10]), rot: propVec(p[11]), ...mover(k) });
      tex.add(t); if (r) rs.add(r);
    } else if (k.type === 11) {
      const f = p[9], frames: { tex: number; time: number }[] = [];
      if (f && f.kind === 1 && f.bytes.length >= 2) {
        const v = dv(f.bytes), n = v.getUint16(0, true);
        if (2 + 8 * n === f.bytes.length) for (let i = 0; i < n; i++) frames.push({ tex: v.getUint32(2 + 8 * i, true), time: v.getFloat32(6 + 8 * i, true) });
      }
      const r = propU32(p[1]) ?? 0;
      if (!frames.length) { plan.skipped++; continue; }
      plan.anims.push({ key: k, tex: frames[0].tex, rsa: r, frames, fps: evalNum(propVec(p[8]), 0, 10), w: propVec(p[4]), h: propVec(p[5]), color: propVec(p[6]), rot: propVec(p[7]), ...mover(k) });
      for (const fr of frames) tex.add(fr.tex);
      if (r) rs.add(r);
    } else if (k.type === 1) {
      const t = propU32(p[2]) ?? 0, r = propU32(p[1]) ?? 0;
      const emitter = decodeEmitter(p[11]);
      if (!t || !emitter) { plan.skipped++; continue; }
      let accel: VecTrack | undefined;
      for (const e of entryList(p[12], MODIFIER_PROPS)) if (e.type === 1) { const a = propVec(e.props[0]); if (a?.width === 3) accel = a; }
      plan.psys.push({ key: k, tex: t, rsa: r, max: Math.max(1, Math.min(1000, propU32(p[6]) ?? 100)), size: propVec(p[9]), color: propVec(p[10]), emitter, accel, ...mover(k) });
      tex.add(t); if (r) rs.add(r);
    } else if (k.type === 6) {
      const ids = propIdList(p[2]);
      if (ids.length) plan.spawners.push({ key: k, ids, ...mover(k) });
    }
  }
  plan.textures = [...tex];
  plan.renderStyles = [...rs];
  return plan;
}

const hasVisual = (p: FxPlan) => p.sprites.length + p.anims.length + p.psys.length > 0;

// ================================================================== evaluation

/** One camera-facing quad to draw. */
export interface FxQuad {
  pos: V3;
  /** Full width / height in cm. */
  size: [number, number];
  /** Roll in radians. */
  rotation: number;
  /** Linear RGBA multiplier, 0..1. */
  color: [number, number, number, number];
  texture: number;
  blend: FxBlend;
}

/** Normalised time of a key at effect time t, or undefined when the key isn't live. */
export function keyTime(k: FxKey, t: number): number | undefined {
  if (t < k.start || t > k.end) return undefined;
  const len = k.end - k.start;
  return len > 0 ? (t - k.start) / len : 0;
}

/** Owner-frame vector to world: yaw 0 faces +Z, positive yaw towards +X. */
export function rotateYaw(v: readonly number[], yaw: number, out: V3 = [0, 0, 0]): V3 {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const x = v[0], y = v[1], z = v[2];
  out[0] = x * c + z * s; out[1] = y; out[2] = z * c - x * s;
  return out;
}

const tmp: number[] = [];
function moverOffset(m: { mover?: VecTrack; moverKey?: FxKey }, t: number): number[] | undefined {
  if (!m.mover || !m.moverKey) return undefined;
  const u = keyTime(m.moverKey, t);
  return evalVec(m.mover, u ?? (t < m.moverKey.start ? 0 : 1), tmp);
}

function argb(tr: VecTrack | undefined, u: number, at = 0): [number, number, number, number] {
  if (!tr || tr.width < at + 4) return [1, 1, 1, 1];
  const v = evalVec(tr, u);
  const c = (x: number) => Math.max(0, Math.min(1, x));
  return [c(v[at + 1]), c(v[at + 2]), c(v[at + 3]), c(v[at])];
}

/**
 * Pure: the Sprite / Anim_Sprite quads of `plan` at effect time `t` (seconds) for an owner at `origin` facing `yaw`.
 * Sprites follow the owner (their Auto_Move offset is in the owner's frame).
 */
export function spriteQuads(plan: FxPlan, t: number, origin: readonly number[], yaw = 0,
  blendOf: (rsa: number) => FxBlend = (r) => KNOWN_BLEND[r] ?? 'add', out: FxQuad[] = []): FxQuad[] {
  const emit = (s: SpriteK, u: number, texture: number) => {
    const off = moverOffset(s, t);
    const w = rotateYaw(off ?? [0, 0, 0], yaw);
    const color = argb(s.color, u);
    if (color[3] <= 0.002) return;
    const sw = evalNum(s.w, u, 50), sh = evalNum(s.h, u, sw);
    if (sw <= 0 || sh <= 0) return;
    out.push({ pos: [origin[0] + w[0], origin[1] + w[1], origin[2] + w[2]], size: [sw, sh], rotation: evalNum(s.rot, u, 0), color, texture, blend: blendOf(s.rsa) });
  };
  for (const s of plan.sprites) {
    const u = keyTime(s.key, t);
    if (u !== undefined) emit(s, u, s.tex);
  }
  for (const a of plan.anims) {
    const u = keyTime(a.key, t);
    if (u === undefined) continue;
    const i = Math.floor((t - a.key.start) * a.fps) % a.frames.length;
    emit(a, u, a.frames[i].tex);
  }
  return out;
}

// ================================================================== simulation

interface Particle { p: V3; v: V3; age: number; life: number; size0: number; size1: number; c0: number[]; c1: number[]; tex: number; blend: FxBlend; accel: V3 }
interface EmitterState { emitted: number; acc: number; alive: number; burst: boolean }

interface Instance {
  handle: number;
  plan: FxPlan;
  t: number;
  pos: V3;
  anchor?: () => V3 | undefined;
  yaw: number;
  parent?: number;
  depth: number;
  spawned: Set<number>;
  emitters: Map<number, EmitterState>;
  /** Finished (time past the end, or stopped): kept only while its particles live. */
  done: boolean;
}

export interface FxSimOptions {
  /** Random source in [0, 1) (tests pass a seeded one). */
  random?: () => number;
  maxParticles?: number;
  maxInstances?: number;
  /** Blend of a render style rid (the renderer fills this from the loaded .rsa). */
  blendOf?: (rsa: number) => FxBlend;
  /** Called with each new plan, so a renderer can start loading its textures. */
  onPlan?: (plan: FxPlan) => void;
}

export interface FxPlayAt { position?: V3; anchor?: () => V3 | undefined; yaw?: number }

/** CPU side of the FX runtime: instances, timing, tracks, particles and spawners. No GPU. */
export class FxSimulation {
  private plans = new Map<number, FxPlan | null>();
  private instances = new Map<number, Instance>();
  private particles: (Particle & { owner: Instance; state: EmitterState })[] = [];
  private next = 1;
  readonly random: () => number;
  readonly maxParticles: number;
  readonly maxInstances: number;
  blendOf: (rsa: number) => FxBlend;
  skippedKeys = 0;
  lastSprites = 0;

  constructor(private lib: { effect(id: number): FxEffect | undefined }, private o: FxSimOptions = {}) {
    this.random = o.random ?? Math.random;
    this.maxParticles = o.maxParticles ?? 4000;
    this.maxInstances = o.maxInstances ?? 256;
    this.blendOf = o.blendOf ?? ((r) => KNOWN_BLEND[r] ?? 'add');
  }

  plan(id: number): FxPlan | undefined {
    id >>>= 0;
    let p = this.plans.get(id);
    if (p === undefined) {
      const fx = this.lib.effect(id);
      p = fx ? buildPlan(fx) : null;
      this.plans.set(id, p);
      if (p) { this.skippedKeys += p.skipped; this.o.onPlan?.(p); }
    }
    return p ?? undefined;
  }

  /** Does the effect (or anything it spawns, 4 levels deep) draw anything? */
  isVisual(id: number, depth = 0): boolean {
    const p = this.plan(id);
    if (!p) return false;
    if (hasVisual(p)) return true;
    return depth < 4 && p.spawners.some((s) => s.ids.some((c) => this.isVisual(c, depth + 1)));
  }

  get active(): number { return this.instances.size; }
  /** Whether an effect (by its handle) is still playing or has particles left. */
  alive(handle: number): boolean { return this.instances.has(handle); }
  get particleCount(): number { return this.particles.length; }

  play(fxId: number, at: FxPlayAt, parent?: number, depth = 0): number | undefined {
    if (!this.isVisual(fxId)) return undefined;
    if (this.instances.size >= this.maxInstances) return undefined;
    const plan = this.plan(fxId)!;
    const pos = at.anchor?.() ?? at.position ?? [0, 0, 0];
    const inst: Instance = {
      handle: this.next++, plan, t: 0, pos: [pos[0], pos[1], pos[2]], anchor: at.anchor, yaw: at.yaw ?? 0,
      parent, depth, spawned: new Set(), emitters: new Map(), done: false,
    };
    this.instances.set(inst.handle, inst);
    this.step(inst, 0);
    return inst.handle;
  }

  /** Stop an instance and its spawned children; live particles fade out on their own. */
  stop(handle: number): void {
    const inst = this.instances.get(handle);
    if (!inst) return;
    inst.done = true;
    for (const c of this.instances.values()) if (c.parent === handle) this.stop(c.handle);
  }

  stopAll(): void { for (const h of [...this.instances.keys()]) this.stop(h); }

  update(dt: number): void {
    dt = Math.max(0, Math.min(dt, 0.25));
    for (const inst of [...this.instances.values()]) {
      if (!inst.done) {
        const a = inst.anchor?.();
        if (a) { inst.pos[0] = a[0]; inst.pos[1] = a[1]; inst.pos[2] = a[2]; }
        const t0 = inst.t;
        inst.t += dt;
        this.step(inst, dt, t0);
        if (inst.t > inst.plan.duration) inst.done = true;
      }
    }
    // particles
    let w = 0;
    for (const q of this.particles) {
      q.age += dt;
      if (q.age >= q.life) { q.state.alive--; continue; }
      q.v[0] += q.accel[0] * dt; q.v[1] += q.accel[1] * dt; q.v[2] += q.accel[2] * dt;
      q.p[0] += q.v[0] * dt; q.p[1] += q.v[1] * dt; q.p[2] += q.v[2] * dt;
      this.particles[w++] = q;
    }
    this.particles.length = w;
    for (const inst of [...this.instances.values()]) {
      if (inst.done && ![...inst.emitters.values()].some((e) => e.alive > 0)) this.instances.delete(inst.handle);
    }
  }

  /** Spawners whose start passed and emitters live in (t0, inst.t]. */
  private step(inst: Instance, dt: number, t0 = -1) {
    const t = inst.t;
    for (const s of inst.plan.spawners) {
      if (inst.spawned.has(s.key.index) || t < s.key.start || inst.depth >= 4) continue;
      inst.spawned.add(s.key.index);
      const id = s.ids[Math.floor(this.random() * s.ids.length) % s.ids.length];
      const off = () => {
        const o = moverOffset(s, inst.t);
        return o ? rotateYaw(o, inst.yaw) : [0, 0, 0];
      };
      this.play(id, {
        anchor: () => { const o = off(); return [inst.pos[0] + o[0], inst.pos[1] + o[1], inst.pos[2] + o[2]]; },
        yaw: inst.yaw,
      }, inst.handle, inst.depth + 1);
    }
    for (const ps of inst.plan.psys) {
      const k = ps.key;
      if (t < k.start || t0 > k.end) continue;
      let st = inst.emitters.get(k.index);
      if (!st) { st = { emitted: 0, acc: 0, alive: 0, burst: false }; inst.emitters.set(k.index, st); }
      const u = keyTime(k, Math.min(t, k.end)) ?? 1;
      const e = ps.emitter!;
      const interval = evalNum(e.interval, u, 0.05);
      const total = e.count ?? Infinity;
      let n = 0;
      if (interval <= 1e-4) {
        if (!st.burst) { st.burst = true; n = Math.min(ps.max, e.count ?? ps.max); }
      } else {
        // emit for the part of (t0, t] inside the key; the first step into the key emits at least one
        st.acc += Math.max(0, Math.min(t, k.end) - Math.max(t0, k.start)) / interval;
        n = Math.floor(st.acc);
        st.acc -= n;
        if (st.emitted === 0) n = Math.max(n, 1);
      }
      n = Math.min(n, total - st.emitted, ps.max - st.alive, this.maxParticles - this.particles.length);
      for (let i = 0; i < n; i++) this.spawnParticle(inst, ps, st, u);
    }
  }

  private spawnParticle(inst: Instance, ps: PSysK, st: EmitterState, u: number) {
    const e = ps.emitter!, R = this.random;
    const lerp = (a: number, b: number) => a + (b - a) * R();
    const life = e.life ? evalVec(e.life, u) : [1, 1];
    const speed = e.speed ? evalVec(e.speed, u) : [0, 0];
    const sp = lerp(speed[0], speed[1] ?? speed[0]);
    const dir = e.dir ? norm(evalVec(e.dir, u)) : [0, 1, 0];
    const p: V3 = [0, 0, 0];
    let v: V3 = [0, 0, 0];
    switch (e.type) {
      case 0: {
        const b = e.box ? evalVec(e.box, u) : [0, 0, 0];
        p[0] = lerp(-b[0], b[0]); p[1] = lerp(-b[1], b[1]); p[2] = lerp(-b[2], b[2]);
        const vel = e.velocity ? evalVec(e.velocity, u) : [0, 0, 0];
        v = [vel[0], vel[1], vel[2]];
        break;
      }
      case 2: {
        const d = randomUnit(R), r = evalNum(e.radius, u, 0);
        p[0] = d[0] * r; p[1] = d[1] * r; p[2] = d[2] * r;
        v = [d[0] * sp, d[1] * sp, d[2] * sp];
        break;
      }
      case 3: case 4: {
        const r = evalNum(e.radius, u, 0), [a, b] = basis(dir), ang = R() * Math.PI * 2;
        const rr = e.type === 3 ? r * Math.sqrt(R()) : r;
        const ca = Math.cos(ang), sa = Math.sin(ang);
        const radial = [a[0] * ca + b[0] * sa, a[1] * ca + b[1] * sa, a[2] * ca + b[2] * sa];
        const hh = e.type === 3 ? evalNum(e.height, u, 0) * R() : 0;
        for (let j = 0; j < 3; j++) p[j] = radial[j] * rr + dir[j] * hh;
        const vd = e.type === 4 ? radial : dir;
        v = [vd[0] * sp, vd[1] * sp, vd[2] * sp];
        break;
      }
      case 1: case 6: {
        const d = cone(dir, evalNum(e.spread, u, 0), R);
        v = [d[0] * sp, d[1] * sp, d[2] * sp];
        break;
      }
      default: {
        const d = randomUnit(R);
        v = [d[0] * sp, d[1] * sp, d[2] * sp];
      }
    }
    const off = moverOffset(ps, inst.t);
    const o = rotateYaw(off ?? [0, 0, 0], inst.yaw);
    const wp = rotateYaw(p, inst.yaw);
    const size = ps.size ? evalVec(ps.size, u) : [10, 10];
    const col = ps.color ? evalVec(ps.color, u).slice() : [1, 1, 1, 1, 1, 1, 1, 1];
    const c0 = col.length >= 4 ? [col[1], col[2], col[3], col[0]] : [1, 1, 1, 1];
    const c1 = col.length >= 8 ? [col[5], col[6], col[7], col[4]] : c0;
    const acc = ps.accel ? rotateYaw(evalVec(ps.accel, u), inst.yaw) : [0, 0, 0] as V3;
    this.particles.push({
      p: [inst.pos[0] + o[0] + wp[0], inst.pos[1] + o[1] + wp[1], inst.pos[2] + o[2] + wp[2]],
      v: rotateYaw(v, inst.yaw), age: 0, life: Math.max(0.01, lerp(life[0], life[1] ?? life[0])),
      size0: size[0], size1: size[1] ?? size[0], c0, c1, tex: ps.tex, blend: this.blendOf(ps.rsa), accel: acc,
      owner: inst, state: st,
    });
    st.emitted++; st.alive++;
  }

  /** Every quad to draw now: sprites of live instances, then particles. */
  collect(out: FxQuad[] = []): FxQuad[] {
    out.length = 0;
    for (const inst of this.instances.values()) if (!inst.done) spriteQuads(inst.plan, inst.t, inst.pos, inst.yaw, this.blendOf, out);
    this.lastSprites = out.length;
    for (const q of this.particles) {
      const f = q.age / q.life;
      const c = q.c0.map((x, i) => Math.max(0, Math.min(1, x + (q.c1[i] - x) * f))) as [number, number, number, number];
      if (c[3] <= 0.002) continue;
      const s = q.size0 + (q.size1 - q.size0) * f;
      if (s <= 0) continue;
      out.push({ pos: [q.p[0], q.p[1], q.p[2]], size: [s, s], rotation: 0, color: c, texture: q.tex, blend: q.blend });
    }
    return out;
  }
}

function norm(v: number[]): number[] {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-6 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 1, 0];
}
function randomUnit(R: () => number): number[] {
  const z = R() * 2 - 1, a = R() * Math.PI * 2, r = Math.sqrt(1 - z * z);
  return [r * Math.cos(a), z, r * Math.sin(a)];
}
function basis(d: number[]): [number[], number[]] {
  const up = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const a = norm([up[1] * d[2] - up[2] * d[1], up[2] * d[0] - up[0] * d[2], up[0] * d[1] - up[1] * d[0]]);
  const b = [d[1] * a[2] - d[2] * a[1], d[2] * a[0] - d[0] * a[2], d[0] * a[1] - d[1] * a[0]];
  return [a, b];
}
/** Random direction within `half` radians of d. */
function cone(d: number[], half: number, R: () => number): number[] {
  const cosT = 1 - R() * (1 - Math.cos(Math.max(0, Math.min(Math.PI, half))));
  const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT)), ph = R() * Math.PI * 2;
  const [a, b] = basis(d);
  return [0, 1, 2].map((j) => d[j] * cosT + (a[j] * Math.cos(ph) + b[j] * Math.sin(ph)) * sinT);
}

// ================================================================== GPU renderer

const SHADER = /* wgsl */ `
struct U { viewProj: mat4x4f, right: vec4f, up: vec4f };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var samp: sampler;
@group(1) @binding(0) var tex: texture_2d<f32>;
struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) c: vec4f };
@vertex fn vs(@builtin(vertex_index) vi: u32, @location(0) at: vec4f, @location(1) size: vec2f, @location(2) color: vec4f) -> VOut {
  var k = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0));
  let c = k[vi];
  let s = sin(at.w); let co = cos(at.w);
  let q = vec2f(c.x * co - c.y * s, c.x * s + c.y * co) * 0.5 * size;
  var o: VOut;
  o.pos = u.viewProj * vec4f(at.xyz + u.right.xyz * q.x + u.up.xyz * q.y, 1.0);
  o.uv = vec2f(c.x * 0.5 + 0.5, 0.5 - c.y * 0.5);
  o.c = color;
  return o;
}
@fragment fn fs(i: VOut) -> @location(0) vec4f {
  let t = textureSample(tex, samp, i.uv) * i.c;
  if (t.a < 0.003) { discard; }
  return t;
}`;

const INST_FLOATS = 10; // at xyz rot, size w h, colour rgba

export interface FxRendererOptions {
  decodeBC?: (f: 1 | 2 | 3, d: Uint8Array, w: number, h: number) => Uint8Array;
  supportsBC?: boolean;
  /** Override the simulation (tests / seeded runs). */
  sim?: FxSimOptions;
}

type TexState = { state: 'loading' } | { state: 'ready'; group: GPUBindGroup } | { state: 'failed'; why: string };

/**
 * The combat FX as the page uses them: `FxRenderer` (drawn on the page) or, with the render worker, `FxRemote`
 * (src/render/fx-remote.ts: the same calls, drawn in the worker; anchors are evaluated on the page).
 */
export interface FxApi {
  readonly stats: { active: number; sprites: number; particles: number; textures: number; drawn: number; failures: number; framesDrawn: number };
  play(fxId: number, at: { position?: [number, number, number]; anchor?: () => [number, number, number] | undefined; yaw?: number }): number | undefined;
  stop(handle: number): void;
  update(dt: number): void;
  preload(fxId: number): void;
  dispose(): void;
}

export class FxRenderer implements Drawable, FxApi {
  readonly sim: FxSimulation;
  private pipelines: Record<FxBlend, GPURenderPipeline>;
  private pipelineKey: string;
  private makePipelines: (fmt: GPUTextureFormat, motion?: GPUTextureFormat, samples?: number) => Record<FxBlend, GPURenderPipeline>;
  private uniform: GPUBuffer;
  private group0: GPUBindGroup;
  private texLayout: GPUBindGroupLayout;
  private instBuf: GPUBuffer;
  private capacity = 0;
  private textures = new Map<number, TexState>();
  /** GPU textures this renderer made (destroyed by dispose). */
  private owned: GPUTexture[] = [];
  /** After dispose(): texture reads still in flight are dropped, never uploaded (they would outlive the renderer). */
  private disposed = false;

  /** Frees the GPU buffers and textures (combat unmounts with each world: docs/SESSION.md leak checks). */
  dispose(): void {
    this.disposed = true;
    this.uniform.destroy(); this.instBuf?.destroy();
    for (const t of this.owned) t.destroy();
    this.owned = []; this.textures.clear();
  }
  private styles = new Map<number, FxBlend | 'loading' | 'failed'>();
  private quads: FxQuad[] = [];
  private bc: boolean;
  /** `drawn`: quads in the last frame; `framesDrawn`: frames that drew any (checks: an effect reached the screen). */
  readonly stats = { active: 0, sprites: 0, particles: 0, textures: 0, drawn: 0, failures: 0, framesDrawn: 0 };
  /** Texture rids that failed (missing from the install or undecodable), with the reason. */
  readonly failed = new Map<number, string>();

  constructor(private device: GPUDevice, format: GPUTextureFormat, private store: AssetStore, lib: FxLibrary, private o: FxRendererOptions = {}) {
    this.bc = o.supportsBC ?? device.features.has('texture-compression-bc');
    this.sim = new FxSimulation(lib, {
      ...o.sim,
      blendOf: (r) => { const s = this.styles.get(r); return s === 'add' || s === 'alpha' ? s : KNOWN_BLEND[r] ?? 'add'; },
      onPlan: (p) => { for (const t of p.textures) this.loadTexture(t); for (const r of p.renderStyles) this.loadStyle(r); },
    });
    const d = device;
    const module = d.createShaderModule({ code: SHADER });
    const bgl0 = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: {} },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
    ] });
    this.texLayout = d.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} }] });
    const layout = d.createPipelineLayout({ bindGroupLayouts: [bgl0, this.texLayout] });
    this.makePipelines = (fmt: GPUTextureFormat, motion?: GPUTextureFormat, samples = sampleCountFor(fmt)) => {
      const make = (blend: GPUBlendState) => d.createRenderPipeline({
        layout,
        vertex: { module, entryPoint: 'vs', buffers: [{ arrayStride: INST_FLOATS * 4, stepMode: 'instance', attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x4' },
          { shaderLocation: 1, offset: 16, format: 'float32x2' },
          { shaderLocation: 2, offset: 24, format: 'float32x4' },
        ] }] },
        // A motion-vector target (Stage 1 post chain) gets writeMask 0: effects don't move the scene.
        fragment: { module, entryPoint: 'fs', targets: [{ format: fmt, blend, writeMask: GPUColorWrite.RED | GPUColorWrite.GREEN | GPUColorWrite.BLUE },
          ...(motion ? [{ format: motion, writeMask: 0 }] : [])] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'greater' },
        // The scene pass's sample count (MSAA presets: 4; docs/RENDER.md, post/contract.ts).
        multisample: { count: samples },
      });
      return {
        add: make({ color: { srcFactor: 'src-alpha', dstFactor: 'one', operation: 'add' }, alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' } }),
        alpha: make({ color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' }, alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' } }),
      };
    };
    this.pipelineKey = format + '||' + sampleCountFor(format);
    this.pipelines = this.makePipelines(format);
    this.uniform = d.createBuffer({ size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const samp = d.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
    this.group0 = d.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: this.uniform } }, { binding: 1, resource: samp }] });
    this.instBuf = this.grow(256);
  }

  private grow(n: number): GPUBuffer {
    this.instBuf?.destroy();
    this.capacity = n;
    this.instBuf = this.device.createBuffer({ size: n * INST_FLOATS * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    return this.instBuf;
  }

  /**
   * Start an effect. `anchor` returns the owner's current world position (called every frame), or pass a fixed
   * `position`. Offsets in the data are relative to a character's server position (95 cm above the feet).
   * Returns a handle, or undefined if the id has nothing visual (or the instance cap is reached).
   */
  play(fxId: number, at: { position?: [number, number, number]; anchor?: () => [number, number, number] | undefined; yaw?: number }): number | undefined {
    return this.sim.play(fxId, at);
  }

  stop(handle: number): void { this.sim.stop(handle); }

  /** docs/RENDER-WORKER.md: whether an effect (by its handle) is still playing or has particles left. */
  alive(handle: number): boolean { return this.sim.alive(handle); }

  update(dt: number): void {
    this.sim.update(dt);
    this.stats.active = this.sim.active;
    this.stats.particles = this.sim.particleCount;
  }

  /** Start loading an effect's textures before it plays (optional). */
  preload(fxId: number): void { this.sim.plan(fxId); }

  private loadStyle(rid: number) {
    if (this.styles.has(rid)) return;
    if (!this.store.has(rid)) { this.styles.set(rid, 'failed'); return; }
    this.styles.set(rid, 'loading');
    this.store.read(rid).then((b) => this.styles.set(rid, blendFromRenderStyle(b) ?? 'failed'), () => this.styles.set(rid, 'failed'));
  }

  private fail(rid: number, why: string) {
    this.textures.set(rid, { state: 'failed', why });
    this.failed.set(rid, why);
    this.stats.failures++;
  }

  private loadTexture(rid: number) {
    if (this.textures.has(rid)) return;
    if (!this.store.has(rid)) { this.fail(rid, 'not in rezmap'); return; }
    this.textures.set(rid, { state: 'loading' });
    this.store.read(rid).then((bytes) => {
      if (this.disposed) return;
      try { this.upload(rid, bytes); } catch (e) { this.fail(rid, (e as Error).message); }
    }, (e) => this.fail(rid, (e as Error).message));
  }

  private upload(rid: number, bytes: Uint8Array) {
    const t = parseTxa(bytes);
    const d = this.device;
    const bcFmt = ({ bc1: 'bc1-rgba-unorm', bc2: 'bc2-rgba-unorm', bc3: 'bc3-rgba-unorm' } as Record<string, GPUTextureFormat>)[t.format];
    let tex: GPUTexture;
    if (bcFmt && this.bc && t.width % 4 === 0 && t.height % 4 === 0) {
      tex = d.createTexture({ size: [t.width, t.height], format: bcFmt, mipLevelCount: t.mips.length, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      const bb = t.format === 'bc1' ? 8 : 16;
      t.mips.forEach((m, level) => {
        const bw = Math.ceil(m.width / 4), bh = Math.ceil(m.height / 4);
        d.queue.writeTexture({ texture: tex, mipLevel: level }, t.data.subarray(m.offset, m.offset + m.size), { bytesPerRow: bw * bb, rowsPerImage: bh }, [bw * 4, bh * 4]);
      });
    } else if (t.format === 'bgra8' || bcFmt) {
      const fmt: GPUTextureFormat = t.format === 'bgra8' ? 'bgra8unorm' : 'rgba8unorm';
      tex = d.createTexture({ size: [t.width, t.height], format: fmt, mipLevelCount: t.mips.length, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      t.mips.forEach((m, level) => {
        const src = t.data.subarray(m.offset, m.offset + m.size);
        const px = t.format === 'bgra8' ? src
          : this.o.decodeBC ? this.o.decodeBC(({ bc1: 1, bc2: 2, bc3: 3 } as const)[t.format as 'bc1'], src, m.width, m.height)
          : new Uint8Array(txaToRgba(t, level).rgba.buffer);
        d.queue.writeTexture({ texture: tex, mipLevel: level }, px, { bytesPerRow: m.width * 4 }, [m.width, m.height]);
      });
    } else throw new Error(`unsupported texture format ${t.format}`);
    this.textures.set(rid, { state: 'ready', group: d.createBindGroup({ layout: this.texLayout, entries: [{ binding: 0, resource: tex.createView() }] }) });
    this.owned.push(tex);
    this.stats.textures++;
  }

  /** Blended effects, after the opaque world and characters (Stage 1 FrameContext). */
  drawTransparent(f: FrameContext): void {
    // Match the pass: its colour format (HDR scene), its motion target (write mask 0) and its sample count.
    const samples = sampleCountFor(f.format);
    const key = f.format + '|' + (f.motionFormat ?? '') + '|' + samples;
    if (key !== this.pipelineKey) { this.pipelineKey = key; this.pipelines = this.makePipelines(f.format, f.motionFormat, samples); }
    this.drawQuads(f.pass, f.viewProj, f.eye);
  }

  /** Draws the current quads into `pass` (also usable outside the renderer's frame). */
  drawQuads(pass: GPURenderPassEncoder, viewProj: Float32Array, eye: readonly number[]): void {
    const all = this.sim.collect(this.quads);
    this.stats.sprites = this.sim.lastSprites;
    const ready = (q: FxQuad) => this.textures.get(q.texture)?.state === 'ready';
    const alpha = all.filter((q) => q.blend === 'alpha' && ready(q));
    const add = all.filter((q) => q.blend === 'add' && ready(q));
    const d2 = (q: FxQuad) => (q.pos[0] - eye[0]) ** 2 + (q.pos[1] - eye[1]) ** 2 + (q.pos[2] - eye[2]) ** 2;
    alpha.sort((a, b) => d2(b) - d2(a));
    add.sort((a, b) => a.texture - b.texture);
    const list = [...alpha, ...add];
    this.stats.drawn = list.length;
    if (list.length) this.stats.framesDrawn++;
    if (!list.length) return;
    if (list.length > this.capacity) this.grow(Math.max(list.length, this.capacity * 2));
    const data = new Float32Array(list.length * INST_FLOATS);
    list.forEach((q, i) => data.set([q.pos[0], q.pos[1], q.pos[2], q.rotation, q.size[0], q.size[1], ...q.color], i * INST_FLOATS));
    this.device.queue.writeBuffer(this.instBuf, 0, data);
    // camera right / up from the view-projection rows (perspectiveReversedLH scales them by f/aspect and f)
    const row = (i: number) => { const v = [viewProj[i], viewProj[4 + i], viewProj[8 + i]]; const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l, 0]; };
    const u = new Float32Array(24);
    u.set(viewProj, 0); u.set(row(0), 16); u.set(row(1), 20);
    this.device.queue.writeBuffer(this.uniform, 0, u);
    pass.setBindGroup(0, this.group0);
    pass.setVertexBuffer(0, this.instBuf);
    let i = 0;
    let bound: FxBlend | undefined;
    while (i < list.length) {
      const q = list[i];
      let j = i + 1;
      while (j < list.length && list[j].texture === q.texture && list[j].blend === q.blend) j++;
      if (bound !== q.blend) { pass.setPipeline(this.pipelines[q.blend]); bound = q.blend; }
      pass.setBindGroup(1, (this.textures.get(q.texture) as { group: GPUBindGroup }).group);
      pass.draw(6, j - i, 0, i);
      i = j;
    }
  }
}
