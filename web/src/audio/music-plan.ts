/**
 * The music state machine, without WebAudio (unit-tested in tests/music.test.ts): which theme the game state asks
 * for, how the music.mfb graph moves from one segment to the next, and the CC 11 expression envelopes.
 */
import type { MusicFile, MusicNode, MusicTheme } from '../formats/music-mfb';
import { CURVE_SHAPE, DmCurve } from '../formats/dmsegment';

/** Loose files, relative to the MxO folder (not in rezmap.ltb). */
export const MUSIC_DIR = 'resource/music';
export const THEME_CHARACTER = 'Character';
export const THEME_LOADING_AREA = 'Loading Area';

export type MusicScene = 'world' | 'character' | 'loadingArea' | 'none';
export interface MusicInputs {
  scene: MusicScene;
  /** The sector's Boundary/Info/Music Group code (e.g. "DRic"); null/'' keeps the last one. */
  group?: string | null;
  indoors?: boolean;
  night?: boolean;
  combat?: boolean;
}

/** The theme the game state asks for (null: silence). */
export function targetTheme(m: MusicFile, i: MusicInputs): string | null {
  if (i.scene === 'character') return m.themes.has(THEME_CHARACTER) ? THEME_CHARACTER : null;
  if (i.scene === 'loadingArea') return m.themes.has(THEME_LOADING_AREA) ? THEME_LOADING_AREA : null;
  if (i.scene !== 'world' || !i.group) return null;
  const g = m.groups.get(i.group);
  if (!g) return null;
  const t = i.combat ? g.combat : i.indoors ? g.indoor : i.night ? g.night : g.day;
  return m.themes.has(t) ? t : null;
}

/** Where a theme starts: one of its entry nodes (Combat lists 24, one per piece and intro: random), else its first. */
export function entryNode(t: MusicTheme, rand: () => number = Math.random): number {
  if (t.entries.length) return t.entries[Math.min(t.entries.length - 1, Math.floor(rand() * t.entries.length))];
  return t.nodes.has(1) ? 1 : t.order[0];
}

export type StepVia = 'start' | 'next' | 'transition' | 'cut' | 'after-transition';
/** One segment to play: a theme node, or a transition segment on the way to `to`. */
export interface MusicStep { kind: 'node' | 'transition'; theme: string; node: number; segment: string; via: StepVia; to?: string }

/**
 * The graph walk. `current` is the step now playing. `next(target)` is the step that follows it:
 *  - same theme: the node's `next`;
 *  - a transition step: the target theme's entry (the transition segment is the bridge);
 *  - another theme, and the current node has a transition to it: that transition segment (e.g. RoboExit.sgt);
 *  - otherwise a cut into the target's entry (the engine crossfades).
 */
export class MusicSequencer {
  current: MusicStep | null = null;
  /** Entry nodes chosen ahead (the engine decodes one ahead so a fight starts on the beat): theme -> node id. */
  readonly preselected = new Map<string, number>();
  constructor(readonly m: MusicFile, private rand: () => number = Math.random) {}

  /** Choose (once) the entry node the next entry into `theme` will use. */
  preselect(theme: string): number | null {
    const have = this.preselected.get(theme);
    if (have !== undefined) return have;
    const t = this.m.themes.get(theme);
    if (!t) return null;
    const id = entryNode(t, this.rand);
    this.preselected.set(theme, id);
    return id;
  }

  /** The engine started `step`: it is now the current one (a preselected entry is used up). */
  commit(step: MusicStep): void {
    this.current = step;
    if (step.kind === 'node' && step.via !== 'next') this.preselected.delete(step.theme);
  }

  node(theme: string, id: number): MusicNode | undefined { return this.m.themes.get(theme)?.nodes.get(id); }

  private enter(theme: string, via: StepVia): MusicStep | null {
    const t = this.m.themes.get(theme);
    if (!t) return null;
    const id = this.preselected.get(theme) ?? entryNode(t, this.rand);
    const n = t.nodes.get(id);
    return n && n.segments[0] ? { kind: 'node', theme, node: id, segment: n.segments[0], via } : null;
  }

