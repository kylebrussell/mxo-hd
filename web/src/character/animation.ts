import { Ana, AnaEvent } from '../formats/ana';
import { slerp } from './math';
import { Rig } from './rig';

/**
 * A clip bound to a rig: each .ana track is matched to a rig bone by name (case-insensitive), and its position keys
 * are retargeted to the rig's proportions. Clips authored on the shared skeleton (pre_production) add the bone's
 * retarget offset from the .ska; clips authored on the rig's own skeleton are used as-is; otherwise translations
 * stay at the rig's bind pose except on the root ("translation") bone.
 */
export interface BoundTrack {
  bone: number;
  posTimes: Float32Array;
  pos: Float32Array; // already retargeted
  rotTimes: Float32Array;
  rot: Float32Array;
}
export interface Clip {
  name: string;
  duration: number;
  tracks: BoundTrack[];
  events: AnaEvent[];
  /** Ground speed of the clip's root motion (units/s), or of its foot travel when it has none. */
  naturalSpeed: number;
  /** Root (first bone) displacement over the clip, removed from the keys so the clip plays in place. */
  rootMotion: [number, number, number];
}

/**
 * keepRootMotion=false (default): the root bone's horizontal travel (walk/run cycles move it forward ~2 m per cycle)
 * is removed linearly over the clip, so locomotion plays in place and the entity's own movement carries it.
 */
export function bindClip(name: string, ana: Ana, rig: Rig, keepRootMotion = false): Clip {
  const rootMotion: [number, number, number] = [0, 0, 0];
  const tracks: BoundTrack[] = [];
  for (const t of ana.tracks) {
    const bone = rig.find(t.name);
    if (bone < 0 || bone >= rig.bodyCount) continue;
    const rb = rig.bones[bone];
    const off = rb.retarget.get(ana.skeleton);
    let pos = t.pos;
    let posTimes = t.posTimes;
    if (off) {
      pos = new Float32Array(t.pos.length);
      for (let k = 0; k < pos.length; k += 3) { pos[k] = t.pos[k] + off[0]; pos[k + 1] = t.pos[k + 1] + off[1]; pos[k + 2] = t.pos[k + 2] + off[2]; }
    } else if (ana.skeleton !== rb.skeleton && rb.name.toLowerCase() !== 'translation') {
      pos = new Float32Array(0); posTimes = new Float32Array(0);
    }
    if (rb.parent < 0 && pos.length >= 6) {
      const n = pos.length / 3, dur = Math.max(posTimes[n - 1], 1e-3);
      const d = [pos[(n - 1) * 3] - pos[0], pos[(n - 1) * 3 + 1] - pos[1], pos[(n - 1) * 3 + 2] - pos[2]];
      rootMotion[0] = d[0]; rootMotion[1] = d[1]; rootMotion[2] = d[2];
      if (!keepRootMotion && Math.hypot(d[0], d[2]) > 1) {
        pos = new Float32Array(pos);
        for (let k = 0; k < n; k++) { const f = posTimes[k] / dur; pos[k * 3] -= d[0] * f; pos[k * 3 + 2] -= d[2] * f; }
      }
    }
    tracks.push({ bone, posTimes, pos, rotTimes: t.rotTimes, rot: t.rot });
  }
  const duration = Math.max(ana.duration, 1e-3);
  const clip: Clip = { name, duration, tracks, events: ana.events, naturalSpeed: 0, rootMotion };
  const horiz = Math.hypot(rootMotion[0], rootMotion[2]);
  clip.naturalSpeed = horiz > 1 ? horiz / duration : estimateSpeed(clip, rig);
  return clip;
}

function findKey(times: Float32Array, t: number): number {
  let lo = 0, hi = times.length - 1;
  if (t <= times[0]) return 0;
  if (t >= times[hi]) return hi;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (times[m] <= t) lo = m; else hi = m; }
  return lo;
}

