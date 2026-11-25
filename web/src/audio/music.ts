/**
 * Ambient music: the original client's DirectMusic score (resource/music: music.mfb + .sgt segments + MP3-in-WAV
 * waves) played through WebAudio. See src/formats/music-mfb.ts and src/formats/dmsegment.ts for the files and
 * src/audio/music-plan.ts for the state machine.
 *
 * Playback model (what the data supports; docs/STAGE8-WORLD.md):
 *  - A theme is a chain of nodes, one segment each; the next segment starts at the current one's mtLength through the
 *    tempo map (sample-accurate `start(when)`), while its waves ring on (most waves are longer than their segment).
 *  - Each wave plays on its part's pchannel; each pchannel has a gain driven by the segments' CC 11 curves (amplitude
 *    (v/127)^2). Those curves are the score's own fades: combat intros duck the day/night/indoor pchannels 10/11/12,
 *    exits bring them back, the mission "TF" segments fade their layer out.
 *  - A theme change starts at the next measure of the playing segment (the next beat for combat, or the segment end
 *    when that is sooner); the old segment's unplayed waves are dropped, waves without DMUS_WAVEF_NOINVALIDATE are cut
 *    (30 ms), and on a change without a transition segment the old waves on pchannels the new segment does not
 *    curve fade out over `crossfade` seconds. When the playing node has a transition to the new theme (Combat ->
 *    area: e.g. RoboExit.sgt), that segment plays first and the theme starts at its end.
 *  - Decoded buffers sit in a byte-capped LRU (the playing and next segments are pinned); the next segment is decoded
 *    while the current one plays, and one Combat entry is decoded ahead so a fight starts on the beat.
 * The context starts suspended until a key, click or tap (browser autoplay rules).
 */
import { parseMusicMfb, MusicFile } from '../formats/music-mfb';
import { DM_PPQ, DmSegment, WAVEF_NOINVALIDATE, measureTicks, parseSegment, playableWaves, secondsToTicks, ticksToSeconds } from '../formats/dmsegment';
import { toPlayable } from '../formats/sound';
import { Envelope, MUSIC_DIR, MusicInputs, MusicSequencer, MusicStep, ccGain, curvePoints, targetTheme } from './music-plan';

export const MUSIC_STORAGE_KEY = 'mxo.audio.music';

export interface MusicEngineOptions {
  /** Seconds old waves take to fade on a change without a transition segment. */
  crossfade?: number;
  /** Seconds a new non-combat theme must stay asked for before the music follows (sector edges). */
  settle?: number;
  /** Seconds the combat theme holds after the fight ends. */
  combatRelease?: number;
  /** Decoded-buffer budget (bytes of PCM). */
  cacheBytes?: number;
  rand?: () => number;
  log?: (s: string) => void;
  storage?: Storage | null;
  /** Listen for the first key / click / tap to resume (default true). */
  unlockOnGesture?: boolean;
}

export interface MusicChange { at: number; ctxAt: number; from: string | null; to: string | null; via: string }
export interface MusicTimelineEntry { theme: string; node: number; segment: string; via: string; start: number; end: number; waves: { file: string; at: number; pchannel: number }[] }

interface Voice { src: AudioBufferSourceNode; gain: GainNode; wav: string; pchannel: number; start: number; end: number; flags: number; seg: number; stopped: boolean }
interface Planned { key: string; step: MusicStep; seg: DmSegment | null; ready: boolean; failed: boolean; boundary: number | null }
interface Playing { id: number; step: MusicStep; seg: DmSegment; start: number; end: number }

const AHEAD = 0.35, LEAD = 0.12;
type Reader = { readPath(path: string): Promise<Uint8Array> };

export class MusicEngine {
  readonly ctx: AudioContext | null;
  private bus: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private pch = new Map<number, { gain: GainNode; env: Envelope }>();
  private segs = new Map<string, Promise<DmSegment | null>>();
  private buffers = new Map<string, { p: Promise<AudioBuffer | null>; bytes: number; used: number }>();
  private voices = new Set<Voice>();
  private seq: MusicSequencer;
  private cur: Playing | null = null;
  private planned: Planned | null = null;
  private nextId = 1;
  private timer: ReturnType<typeof setInterval> | null = null;
  private inputs: MusicInputs = { scene: 'none' };
  private forced: Partial<MusicInputs> = {};
  private lastGroup: string | null = null;
  private combatUntil = 0;
  private shown: string | null = null;
  private pending: { theme: string | null; since: number } | null = null;
  private vol = 0.7;
  private mute = false;
  private offGesture: (() => void) | null = null;
  private readonly o: Required<Omit<MusicEngineOptions, 'log' | 'storage'>> & Pick<MusicEngineOptions, 'log' | 'storage'>;
  readonly changes: MusicChange[] = [];
  readonly timeline: MusicTimelineEntry[] = [];
  readonly stats = { segments: 0, waves: 0, decoded: 0, decodeFailures: 0, failed: [] as string[], evicted: 0, late: 0, cachedBytes: 0 };

