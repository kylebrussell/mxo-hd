/**
 * Effect sounds through WebAudio: the Sound keys (type 9) of fx_packed.fxb effects, as docs/STAGE6.md section 4
 * recommends. One AudioContext; AudioBuffers cached by .wav rid (AssetStore.read -> sound.toPlayable ->
 * decodeAudioData). For each Sound key of an effect:
 *   - start at the key's start time; skip it when a random draw is above p12 (play chance, V);
 *   - one random variant of p1 (p2 instead for the local player when non-empty, V/I);
 *   - playbackRate = p6 + rand[p14, p15] (I: pitch), gain = max(0, p7 + rand[p16, p17]) (I: volume);
 *   - mode 1/3: a PannerNode at the owner (refDistance p4, maxDistance p5, cm = world units; I), else plain stereo;
 *   - p9 > 0 loops (I), stopped at the key's end.
 * The listener follows the camera (`setListener`). Without a user gesture the context stays suspended; sounds are still
 * decoded and scheduled (and counted), they just aren't heard until `resume()`.
 */
import type { AssetStore } from '../assets';
import type { FxLibrary } from '../combat/fxlib';
import type { AudioSink, EntityId, Vec3 } from '../combat/types';
import { FxSoundKey, decodeSoundKey, evalFloat } from '../formats/fxb';
import { toPlayable } from '../formats/sound';

export interface PlannedSound { at: number; end: number; wav: number; rate: number; gain: number; positional: boolean; loop: boolean; inner: number; outer: number }

/** The sounds one play of an effect makes (pure: `rand` is injectable for tests). */
export function planSounds(lib: Pick<FxLibrary, 'effect'>, fxId: number, o: { local?: boolean; rand?: () => number } = {}): PlannedSound[] {
  const fx = lib.effect(fxId);
  if (!fx) return [];
  const rand = o.rand ?? Math.random;
  const out: PlannedSound[] = [];
  for (const k of fx.keys) {
    const s: FxSoundKey | undefined = decodeSoundKey(k);
    if (!s) continue;
    const chance = s.chance ? evalFloat(s.chance, 0) : 1;
    if (rand() > chance) continue;
    const list = o.local && s.altSounds.length ? s.altSounds : s.sounds;
    if (!list.length) continue;
    const wav = list[Math.min(list.length - 1, Math.floor(rand() * list.length))];
    const lerp = (r: [number, number]) => r[0] + (r[1] - r[0]) * rand();
    const pitchBase = o.local && !s.altSounds.length && s.p13 ? evalFloat(s.p13, 0) : s.pitch ? evalFloat(s.pitch, 0) : 1;
    const rate = Math.min(4, Math.max(0.25, (pitchBase || 1) + lerp(s.pitchRandom)));
    const gain = Math.max(0, (s.volume ? evalFloat(s.volume, 0) : 1) + lerp(s.volumeRandom));
    out.push({
      at: k.start, end: k.end, wav, rate, gain, positional: s.mode === 1 || s.mode === 3, loop: s.loop,
      inner: s.innerRadius ? evalFloat(s.innerRadius, 0) : 300, outer: s.outerRadius ? evalFloat(s.outerRadius, 0) : 3000,
    });
  }
  return out;
}

export interface CombatAudioOptions {
  /** World position of an entity (where its sounds come from), e.g. its chest. */
  positionOf?: (entity: EntityId) => Vec3 | undefined;
  /** The local player's entity (alternate sound lists, V/I). */
  selfEntity?: EntityId;
  /** Master gain (0..1). */
  volume?: number;
}

export class CombatAudio implements AudioSink {
  readonly ctx: AudioContext | null;
  private master: GainNode | null;
  private buffers = new Map<number, Promise<AudioBuffer | null>>();
  /** The listener pose last written (position, forward). */
  private listenerAt: number[] | null = null;
  readonly stats = { requested: 0, scheduled: 0, started: 0, decoded: 0, failed: 0, noSound: 0 };
  /** Recent plays (effect name, wav rid, when) for checks. */
  readonly recent: { fx: number; wav: number; at: number; entity?: EntityId }[] = [];

