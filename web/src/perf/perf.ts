/**
 * Performance instrumentation (docs/PERF.md): load-phase marks, per-frame CPU / interval / GPU samples, long animation
 * frames with script attribution, and (when the page is served with `Document-Policy: js-profiling`, which the dev
 * server does) Chrome's in-page sampling profiler. Nothing here changes behaviour; it only records.
 */

/** Load-phase marks (ms since navigation start), first write wins until `resetMarks()`. */
export const marks: Record<string, number> = {};
export function mark(name: string): void {
  if (name in marks) return;
  marks[name] = +performance.now().toFixed(1);
  try { performance.mark('mxo:' + name); } catch { /* old browsers */ }
}
export function resetMarks(): void { for (const k of Object.keys(marks)) delete marks[k]; }

const q = (a: number[], f: number) => {
  if (!a.length) return 0;
  const b = [...a].sort((x, y) => x - y);
  return +b[Math.min(b.length - 1, Math.floor(f * b.length))].toFixed(2);
};
/** Max without spreading (long windows have 100k+ frames: a spread overflows the stack). */
const maxOf = (a: number[]) => { let m = 0; for (const v of a) if (v > m) m = v; return m; };
const mean = (a: number[]) => +(a.reduce((x, y) => x + y, 0) / Math.max(1, a.length)).toFixed(2);
export const dist = (a: number[]) => ({ n: a.length, mean: mean(a), p50: q(a, 0.5), p95: q(a, 0.95), p99: q(a, 0.99), max: +maxOf(a).toFixed(1) });

interface LoafScript { sourceURL?: string; sourceFunctionName?: string; invoker?: string; duration: number; forcedStyleAndLayoutDuration?: number }
interface Loaf { startTime: number; duration: number; blockingDuration?: number; scripts?: LoafScript[] }

/** A window of frames: rAF interval, main-thread CPU inside frame(), GPU ms (timestamp query, a frame or two late). */
export class FrameWindow {
  intervals: number[] = [];
  cpu: number[] = [];
  gpu: number[] = [];
  private last = 0;
  private loafs: Loaf[] = [];
  private obs: PerformanceObserver | null = null;
  readonly t0 = performance.now();
  t1 = 0;

  constructor() {
    try {
      this.obs = new PerformanceObserver((l) => { for (const e of l.getEntries()) this.loafs.push(e as unknown as Loaf); });
      this.obs.observe({ type: 'long-animation-frame', buffered: false });
    } catch { this.obs = null; }
  }

  /** Frames whose CPU time went over 25 ms, with how long each part took (play.ts frameParts). */
  slow: { at: number; cpu: number; parts: Record<string, number> }[] = [];

  /** GPU ms per post-chain pass (timestamp queries), one sample per readback. */
  passes: Record<string, number[]> = {};
  private lastPasses: unknown = null;
  /**
   * docs/RENDER-WORKER.md: frames that reached the screen (on the page: every page frame; with the render worker: every
   * frame the worker submitted), the page-frame -> worker-submit latency and the worker's CPU per frame.
   */
  private presentedAt: number[] = [];
  private toSubmit: number[] = [];
  private presentCpu: number[] = [];
  presented(at: number, toSubmitMs: number | undefined, cpuMs: number, sentAt = at): void {
    // a frame the page sent before the window opened (its report arrives after) is not this window's
    if (this.t1 || sentAt < this.t0) return;
    // toSubmitMs: only for a frame that drew a camera for the first time (a redraw of an older one isn't latency)
    this.presentedAt.push(at); if (toSubmitMs !== undefined) this.toSubmit.push(toSubmitMs); this.presentCpu.push(cpuMs);
  }
  /** CPU ms per frame part (play.ts frameParts, and render:<drawable>), summed over every frame of the window. */
  private partSums: Record<string, number> = {};