  private constructor(private store: Reader, readonly mfb: MusicFile, o: MusicEngineOptions) {
    this.o = { crossfade: 3, settle: 1.5, combatRelease: 3, cacheBytes: 96 << 20, rand: Math.random, unlockOnGesture: true, ...o };
    this.seq = new MusicSequencer(mfb, this.o.rand);
    const AC = (globalThis as any).AudioContext ?? (globalThis as any).webkitAudioContext;
    this.ctx = AC ? new AC() as AudioContext : null;
    this.loadSettings();
    if (this.ctx) {
      this.bus = this.ctx.createGain();
      this.bus.gain.value = this.mute ? 0 : this.vol;
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.bus.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);
      if (this.o.unlockOnGesture && typeof window !== 'undefined') this.listenForGesture();
    }
    this.timer = setInterval(() => this.tick(), 100);
  }

  /** Reads music.mfb from the install (loose file under resource/music). */
  static async create(store: Reader, o: MusicEngineOptions = {}): Promise<MusicEngine> {
    const mfb = parseMusicMfb(await store.readPath(`${MUSIC_DIR}/music.mfb`));
    return new MusicEngine(store, mfb, o);
  }

  // ------------------------------------------------------------------ inputs and settings
  /** Game state (play.ts sets it each frame or on change). */
  set(i: Partial<MusicInputs>) { Object.assign(this.inputs, i); }
  /** Overrides for checks (e.g. { combat: true }, { night: true }, { group: 'DWes' }); pass undefined values to clear. */
  force(i: Partial<MusicInputs> | null) {
    if (!i) { this.forced = {}; return; }
    for (const [k, v] of Object.entries(i)) { if (v === undefined || v === null) delete (this.forced as any)[k]; else (this.forced as any)[k] = v; }
  }

  get volume(): number { return this.vol; }
  set volume(v: number) { this.vol = Math.max(0, Math.min(1, v)); this.applyVolume(); this.saveSettings(); }
  get muted(): boolean { return this.mute; }
  set muted(m: boolean) { this.mute = m; this.applyVolume(); this.saveSettings(); }
  private applyVolume() {
    if (!this.ctx || !this.bus) return;
    const t = this.ctx.currentTime;
    this.bus.gain.cancelScheduledValues(t);
    this.bus.gain.setValueAtTime(this.bus.gain.value, t);
    this.bus.gain.linearRampToValueAtTime(this.mute ? 0 : this.vol, t + 0.05);
  }
  private loadSettings() {
    try {
      const s = this.o.storage === undefined ? globalThis.localStorage : this.o.storage;
      const j = s ? JSON.parse(s.getItem(MUSIC_STORAGE_KEY) ?? 'null') : null;
      if (j && typeof j.volume === 'number') this.vol = Math.max(0, Math.min(1, j.volume));
      if (j && typeof j.muted === 'boolean') this.mute = j.muted;
    } catch { /* no storage */ }
  }
  private saveSettings() {
    try {
      const s = this.o.storage === undefined ? globalThis.localStorage : this.o.storage;
      s?.setItem(MUSIC_STORAGE_KEY, JSON.stringify({ volume: +this.vol.toFixed(3), muted: this.mute }));
    } catch { /* no storage */ }
  }

  get contextState(): string { return this.ctx?.state ?? 'unavailable'; }
  resume(): Promise<void> { return this.ctx && this.ctx.state === 'suspended' ? this.ctx.resume() : Promise.resolve(); }
  private listenForGesture() {
    const on = () => { void this.resume().then(() => { if (this.ctx?.state === 'running') off(); }); };
    const evs = ['pointerdown', 'keydown', 'touchend', 'mousedown'];
    const off = () => { for (const e of evs) window.removeEventListener(e, on, true); this.offGesture = null; };
    for (const e of evs) window.addEventListener(e, on, true);
    this.offGesture = off;
  }

  // ------------------------------------------------------------------ checks
  /** RMS of the music bus now (0 when silent or suspended). */
  level(): number {
    if (!this.analyser) return 0;
    const a = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(a);
    let s = 0;
    for (const x of a) s += x * x;
    return Math.sqrt(s / a.length);
  }

  state() {
    const c = this.cur;
    const now = this.ctx?.currentTime ?? 0;
    const live = [...this.voices].filter((v) => !v.stopped && v.start <= now && v.end > now);
    return {
      group: this.forced.group ?? this.lastGroup, theme: this.seq.theme, target: this.shown, node: c?.step.node ?? null, segment: c?.step.segment ?? null,
      kind: c?.step.kind ?? null, wavs: c ? playableWaves(c.seg).map((w) => w.file) : [],
      playing: this.ctx?.state === 'running' && live.length > 0, voices: live.map((v) => ({ wav: v.wav, pchannel: v.pchannel, gain: +v.gain.gain.value.toFixed(3) })),
      contextState: this.contextState, volume: this.vol, muted: this.mute, now: +now.toFixed(3),
      segmentStart: c ? +c.start.toFixed(3) : null, segmentEnd: c ? +c.end.toFixed(3) : null,
      planned: this.planned ? { segment: this.planned.step.segment, theme: this.planned.step.theme, via: this.planned.step.via, ready: this.planned.ready, boundary: this.planned.boundary } : null,
      pchannels: Object.fromEntries([...this.pch].map(([k, p]) => [k, +p.gain.gain.value.toFixed(3)])),
      inputs: { ...this.inputs, ...this.forced }, forced: { ...this.forced },
      changes: this.changes.slice(-20), decodeFailures: this.stats.decodeFailures, stats: { ...this.stats, failed: this.stats.failed.slice(-10), cachedBuffers: this.buffers.size },
    };
  }

  // ------------------------------------------------------------------ loading
  private segment(name: string): Promise<DmSegment | null> {
    let p = this.segs.get(name.toLowerCase());
    if (!p) {
      p = this.store.readPath(`${MUSIC_DIR}/${name}`).then(parseSegment).catch((e) => { this.fail(name, e); return null; });
      this.segs.set(name.toLowerCase(), p);
    }
    return p;
  }
  private fail(name: string, e: unknown) {
    this.stats.decodeFailures++; this.stats.failed.push(`${name}: ${(e as Error)?.message ?? e}`);
    this.o.log?.(`music: ${name}: ${(e as Error)?.message ?? e}`);
  }
  private buffer(file: string): Promise<AudioBuffer | null> {
    const key = file.toLowerCase();
    const hit = this.buffers.get(key);
    if (hit) { hit.used = performance.now(); return hit.p; }
    const ent = { p: null as unknown as Promise<AudioBuffer | null>, bytes: 0, used: performance.now() };
    ent.p = (async () => {
      if (!this.ctx) return null;
      const play = toPlayable(await this.store.readPath(`${MUSIC_DIR}/${file}`));
      const b = play.bytes;
      const buf = await this.ctx.decodeAudioData(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
      ent.bytes = buf.length * buf.numberOfChannels * 4;
      this.stats.decoded++;
      this.evict();
      return buf;
    })().catch((e) => { this.fail(file, e); this.buffers.delete(key); return null; });
    this.buffers.set(key, ent);
    return ent.p;
  }
  private pinned(): Set<string> {
    const s = new Set<string>();
    const add = (seg: DmSegment | null | undefined) => { if (seg) for (const w of playableWaves(seg)) s.add(w.file.toLowerCase()); };
    add(this.cur?.seg); add(this.planned?.seg);
    for (const v of this.voices) if (!v.stopped) s.add(v.wav.toLowerCase());
    if (this.standby) add(this.standby.seg);
    return s;
  }
  private evict() {
    let total = 0;
    for (const e of this.buffers.values()) total += e.bytes;
    if (total > this.o.cacheBytes) {
      const pin = this.pinned();
      for (const [k, e] of [...this.buffers].sort((a, b) => a[1].used - b[1].used)) {
        if (total <= this.o.cacheBytes) break;
        if (pin.has(k) || !e.bytes) continue;
        this.buffers.delete(k); total -= e.bytes; this.stats.evicted++;
      }
    }
    this.stats.cachedBytes = total;
  }
  /** Parse a step's segment and decode its waves; resolves when all are ready. */
  private prepare(pl: Planned) {
    void this.segment(pl.step.segment).then(async (seg) => {
      if (!seg) { pl.failed = true; return; }
      pl.seg = seg;
      await Promise.all(playableWaves(seg).map((w) => this.buffer(w.file)));
      pl.ready = true;
    });
  }

  /** One Combat entry decoded ahead (preselected in the sequencer), so a fight starts on the next beat. */
  private standby: { theme: string; seg: DmSegment | null } | null = null;
  private prepareStandby(group: string | null) {
    const g = group ? this.mfb.groups.get(group) : undefined;
    const theme = g?.combat;
    if (!theme || this.standby?.theme === theme || this.seq.theme === theme) return;
    const node = this.seq.preselect(theme);
    const seg = node !== null ? this.seq.node(theme, node)?.segments[0] : undefined;
    if (!seg) return;
    const sb = { theme, seg: null as DmSegment | null };
    this.standby = sb;
    void this.segment(seg).then((s) => { sb.seg = s; if (s) for (const w of playableWaves(s)) void this.buffer(w.file); });
  }

  // ------------------------------------------------------------------ the scheduler
  private target(): string | null {
    const i = { ...this.inputs, ...this.forced };
    const wall = performance.now();
    if (i.combat) this.combatUntil = wall + this.o.combatRelease * 1000;
    if (i.group) this.lastGroup = i.group;
    if (i.scene !== 'world') { if (i.scene === 'none' || i.scene === 'character') this.lastGroup = i.group || null; }
    const combat = !!i.combat || wall < this.combatUntil;
    const want = targetTheme(this.mfb, { ...i, group: i.group || this.lastGroup, combat });
    if (want === this.shown) { this.pending = null; return want; }
    // Immediate: into combat, out of silence, scene changes. Otherwise the new theme must stay asked for a moment.
    const g = this.lastGroup ? this.mfb.groups.get(this.lastGroup) : undefined;
    const immediate = !this.shown || !want || want === g?.combat || i.scene !== 'world';
    if (!immediate) {
      if (!this.pending || this.pending.theme !== want) { this.pending = { theme: want, since: wall }; return this.shown; }
      if (wall - this.pending.since < this.o.settle * 1000) return this.shown;
    }
    this.pending = null;
    this.shown = want;
    return want;
  }

  /** Runs every 100 ms (also callable from a frame loop). */
  tick() {
    const ctx = this.ctx;
    if (!ctx || !this.bus) return;
    const now = ctx.currentTime;
    const target = this.target();
    for (const p of this.pch.values()) p.env.trim(now - 1);
    if (target === null) {
      if (this.cur || this.planned) this.stopAll(now, 1.5, 'stop');
      return;
    }
    if (!this.planned || this.planned.key !== target) {
      const step = this.seq.next(target);
      if (!step) return;
      this.planned = { key: target, step, seg: null, ready: false, failed: false, boundary: null };
      this.prepare(this.planned);
    }
    const pl = this.planned;
    if (pl.failed) { this.planned = null; this.skipFailed(pl.step); return; }
    if (!pl.seg) return;
    const c = this.cur;
    if (pl.boundary === null || (!pl.ready && pl.boundary < now + AHEAD)) pl.boundary = this.boundaryFor(pl.step, now);
    if (!pl.ready) return;
    if (c && now + AHEAD < pl.boundary) return;
    let at = Math.max(pl.boundary, now + 0.03);
    if (c && at > pl.boundary + 0.02 && pl.step.via === 'next') this.stats.late++;
    this.commit(pl, at);
  }

  /** When a step may start: the segment end for the graph's own chaining, else the next measure (beat for combat). */
  private boundaryFor(step: MusicStep, now: number): number {
    const c = this.cur;
    if (!c) return now + 0.05;
    if (step.via === 'next' || step.via === 'after-transition') return c.end;
    const g = this.lastGroup ? this.mfb.groups.get(this.lastGroup) : undefined;
    const toCombat = step.kind === 'node' && step.theme === g?.combat;
    const from = Math.max(now + LEAD, c.start);
    const grid = (unit: number) => {
      const tick = secondsToTicks(c.seg, from - c.start);
      return c.start + ticksToSeconds(c.seg, Math.ceil(tick / unit - 1e-6) * unit);
    };
    let t = grid(toCombat ? DM_PPQ : measureTicks(c.seg));
    if (t - now > 4) t = grid(DM_PPQ);
    return Math.min(t, Math.max(c.end, now + LEAD));
  }

  private skipFailed(step: MusicStep) {
    // A segment that will not load: pretend it played (so the graph moves on) without sound.
    this.seq.current = step;
  }

  private channel(n: number) {
    let p = this.pch.get(n);
    if (!p) {
      const gain = this.ctx!.createGain();
      gain.gain.value = 1;
      gain.connect(this.bus!);
      p = { gain, env: new Envelope(1) };
      this.pch.set(n, p);
    }
    return p;
  }

  private commit(pl: Planned, at: number) {
    const ctx = this.ctx!;
    const seg = pl.seg!, step = pl.step;
    const fromTheme = this.seq.theme;
    const change = step.via === 'cut' || step.via === 'transition' || step.via === 'start';
    const curved = new Set(seg.curves.map((c) => c.pchannel));
    const waves = playableWaves(seg);
    if (change) {
      for (const v of this.voices) {
        if (v.stopped || v.end <= at) continue;
        if (v.start >= at) { this.stopVoice(v, at, 0); continue; }
        if (!(v.flags & WAVEF_NOINVALIDATE)) { this.stopVoice(v, at, 0.03); continue; }
        if (step.via === 'cut' && !curved.has(v.pchannel)) this.stopVoice(v, at, this.o.crossfade);
      }
      // The old segment's curves after `at` no longer apply.
      for (const [, p] of this.pch) {
        const val = p.env.cut(at);
        cancelHold(p.gain.gain, at, val);
      }
      if (step.via === 'cut' || step.via === 'start') {
        // A channel left ducked (e.g. by a combat intro) that the new waves need and no new curve restores.
        for (const w of waves) {
          const p = this.channel(w.pchannel);
          if (!curved.has(w.pchannel) && p.env.valueAt(at) < 0.999) { p.env.ramp(at + 0.05, 1); p.gain.gain.linearRampToValueAtTime(1, at + 0.05); }
        }
      }
    }
    // Curves (CC 11 / CC 7 expression), per pchannel in time order.
    for (const c of [...seg.curves].sort((a, b) => a.start - b.start)) {
      if (c.type !== 4 || (c.cc !== 11 && c.cc !== 7)) continue;
      const t0 = at + ticksToSeconds(seg, c.start);
      const t1 = at + ticksToSeconds(seg, c.start + Math.max(0, c.duration));
      const p = this.channel(c.pchannel);
      const pts = curvePoints(c, t1 - t0);
      p.env.cut(t0);
      cancelHold(p.gain.gain, t0, p.env.valueAt(t0));
      p.env.set(t0, pts[0][1]); p.gain.gain.setValueAtTime(pts[0][1], t0);
      for (const [dt, v] of pts.slice(1)) { p.env.ramp(t0 + dt, v); p.gain.gain.linearRampToValueAtTime(v, t0 + dt); }
    }
    const id = this.nextId++;
    const entry: MusicTimelineEntry = { theme: step.theme, node: step.node, segment: step.segment, via: step.via, start: +at.toFixed(3), end: 0, waves: [] };
    for (const w of waves) {
      const ent = this.buffers.get(w.file.toLowerCase());
      void ent?.p.then((buf) => {
        if (!buf || this.cur?.id !== id && !this.voicesOf(id)) return;
        this.startVoice(buf, w.file, w.pchannel, w.flags, at + ticksToSeconds(seg, w.time), id);
      });
      entry.waves.push({ file: w.file, at: +(at + ticksToSeconds(seg, w.time)).toFixed(3), pchannel: w.pchannel });
      if (ent) ent.used = performance.now();
    }
    const end = at + ticksToSeconds(seg, seg.length);
    entry.end = +end.toFixed(3);
    this.timeline.push(entry);
    if (this.timeline.length > 40) this.timeline.shift();
    this.cur = { id, step, seg, start: at, end };
    this.seq.commit(step);
    this.planned = null;
    this.stats.segments++;
    const toTheme = this.seq.theme;
    if (change || toTheme !== fromTheme) {
      this.changes.push({ at: Math.round(performance.now()), ctxAt: +at.toFixed(3), from: fromTheme, to: toTheme, via: step.via === 'transition' ? `transition ${step.segment}` : step.via === 'cut' ? (fromTheme ? 'crossfade' : 'start') : step.via });
      if (this.changes.length > 100) this.changes.shift();
      this.o.log?.(`music: ${fromTheme ?? '-'} -> ${toTheme} (${this.changes[this.changes.length - 1].via}) ${step.segment}`);
    }
    if (step.kind === 'node' && this.standby?.theme === step.theme) this.standby = null;
    this.prepareStandby(this.lastGroup);
  }

  /** Waves of commit `id` are still wanted when no newer cut dropped them (the buffers are ready at commit time). */
  private voicesOf(_id: number) { return true; }

  private startVoice(buf: AudioBuffer, wav: string, pchannel: number, flags: number, when: number, seg: number) {
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    if (when + buf.duration <= now) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const gain = ctx.createGain();
    gain.gain.value = 1;
    src.connect(gain); gain.connect(this.channel(pchannel).gain);
    const v: Voice = { src, gain, wav, pchannel, start: when, end: when + buf.duration, flags, seg, stopped: false };
    if (when >= now) src.start(when); else src.start(now, now - when);
    src.onended = () => { v.stopped = true; this.voices.delete(v); try { gain.disconnect(); } catch { /* gone */ } };
    this.voices.add(v);
    this.stats.waves++;
  }

  private stopVoice(v: Voice, at: number, fade: number) {
    const ctx = this.ctx!;
    const t = Math.max(at, ctx.currentTime);
    try {
      if (v.start >= t || fade <= 0) { v.src.stop(t); }
      else {
        cancelHold(v.gain.gain, t, v.gain.gain.value);
        v.gain.gain.linearRampToValueAtTime(0, t + fade);
        v.src.stop(t + fade + 0.02);
      }
    } catch { /* already stopped */ }
    v.end = Math.min(v.end, t + fade);
    if (fade <= 0 || v.start >= t) v.stopped = true;
  }

  /** Fade everything out (world unload, silence). */
  stopAll(now = this.ctx?.currentTime ?? 0, fade = 1.5, via = 'stop') {
    for (const v of this.voices) if (!v.stopped) this.stopVoice(v, now, fade);
    if (this.cur) {
      this.changes.push({ at: Math.round(performance.now()), ctxAt: +now.toFixed(3), from: this.seq.theme, to: null, via });
      this.o.log?.(`music: ${this.seq.theme} -> silence`);
    }
    this.cur = null; this.planned = null; this.seq.current = null; this.standby = null;
    this.seq.preselected.clear();
    for (const p of this.pch.values()) { p.env = new Envelope(1); cancelHold(p.gain.gain, now + fade, 1); }
  }

  dispose() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.offGesture?.();
    for (const v of this.voices) { try { v.src.stop(); } catch { /* */ } }
    this.voices.clear(); this.buffers.clear();
    void this.ctx?.close();
  }
}