  constructor(private store: AssetStore, private lib: FxLibrary, private o: CombatAudioOptions = {}) {
    const AC = (globalThis as any).AudioContext ?? (globalThis as any).webkitAudioContext;
    this.ctx = AC ? new AC() as AudioContext : null;
    this.master = this.ctx ? this.ctx.createGain() : null;
    if (this.ctx && this.master) { this.master.gain.value = o.volume ?? 0.8; this.master.connect(this.ctx.destination); }
  }

  get state(): string { return this.ctx?.state ?? 'unavailable'; }
  resume(): Promise<void> { return this.ctx?.resume() ?? Promise.resolve(); }
  set volume(v: number) { if (this.master) this.master.gain.value = v; }

  /** Camera position and orientation (forward, up) for 3D sounds. */
  setListener(pos: Vec3, forward: Vec3, up: Vec3 = [0, 1, 0]) {
    const l = this.ctx?.listener as any;
    if (!l) return;
    // docs/PERF.md: each AudioParam write crosses to the audio thread (Chrome: ~0.1 ms apiece, 9 a frame was the top
    // self time of a run). Write only when the camera moved or turned enough to hear, and not while suspended.
    if (this.ctx!.state !== 'running') { this.listenerAt = null; return; }
    const k = this.listenerAt;
    if (k && Math.abs(k[0] - pos[0]) + Math.abs(k[1] - pos[1]) + Math.abs(k[2] - pos[2]) < 2 &&
        Math.abs(k[3] - forward[0]) + Math.abs(k[4] - forward[1]) + Math.abs(k[5] - forward[2]) < 0.01) return;
    this.listenerAt = [pos[0], pos[1], pos[2], forward[0], forward[1], forward[2]];
    if (l.positionX) {
      l.positionX.value = pos[0]; l.positionY.value = pos[1]; l.positionZ.value = pos[2];
      l.forwardX.value = forward[0]; l.forwardY.value = forward[1]; l.forwardZ.value = forward[2];
      l.upX.value = up[0]; l.upY.value = up[1]; l.upZ.value = up[2];
    } else { l.setPosition?.(...pos); l.setOrientation?.(...forward, ...up); }
  }

  private buffer(rid: number): Promise<AudioBuffer | null> {
    let p = this.buffers.get(rid);
    if (!p) {
      p = (async () => {
        if (!this.ctx || !this.store.has(rid)) return null;
        const playable = toPlayable(await this.store.read(rid));
        const bytes = playable.bytes;
        const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        const buf = await this.ctx.decodeAudioData(ab);
        this.stats.decoded++;
        return buf;
      })().catch(() => { this.stats.failed++; return null; });
      this.buffers.set(rid, p);
    }
    return p;
  }

  /** Decode an effect's sounds ahead of time. */
  preload(fxId: number) { for (const s of planSounds(this.lib, fxId)) void this.buffer(s.wav); }

  playFx(fxId: number, at: { entity?: EntityId; position?: Vec3 }): void {
    this.stats.requested++;
    const plan = planSounds(this.lib, fxId, { local: at.entity !== undefined && at.entity === this.o.selfEntity });
    if (!plan.length) { this.stats.noSound++; return; }
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const t0 = ctx.currentTime;
    for (const s of plan) {
      this.stats.scheduled++;
      this.recent.push({ fx: fxId, wav: s.wav, at: performance.now(), entity: at.entity });
      if (this.recent.length > 200) this.recent.shift();
      void this.buffer(s.wav).then((buf) => {
        if (!buf) return;
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.playbackRate.value = s.rate;
        src.loop = s.loop;
        const g = ctx.createGain();
        g.gain.value = s.gain;
        src.connect(g);
        const pos = at.position ?? (at.entity !== undefined ? this.o.positionOf?.(at.entity) : undefined);
        if (s.positional && pos) {
          const p = ctx.createPanner();
          p.panningModel = 'HRTF'; p.distanceModel = 'inverse';
          p.refDistance = Math.max(1, s.inner); p.maxDistance = Math.max(p.refDistance + 1, s.outer); p.rolloffFactor = 1;
          if ((p as any).positionX) { p.positionX.value = pos[0]; p.positionY.value = pos[1]; p.positionZ.value = pos[2]; } else (p as any).setPosition(...pos);
          g.connect(p); p.connect(this.master!);
        } else g.connect(this.master!);
        const when = Math.max(ctx.currentTime, t0 + s.at);
        src.start(when);
        if (s.loop) src.stop(when + Math.max(0.05, s.end - s.at));
        this.stats.started++;
      });
    }
  }
}