  frame(now: number, cpuMs: number, gpuMs: number | null, parts?: Record<string, number>, render?: Record<string, number>, gpuPasses?: Record<string, number> | null) {
    if (this.t1) return;
    if (gpuPasses && gpuPasses !== this.lastPasses) {
      this.lastPasses = gpuPasses;
      for (const [k, v] of Object.entries(gpuPasses)) (this.passes[k] ??= []).push(v);
    }
    if (this.last) this.intervals.push(now - this.last);
    this.last = now;
    this.cpu.push(cpuMs);
    if (parts) for (const k in parts) this.partSums[k] = (this.partSums[k] ?? 0) + parts[k];
    if (render) for (const k in render) this.partSums['render:' + k] = (this.partSums['render:' + k] ?? 0) + render[k];
    if (gpuMs != null) this.gpu.push(gpuMs);
    if (parts && cpuMs > 25 && this.slow.length < 40) {
      const p: Record<string, number> = {};
      for (const [k, v] of Object.entries(parts)) if (v >= 1) p[k] = +v.toFixed(1);
      if (render) for (const [k, v] of Object.entries(render)) if (v >= 2) p['render:' + k] = +v.toFixed(1);
      this.slow.push({ at: Math.round(now - this.t0), cpu: +cpuMs.toFixed(1), parts: p });
    }
  }

  stop() {
    if (!this.t1) this.t1 = performance.now();
    this.obs?.disconnect();
    return this.report();
  }

  report() {
    const secs = ((this.t1 || performance.now()) - this.t0) / 1000;
    const hitches = this.intervals.filter((d) => d > 50);
    return {
      seconds: +secs.toFixed(1), frames: this.intervals.length + 1, fps: +(this.intervals.length / secs).toFixed(1),
      // docs/PERF.md: fps at the median frame and the 1 % low (the 99th-percentile frame time); uncapped runs show real costs
      fpsP50: +(1000 / Math.max(0.01, dist(this.intervals).p50)).toFixed(1), fpsP1: +(1000 / Math.max(0.01, dist(this.intervals).p99)).toFixed(1),
      frameMs: dist(this.intervals), cpuMs: dist(this.cpu), gpuMs: this.gpu.length ? dist(this.gpu) : null,
      gpuPassMs: Object.fromEntries(Object.entries(this.passes).map(([k, v]) => [k, dist(v).p50])),
      // docs/RENDER-WORKER.md: what reached the screen (fps, intervals, hitches) and, with the worker, its CPU and latency
      presented: presentedReport(this.presentedAt, this.toSubmit, this.presentCpu, secs),
      // docs/PERF.md frame round 2: mean CPU ms per frame of each part, over all frames (not only the slow ones)
      partsMeanMs: Object.fromEntries(Object.entries(this.partSums).sort((x, y) => y[1] - x[1]).map(([k, v]) => [k, +(v / Math.max(1, this.cpu.length)).toFixed(3)])),
      hitchesOver50: hitches.length, hitchesPerMin: +(hitches.length / (secs / 60)).toFixed(1), longestFrameMs: +maxOf(this.intervals).toFixed(1),
      longFrames: loafSummary(this.loafs), slowFrames: this.slow,
    };
  }
}

/** Long animation frames (> 50 ms): count, total and the scripts that took the time, grouped by source and function. */
export function loafSummary(loafs: Loaf[]) {
  const by = new Map<string, { ms: number; n: number }>();
  let layout = 0;
  for (const f of loafs) for (const s of f.scripts ?? []) {
    const url = (s.sourceURL ?? '').replace(/^https?:\/\/[^/]+/, '').replace(/\?.*$/, '');
    const k = `${url || s.invoker || '?'} ${s.sourceFunctionName ?? ''}`.trim();
    const e = by.get(k) ?? { ms: 0, n: 0 };
    e.ms += s.duration; e.n++; by.set(k, e);
    layout += s.forcedStyleAndLayoutDuration ?? 0;
  }
  return {
    count: loafs.length, totalMs: Math.round(loafs.reduce((a, f) => a + f.duration, 0)),
    blockingMs: Math.round(loafs.reduce((a, f) => a + (f.blockingDuration ?? 0), 0)), forcedLayoutMs: Math.round(layout),
    longest: loafs.reduce((a, f) => Math.max(a, f.duration), 0),
    scripts: [...by].map(([k, v]) => ({ k, ms: Math.round(v.ms), n: v.n })).sort((a, b) => b.ms - a.ms).slice(0, 15),
  };
}