/** Sample a clip at time t (seconds, clamped to the clip) into local t/q arrays (only bones it drives). */
export function sampleClip(clip: Clip, time: number, outT: Float32Array, outQ: Float32Array, touched?: Uint8Array): void {
  for (const tr of clip.tracks) {
    const b = tr.bone;
    if (tr.posTimes.length) {
      const k = findKey(tr.posTimes, time);
      const k2 = Math.min(k + 1, tr.posTimes.length - 1);
      const span = tr.posTimes[k2] - tr.posTimes[k];
      const f = span > 0 ? Math.min(1, Math.max(0, (time - tr.posTimes[k]) / span)) : 0;
      for (let c = 0; c < 3; c++) outT[b * 3 + c] = tr.pos[k * 3 + c] + (tr.pos[k2 * 3 + c] - tr.pos[k * 3 + c]) * f;
    }
    if (tr.rotTimes.length) {
      const k = findKey(tr.rotTimes, time);
      const k2 = Math.min(k + 1, tr.rotTimes.length - 1);
      const span = tr.rotTimes[k2] - tr.rotTimes[k];
      const f = span > 0 ? Math.min(1, Math.max(0, (time - tr.rotTimes[k]) / span)) : 0;
      slerp(tr.rot, k * 4, tr.rot, k2 * 4, f, outQ, b * 4);
    }
    if (touched) touched[b] = 1;
  }
}

/** Some retargeted idle clips include the difference in hip height twice.
 * Correct only a buried standing pose, before blending, without editing the cached track. */
export function groundIdle(clip: Clip, rig: Rig, groundOffset: number): Clip {
  const left = rig.find('Left_foot'), right = rig.find('Right_foot');
  const root = clip.tracks.find(tr => rig.bones[tr.bone].parent < 0 && tr.pos.length);
  if (!root || left < 0 || right < 0) return clip;
  const { t, q } = rig.bindPose();
  const g = new Float32Array(rig.bones.length * 16);
  const sole = () => Math.min(g[left * 16 + 13], g[right * 16 + 13]);
  rig.globals(t, q, g);
  const bind = sole();
  sampleClip(clip, 0, t, q);
  rig.globals(t, q, g);
  const idle = sole();
  if (idle + groundOffset >= -5 || idle >= bind) return clip;
  const pos = root.pos.slice();
  for (let i = 1; i < pos.length; i += 3) pos[i] += bind - idle;
  return { ...clip, tracks: clip.tracks.map(tr => tr === root ? { ...tr, pos } : tr) };
}

/** Ground speed of a walk/run cycle: the foot's fore-aft travel per step, two steps per cycle. */
function estimateSpeed(clip: Clip, rig: Rig): number {
  const foot = rig.find('Left_foot');
  if (foot < 0) return 0;
  const { t, q } = rig.bindPose();
  let lo = Infinity, hi = -Infinity;
  const g = new Float32Array(rig.bones.length * 16);
  for (let i = 0; i <= 16; i++) {
    sampleClip(clip, (clip.duration * i) / 16, t, q);
    rig.globals(t, q, g);
    const z = g[foot * 16 + 14];
    lo = Math.min(lo, z); hi = Math.max(hi, z);
  }
  const range = hi - lo;
  return range > 5 ? (2 * range) / clip.duration : 0;
}

export interface PlayOptions {
  loop?: boolean;
  /** Cross-fade time in seconds from whatever is playing. */
  fade?: number;
  speed?: number;
  /** Restart even if this clip is already the current one. */
  restart?: boolean;
  /** Called once when a non-looping clip reaches its end. */
  onEnd?: () => void;
  /** Start this far into the clip (seconds): late starts. Events before it don't fire. */
  startAt?: number;
  /** The clip's `.ana` events (footsteps, `mc hit_mf`, `wc weapon_fire`, ...) as playback crosses their times. */
  onEvent?: (e: AnaEvent) => void;
}

interface Layer { clip: Clip; time: number; speed: number; loop: boolean; weight: number; target: number; fadeRate: number; onEnd?: () => void; ended: boolean; onEvent?: (e: AnaEvent) => void }

/** Events with time in (from, to], for a clip advanced from `from` to `to` (looping clips wrap). */
export function crossedEvents(events: AnaEvent[], from: number, to: number, duration: number, loop: boolean): AnaEvent[] {
  if (!events.length || to === from) return [];
  if (!loop || to > from) return events.filter((e) => e.time > from && e.time <= to);
  // wrapped past the end of a looping clip
  return [...events.filter((e) => e.time > from && e.time <= duration), ...events.filter((e) => e.time <= to)];
}