  next(target: string | null): MusicStep | null {
    const c = this.current;
    if (!target) return null;
    if (!c) return this.enter(target, 'start');
    if (c.kind === 'transition') return this.enter(target, target === c.to ? 'after-transition' : 'cut');
    if (c.theme === target) {
      const n = this.node(c.theme, c.node);
      const nx = n && this.node(c.theme, n.next);
      if (nx && nx.segments[0]) return { kind: 'node', theme: c.theme, node: nx.id, segment: nx.segments[0], via: 'next' };
      return this.enter(target, 'next');
    }
    const tr = this.node(c.theme, c.node)?.transitions.find((x) => x.target === target);
    if (tr) return { kind: 'transition', theme: c.theme, node: c.node, segment: tr.segment, via: 'transition', to: target };
    return this.enter(target, 'cut');
  }

  /** The theme the music is in (a transition counts as its destination). */
  get theme(): string | null { return this.current ? this.current.kind === 'transition' ? this.current.to ?? null : this.current.theme : null; }
}

/** DirectMusic CC 7 / CC 11 attenuation: 40 log10(v / 127) dB, i.e. amplitude (v / 127)^2. */
export function ccGain(v: number): number { const x = Math.max(0, Math.min(127, v)) / 127; return x * x; }

/** A curve's CC value at fraction f (0..1) of its duration, for the DirectMusic shapes. */
export function curveValue(c: Pick<DmCurve, 'startValue' | 'endValue' | 'shape'>, f: number): number {
  const a = c.startValue, b = c.endValue;
  const x = Math.max(0, Math.min(1, f));
  let k: number;
  switch (c.shape) {
    case CURVE_SHAPE.INSTANT: k = 1; break;
    case CURVE_SHAPE.EXP: k = x * x; break;
    case CURVE_SHAPE.LOG: k = Math.sqrt(x); break;
    case CURVE_SHAPE.SINE: k = (1 - Math.cos(Math.PI * x)) / 2; break;
    default: k = x;
  }
  return a + (b - a) * k;
}

/** Points (seconds from the curve start, gain) to automate a curve with linear ramps. */
export function curvePoints(c: Pick<DmCurve, 'startValue' | 'endValue' | 'shape'>, seconds: number, steps = 12): [number, number][] {
  if (c.shape === CURVE_SHAPE.INSTANT || seconds <= 0) return [[0, ccGain(c.endValue)]];
  const out: [number, number][] = [];
  const n = c.shape === CURVE_SHAPE.LINEAR ? Math.max(4, steps >> 1) : steps;
  for (let i = 0; i <= n; i++) out.push([seconds * i / n, ccGain(curveValue(c, i / n))]);
  return out;
}

/**
 * The automation scheduled on one gain (our own record of it, so a cut can hold the value the envelope has at the
 * cut time and drop what was scheduled after it). Points are (time, value) joined by linear ramps; a point with
 * `jump` starts a new value at that time (setValueAtTime).
 */
export class Envelope {
  points: { t: number; v: number; jump: boolean }[] = [];
  constructor(public initial = 1) {}
  valueAt(t: number): number {
    let prev = { t: -Infinity, v: this.initial };
    for (const p of this.points) {
      if (p.t > t) {
        if (p.jump || !Number.isFinite(prev.t)) return prev.v;
        return prev.v + (p.v - prev.v) * (t - prev.t) / Math.max(1e-9, p.t - prev.t);
      }
      prev = p;
    }
    return prev.v;
  }
  /** Drop everything after `t` and hold the value there. Returns that value. */
  cut(t: number): number {
    const v = this.valueAt(t);
    this.points = this.points.filter((p) => p.t < t);
    this.points.push({ t, v, jump: true });
    return v;
  }
  set(t: number, v: number) { this.points.push({ t, v, jump: true }); }
  ramp(t: number, v: number) { this.points.push({ t, v, jump: false }); }
  /** Forget points before `t` that no longer matter (keeps the list short). */
  trim(t: number) {
    let i = 0;
    while (i + 1 < this.points.length && this.points[i + 1].t <= t) i++;
    if (i > 0) { this.initial = this.points[i - 1].v; this.points.splice(0, i); }
  }
}

/** The next boundary after `t` on a grid of `step` seconds that started at `origin`. */
export function nextBoundary(origin: number, step: number, t: number): number {
  if (step <= 0) return t;
  return origin + Math.ceil((t - origin) / step - 1e-9) * step;
}
