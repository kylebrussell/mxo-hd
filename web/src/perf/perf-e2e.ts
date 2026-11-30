/**
 * ?e2e=perf (docs/PERF.md): the repeatable performance run.
 *
 *   1. login click -> first controllable frame, with every load phase marked (src/perf/perf.ts marks), then on until the
 *      streaming world has nothing pending or queued ("settled"). `&perfcold=1` clears the OPFS derived cache first.
 *   2. Standing at the Mara spawn for `&stand=` seconds (default 30): frame intervals, CPU per frame, GPU, hitches.
 *   3. Running the fixed route (ROUTE, offsets from the spawn, at run speed over the nav mesh) for its length.
 *
 * Every window also has the long animation frames with their scripts and, when the dev server sends
 * `Document-Policy: js-profiling`, a sampling profile of the main thread (self time by function and by source area).
 */
import { clearDerivedCache } from '../cache/opfs';
import { FrameWindow, Sampler, loafSummary, loafsSince, marks } from './perf';

export interface PerfHost {
  params: URLSearchParams;
  log(s: string): void;
  enter(): Promise<void>;
  setWindow(w: FrameWindow | null): void;
  worldStats(): Record<string, any> | null;
  memory(label: string): unknown;
  feet(): number[] | null;
  walkTo(x: number, z: number, speed: number, maxMs: number): Promise<unknown>;
  probe(dx: number, dz: number, reach: number): number;
  scene(): Record<string, unknown>;
  chat(text: string): void;
  cullCount?(): Promise<{ live: number; visible: number } | null>;
  overlook?(yaw: number, pitch: number, up: number): void;
  save(): Promise<unknown>;
  runSpeed: number;
}

/** The dev proxy's seeded WebRunner spot at Mara (proxy/DevServer.cs): every run should load and stand here. */
export const MARA: [number, number, number] = [17020, 495, 2693];

/**
 * The run: legs as offsets (x, z) from MARA, found once by `&route=explore` (the longest clear heading at each turn,
 * never straight back) and fixed here so every run takes the same streets.
 */