/**
 * Plays clips on a rig with cross-fades. The newest layer fades in while older ones fade out; the pose is the
 * normalised weighted blend (lerp for translations, sign-aligned nlerp for rotations). Bones no clip drives stay at
 * the bind pose.
 */
export class AnimationPlayer {
  private layers: Layer[] = [];
  /**
   * docs/PERF.md frame round 2: bumped by every evaluate(), so a consumer can tell the pose changed without comparing
   * the palette. A settled player (no clip, or one held at the end of a non-looping clip, or stopped at speed 0) skips
   * update() altogether: doors, booths and other still models no longer re-pose every frame.
   */
  poseVersion = 0;
  private settled = false;
  readonly localT: Float32Array;
  readonly localQ: Float32Array;
  readonly globals: Float32Array;
  readonly palette: Float32Array;
  private bindT: Float32Array;
  private bindQ: Float32Array;
  private tmpT: Float32Array;
  private tmpQ: Float32Array;
  private accT: Float32Array;
  private accQ: Float32Array;
  private accW: Float32Array;
  private touched: Uint8Array;

  constructor(readonly rig: Rig) {
    const n = rig.bones.length;
    const bind = rig.bindPose();
    this.bindT = bind.t; this.bindQ = bind.q;
    this.localT = new Float32Array(bind.t); this.localQ = new Float32Array(bind.q);
    this.tmpT = new Float32Array(n * 3); this.tmpQ = new Float32Array(n * 4);
    this.accT = new Float32Array(n * 3); this.accQ = new Float32Array(n * 4); this.accW = new Float32Array(n);
    this.touched = new Uint8Array(n);
    this.globals = new Float32Array(n * 16);
    this.palette = new Float32Array(n * 16);
    this.evaluate();
  }

  get current(): Clip | undefined { return this.layers[this.layers.length - 1]?.clip; }
  get currentTime(): number { return this.layers[this.layers.length - 1]?.time ?? 0; }
  get activeLayers(): { name: string; time: number; weight: number }[] { return this.layers.map((l) => ({ name: l.clip.name, time: l.time, weight: l.weight })); }

  play(clip: Clip, o: PlayOptions = {}): void {
    this.settled = false;
    const top = this.layers[this.layers.length - 1];
    const speed = o.speed ?? 1;
    if (top && top.clip === clip && !o.restart) { top.speed = speed; top.loop = o.loop ?? top.loop; return; }
    const fade = o.fade ?? 0.2;
    for (const l of this.layers) { l.target = 0; l.fadeRate = fade > 0 ? 1 / fade : Infinity; }
    const time = Math.max(0, Math.min(o.startAt ?? 0, clip.duration));
    const layer: Layer = { clip, time, speed, loop: o.loop ?? true, weight: fade > 0 && this.layers.length ? 0 : 1, target: 1, fadeRate: fade > 0 ? 1 / fade : Infinity, onEnd: o.onEnd, ended: false, onEvent: o.onEvent };
    this.layers.push(layer);
    // Events at time 0 fire when the clip starts (they would be skipped by the (from, to] window otherwise).
    if (layer.onEvent && time === 0) for (const e of clip.events) if (e.time === 0) layer.onEvent(e);
  }

  setSpeed(speed: number): void { const top = this.layers[this.layers.length - 1]; if (top) { top.speed = speed; this.settled = false; } }

  stop(): void { this.layers = []; this.evaluate(); this.settled = true; }

  /** Nothing left to play: update() won't change the pose until play(), setSpeed() or stop(). */
  get isSettled(): boolean { return this.settled; }

  update(dt: number): void {
    if (this.settled) return;
    for (const l of this.layers) {
      const from = l.time;
      l.time += dt * l.speed;
      if (l.loop) l.time = ((l.time % l.clip.duration) + l.clip.duration) % l.clip.duration;
      else if (l.time > l.clip.duration) l.time = l.clip.duration;
      // Only the layer that is fading in or holding fires events (an older, fading-out clip has been replaced).
      if (l.onEvent && l.target > 0 && !l.ended) for (const e of crossedEvents(l.clip.events, from, l.time, l.clip.duration, l.loop)) l.onEvent(e);
      if (!l.loop && l.time >= l.clip.duration) { l.time = l.clip.duration; if (!l.ended) { l.ended = true; l.onEnd?.(); } }
      // A cut (fadeRate Infinity) is immediate; 0 * Infinity would be NaN and poison the weights for good (a zero-dt frame).
      const step = l.fadeRate === Infinity ? Infinity : dt * l.fadeRate;
      l.weight = l.weight < l.target ? Math.min(l.target, l.weight + step) : Math.max(l.target, l.weight - step);
    }
    this.layers = this.layers.filter((l, i) => l.weight > 0 || l.target > 0 || i === this.layers.length - 1);
    this.evaluate();
    const only = this.layers.length === 1 ? this.layers[0] : undefined;
    this.settled = !this.layers.length
      || (!!only && only.weight === 1 && only.target === 1 && ((!only.loop && only.ended) || only.speed === 0));
  }