/** Hold an AudioParam at `v` from `t` on (dropping later automation). */
function cancelHold(p: AudioParam, t: number, v: number) {
  const a = p as AudioParam & { cancelAndHoldAtTime?: (t: number) => AudioParam };
  if (a.cancelAndHoldAtTime) a.cancelAndHoldAtTime(t); else p.cancelScheduledValues(t);
  p.setValueAtTime(v, t);
}

/** A small settings block (volume slider + mute) for the options panel. */
export function buildMusicSettings(engine: Pick<MusicEngine, 'volume' | 'muted'>, doc: Document = document): HTMLElement {
  const box = doc.createElement('div');
  box.className = 'mxo-music-settings';
  box.style.cssText = 'display:flex;align-items:center;gap:8px;font:12px sans-serif';
  const label = doc.createElement('label');
  label.textContent = 'Music';
  const slider = doc.createElement('input');
  slider.type = 'range'; slider.min = '0'; slider.max = '100'; slider.step = '1';
  slider.value = String(Math.round(engine.volume * 100));
  slider.setAttribute('aria-label', 'Music volume');
  const pct = doc.createElement('span');
  pct.textContent = `${slider.value}%`;
  const muteLabel = doc.createElement('label');
  const mute = doc.createElement('input');
  mute.type = 'checkbox'; mute.checked = engine.muted;
  muteLabel.append(mute, doc.createTextNode(' Mute'));
  slider.addEventListener('input', () => { engine.volume = Number(slider.value) / 100; pct.textContent = `${slider.value}%`; });
  mute.addEventListener('change', () => { engine.muted = mute.checked; });
  box.append(label, slider, pct, muteLabel);
  return box;
}

void ccGain;