export const ROUTE: [number, number][] = [
  [3818, 3818], [5885, 8807], [2067, 12282], [6746, 13257], [11075, 13257], [8378, 13257], [4443, 13257], [4443, 10625], [9432, 8558], [5613, 4740],
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const flat = (a: number[] | null, b: number[]) => (a ? Math.hypot(a[0] - b[0], a[2] - b[2]) : Infinity);

/** To MARA by the dev ?gotopos (metres), and saved, so the next run's load starts there too. */
async function home(h: PerfHost) {
  if (flat(h.feet(), MARA) < 150) return true;
  h.chat(`?gotopos ${Math.round(MARA[0] / 100)} ${Math.round(MARA[1] / 100)} ${Math.round(MARA[2] / 100)}`); // whole metres only
  const t = performance.now();
  while (flat(h.feet(), MARA) >= 150 && performance.now() - t < 6000) await sleep(100);
  await sleep(1500);
  return flat(h.feet(), MARA) < 150;
}

async function windowed<T>(h: PerfHost, label: string, body: () => Promise<T>) {
  const w = new FrameWindow();
  const prof = new Sampler(10);
  h.setWindow(w);
  const extra = await body();
  const frames = w.stop();
  h.setWindow(null);
  const profile = await prof.stop();
  return { label, ...frames, profile, extra, memory: h.memory(`perf ${label}`), world: h.worldStats() };
}

async function explore(h: PerfHost, legs: number, reach: number): Promise<[number, number][]> {
  const start = h.feet()!;
  const out: [number, number][] = [];
  let prev: number | null = null;
  for (let i = 0; i < legs; i++) {
    const f = h.feet()!;
    let best = { yaw: 0, d: -1 };
    for (let k = 0; k < 16; k++) {
      const yaw = (k / 16) * Math.PI * 2;
      if (prev !== null && Math.cos(yaw - prev) < -0.5) continue; // not back the way we came
      const d = h.probe(Math.sin(yaw), Math.cos(yaw), reach);
      if (d > best.d + 1) best = { yaw, d };
    }
    if (best.d < 300) break;
    const to: [number, number] = [f[0] + Math.sin(best.yaw) * best.d * 0.9, f[2] + Math.cos(best.yaw) * best.d * 0.9];
    await h.walkTo(to[0], to[1], h.runSpeed, 15000);
    const g = h.feet()!;
    out.push([Math.round(g[0] - start[0]), Math.round(g[2] - start[2])]);
    prev = best.yaw;
  }
  return out;
}

export async function perfE2e(h: PerfHost) {
  const p = h.params;
  const cold = p.get('perfcold') === '1';
  const out: Record<string, any> = { cold, userAgent: navigator.userAgent, profiler: !!(globalThis as any).Profiler };
  if (cold) out.cacheCleared = await clearDerivedCache();
  try {
    const info = (await (navigator as any).gpu?.requestAdapter({ powerPreference: 'high-performance' }))?.info;
    out.adapter = info ? { vendor: info.vendor, architecture: info.architecture, description: info.description, device: info.device } : null;
  } catch { out.adapter = null; }
  out.hardwareConcurrency = navigator.hardwareConcurrency;

  // ---- 1. load (the marks started at the login click: play.ts e2e() logs in first)
  const loadFrames = new FrameWindow();
  const loadProf = new Sampler(10);
  h.setWindow(loadFrames);
  const t0 = performance.now();
  // docs/PERF.md "Hosted load": with ?assets= on tools/cdn-serve.mjs, its request and byte counts when control came
  const assets = p.get('assets');
  const cdnStats = (): Promise<unknown> => assets ? fetch(new URL('/__stats', new URL(assets, location.href)), { cache: 'no-store' }).then((r) => r.json(), () => null) : Promise.resolve(null);
  const cdnAtControl = (async () => {
    while (!marks.firstFrame && performance.now() - t0 < 120000) await sleep(20);
    return cdnStats();
  })();
  await h.enter();
  const until = performance.now() + 60000;
  while (performance.now() < until) {
    const s = h.worldStats();
    if (s && s.pending === 0 && s.queued === 0 && s.running === 0 && marks.firstFrame) break;
    await sleep(50);
  }
  marks.settled = +performance.now().toFixed(1);
  h.setWindow(null);
  const lf = loadFrames.stop();
  const login = marks.login ?? t0;
  const rel: Record<string, number> = {};
  for (const [k, v] of Object.entries(marks).sort((a, b) => a[1] - b[1])) rel[k] = Math.round(v - login);
  out.load = {
    toControllableMs: Math.round((marks.firstFrame ?? NaN) - login), toSettledMs: Math.round(marks.settled - login), marks: rel,
    frames: { frameMs: lf.frameMs, longestFrameMs: lf.longestFrameMs, hitchesOver50: lf.hitchesOver50 },
    longFrames: loafSummary(loafsSince(login)), profile: await loadProf.stop(), memory: h.memory('perf loaded'), world: h.worldStats(), scene: h.scene(),
  };
  // from the page's navigation (the bundle, WASM, the GPU device and the install's indexes come before the login click)
  out.load.fromNavigationMs = Math.round(marks.firstFrame ?? NaN);
  out.load.cdn = assets ? { atControl: await cdnAtControl, atSettled: await cdnStats() } : null;
  out.load.spawnAtMara = flat(h.feet(), MARA) < 150;
  out.load.releaseWait = (marks.worldSession ?? 0) - (marks.select ?? 0) > 1500;
  h.log(`perf: controllable after ${out.load.toControllableMs} ms, settled after ${out.load.toSettledMs} ms`);
  out.homeBeforeStand = await home(h);

  // ---- 2. standing at the spawn
  await sleep(1000);
  const stand = Number(p.get('stand') ?? 30);
  out.stand = await windowed(h, 'stand', async () => { await sleep(stand * 1000); return h.scene(); });
  // [lod] how much the GPU culled at the spot (records live / drawn), when GPU culling is on
  out.stand.cull = await h.cullCount?.() ?? null;

  // ---- 3. the route
  if (p.get('route') === 'explore') {
    out.explored = await windowed(h, 'explore', () => explore(h, Number(p.get('legs') ?? 12), Number(p.get('reach') ?? 6000)));
    h.log('perf route: ' + JSON.stringify(out.explored.extra));
  } else if (ROUTE.length && p.get('run') !== '0') {
    const s = MARA;
    out.run = await windowed(h, 'run', async () => {
      const legs: { to: [number, number]; off: number }[] = [];
      for (const [dx, dz] of ROUTE) {
        await h.walkTo(s[0] + dx, s[2] + dz, h.runSpeed, 15000);
        const f = h.feet()!;
        legs.push({ to: [dx, dz], off: Math.round(Math.hypot(f[0] - s[0] - dx, f[2] - s[2] - dz)) });
      }
      return { legs, scene: h.scene() };
    });
  }
  out.homeAfter = await home(h);
  await h.save();
  // [lod] &view=horizon: raise the camera 40 m and face north (Downtown in district-offsets.json) for the screenshot
  if (p.get('view') === 'horizon' && h.overlook) {
    // &clean=1: only the 3D view (HUD, panels and logs hidden) for comparison screenshots
    if (p.get('clean') === '1') for (const el of Array.from(document.body.children) as HTMLElement[]) if (el.id !== 'c') el.style.visibility = 'hidden';
    h.overlook(Number(p.get('yaw') ?? 0), Number(p.get('pitch') ?? -0.04), Number(p.get('up') ?? 4000));
    await sleep(Number(p.get('settle') ?? 8000));
    out.horizonScene = h.scene();
  }
  out.pass = Number.isFinite(out.load.toControllableMs) && (!!out.run || !!out.explored || !ROUTE.length || p.get('run') === '0');
  return out;
}