  private evaluate(): void {
    this.poseVersion++;
    const n = this.rig.bones.length;
    if (!this.layers.length) {
      this.localT.set(this.bindT); this.localQ.set(this.bindQ);
    } else {
      this.accT.fill(0); this.accQ.fill(0); this.accW.fill(0);
      for (const l of this.layers) {
        if (l.weight <= 0) continue;
        this.tmpT.set(this.bindT); this.tmpQ.set(this.bindQ);
        this.touched.fill(0);
        sampleClip(l.clip, l.time, this.tmpT, this.tmpQ);
        for (let b = 0; b < n; b++) {
          const w = l.weight;
          this.accW[b] += w;
          for (let c = 0; c < 3; c++) this.accT[b * 3 + c] += this.tmpT[b * 3 + c] * w;
          const d = this.accQ[b * 4] * this.tmpQ[b * 4] + this.accQ[b * 4 + 1] * this.tmpQ[b * 4 + 1] + this.accQ[b * 4 + 2] * this.tmpQ[b * 4 + 2] + this.accQ[b * 4 + 3] * this.tmpQ[b * 4 + 3];
          const s = d < 0 ? -w : w;
          for (let c = 0; c < 4; c++) this.accQ[b * 4 + c] += this.tmpQ[b * 4 + c] * s;
        }
      }
      for (let b = 0; b < n; b++) {
        const w = this.accW[b];
        if (w <= 0) { this.localT.set(this.bindT.subarray(b * 3, b * 3 + 3), b * 3); this.localQ.set(this.bindQ.subarray(b * 4, b * 4 + 4), b * 4); continue; }
        for (let c = 0; c < 3; c++) this.localT[b * 3 + c] = this.accT[b * 3 + c] / w;
        const qx = this.accQ[b * 4], qy = this.accQ[b * 4 + 1], qz = this.accQ[b * 4 + 2], qw = this.accQ[b * 4 + 3];
        const l = Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw) || 1; // docs/PERF.md "HUD round 3": not Math.hypot
        for (let c = 0; c < 4; c++) this.localQ[b * 4 + c] = this.accQ[b * 4 + c] / l;
      }
    }
    this.rig.globals(this.localT, this.localQ, this.globals);
    this.rig.palette(this.globals, this.palette);
  }
}

/** Idle / walk / run selection from a movement speed (units per second, 1 unit ~ 1 cm). */
export interface LocomotionClips { idle: Clip; walk?: Clip; run?: Clip }
export class Locomotion {
  /** Speeds above which walk and run take over (units/s). */
  walkFrom = 20;
  runFrom = 380;
  state: 'idle' | 'walk' | 'run' = 'idle';
  constructor(private player: AnimationPlayer, private clips: LocomotionClips) { player.play(clips.idle, { fade: 0 }); }

  setSpeed(speed: number): void {
    const s = Math.abs(speed);
    const want: Locomotion['state'] = s < this.walkFrom || !this.clips.walk ? 'idle' : s >= this.runFrom && this.clips.run ? 'run' : 'walk';
    const clip = want === 'idle' ? this.clips.idle : want === 'walk' ? this.clips.walk! : this.clips.run!;
    const natural = clip.naturalSpeed || (want === 'walk' ? 180 : want === 'run' ? 600 : 0);
    const rate = want === 'idle' ? 1 : Math.min(2, Math.max(0.5, s / natural));
    if (want !== this.state || this.player.current !== clip) this.player.play(clip, { loop: true, fade: 0.25, speed: rate });
    else this.player.setSpeed(rate);
    this.state = want;
  }
}