/** Every long animation frame since `since` (buffered entries), for the load window. */
export function loafsSince(since: number): Loaf[] {
  return (performance.getEntriesByType('long-animation-frame') as unknown as Loaf[]).filter((e) => e.startTime >= since);
}

// ------------------------------------------------------------------ sampling profiler (JS Self-Profiling API)
interface Trace {
  resources: string[];
  frames: { name: string; resourceId?: number; line?: number; column?: number }[];
  stacks: { frameId: number; parentId?: number }[];
  samples: { timestamp: number; stackId?: number }[];
}

export class Sampler {
  private p: any = null;
  readonly interval: number;
  constructor(interval = 10) {
    this.interval = interval;
    const P = (globalThis as any).Profiler;
    if (!P) return;
    try { this.p = new P({ sampleInterval: interval, maxBufferSize: 200000 }); } catch { this.p = null; }
  }
  get running() { return !!this.p; }

  /** Self and total time per function and self time per source area, from the samples (main thread only). */
  async stop(top = 25) {
    if (!this.p) return null;
    const t: Trace = await this.p.stop();
    this.p = null;
    return summarise(t, top);
  }
}

const AREA = (url: string) => {
  const m = /\/src\/([^/]+)(?:\/([^/]+))?/.exec(url);
  if (m) return m[2] && !m[2].includes('.') ? `src/${m[1]}/${m[2]}` : `src/${m[1]}`;
  if (/node_modules|@vite|@fs/.test(url)) return 'vendor';
  return url ? 'other' : '(browser)';
};

export function summarise(t: Trace, top = 25) {
  const dt: number[] = [];
  for (let i = 0; i < t.samples.length; i++) {
    const next = t.samples[i + 1]?.timestamp;
    dt.push(next !== undefined ? Math.min(100, next - t.samples[i].timestamp) : 0);
  }
  const self = new Map<string, number>(), total = new Map<string, number>(), area = new Map<string, number>();
  let busy = 0, idle = 0;
  const key = (fid: number) => {
    const f = t.frames[fid];
    const url = f.resourceId !== undefined ? t.resources[f.resourceId] : '';
    return `${f.name || '(anon)'} ${url.replace(/^https?:\/\/[^/]+/, '').replace(/\?.*$/, '')}:${f.line ?? ''}`;
  };
  t.samples.forEach((s, i) => {
    const d = dt[i];
    if (s.stackId === undefined) { idle += d; return; }
    busy += d;
    let sid: number | undefined = s.stackId;
    const top0 = t.stacks[sid].frameId;
    const k0 = key(top0);
    self.set(k0, (self.get(k0) ?? 0) + d);
    const f0 = t.frames[top0];
    const a = AREA(f0.resourceId !== undefined ? t.resources[f0.resourceId] : '');
    area.set(a, (area.get(a) ?? 0) + d);
    const seen = new Set<string>();
    while (sid !== undefined) {
      const k = key(t.stacks[sid].frameId);
      if (!seen.has(k)) { seen.add(k); total.set(k, (total.get(k) ?? 0) + d); }
      sid = t.stacks[sid].parentId;
    }
  });
  const list = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]).slice(0, top).map(([k, ms]) => ({ k, ms: Math.round(ms) }));
  return { busyMs: Math.round(busy), idleMs: Math.round(idle), samples: t.samples.length, byArea: list(area), self: list(self), total: list(total) };
}

/** docs/RENDER-WORKER.md: the presented frames of a window (the screen's frame rate when the worker draws). */
function presentedReport(at: number[], toSubmit: number[], cpu: number[], secs: number) {
  if (at.length < 2) return null;
  const iv: number[] = [];
  for (let i = 1; i < at.length; i++) iv.push(at[i] - at[i - 1]);
  const d = dist(iv), hitches = iv.filter((x) => x > 50).length;
  return {
    frames: at.length, fps: +(iv.length / secs).toFixed(1), fpsP50: +(1000 / Math.max(0.01, d.p50)).toFixed(1), fpsP1: +(1000 / Math.max(0.01, d.p99)).toFixed(1),
    frameMs: d, hitchesPerMin: +(hitches / (secs / 60)).toFixed(1), longestFrameMs: d.max, toSubmitMs: dist(toSubmit), cpuMs: dist(cpu),
  };
}
