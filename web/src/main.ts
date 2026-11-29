/**
 * Free-camera viewer for the streaming world (Stage 1). Pick an install, a world and a quality; fly around; sectors
 * stream in and out around the camera. Console: `mxo.goto(x, y, z, yaw, pitch)`, `await mxo.flythrough(...)`,
 * `mxo.stats()`, `await mxo.clearCache()`.
 *
 * URL: ?auto&world=slums&quality=medium&at=x,y,z&yaw=0&pitch=-0.2&time=12&env=bluesky2&nocache&inthread
 * [render] `quality` / `preset` name a graphics preset (classic, low, medium, high, remastered; Stage 1's 'ultra' =
 * remastered) for this load without saving it; F10 opens the graphics settings. `mxo.benchPresets()` measures
 * frame cost per preset, `mxo.spawnWalkers(n)` drops animated pedestrians in front of the camera.
 */
import { WORLDS, parseMetr } from './formats/metr';
import type { SectorInfo } from './formats/metr';
import { AssetStore } from './assets';
import { Renderer } from './render/renderer';
import { Camera, cameraBasis } from './render/math';
import { DirectoryHandleFS, HttpRangeFS, InstallFS } from './vfs';
import { pickInstallFolder } from './platform/filelist-fs';
import { checkWebGPU, showFatal, webgpuMessage } from './platform/fallback';
import { World } from './world/world';
import { PRESET_NAMES, SettingsStore, worldQuality, type PresetName } from './render/settings';
import { SettingsPanel } from './render/settings-panel';
import { CharacterRenderer } from './render/skinned';
import { CharacterLibrary } from './character/library';
import type { Character } from './character/character';
import { clearDerivedCache, storageUsage } from './cache/opfs';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('c');
const hud = $('hud');
const logEl = $('log');
const params = new URLSearchParams(location.search);
const log = (s: string) => { logEl.textContent = (s + '\n' + (logEl.textContent ?? '')).slice(0, 4000); console.log('[mxo]', s); };

let fs: InstallFS | undefined;
let renderer: Renderer | undefined;
let world: World | undefined;
let sectors: SectorInfo[] = [];
const cam: Camera = { pos: [0, 2000, 0], yaw: 0, pitch: -0.2 };
let speed = 1500; // units per second (1 unit ~ 1 cm)
// [render] one settings system: graphics presets drive the post chain and the world streaming distances
const urlPreset = ((q) => (q === 'ultra' ? 'remastered' : q))(params.get('preset') ?? params.get('quality'));
const settings = new SettingsStore(undefined, urlPreset);
let panel: SettingsPanel | undefined;
let lastDrawDistance = settings.settings.drawDistance;
settings.subscribe((s) => {
  ($('quality') as HTMLSelectElement).value = settings.preset === 'custom' ? '' : settings.preset;
  if (world && (s.drawDistance !== lastDrawDistance || settings.preset !== world.q.name)) world.setQuality(worldQuality(s));
  lastDrawDistance = s.drawDistance;
});

/** Frame timing: main-thread work per frame, rAF intervals, and long tasks (hitches). */
const perf = {
  frames: [] as number[], work: [] as number[], longTasks: [] as { at: number; ms: number }[],
};
try {
  new PerformanceObserver((l) => { for (const e of l.getEntries()) perf.longTasks.push({ at: e.startTime, ms: e.duration }); })
    .observe({ type: 'longtask', buffered: false } as PerformanceObserverInit);
} catch { /* no long-task API */ }

for (const w of Object.keys(WORLDS)) $<HTMLSelectElement>('world').add(new Option(w, w));
$<HTMLSelectElement>('world').value = params.get('world') ?? 'tutorial';
for (const q of PRESET_NAMES) $<HTMLSelectElement>('quality').add(new Option(q, q));
$<HTMLSelectElement>('quality').add(new Option('custom', ''));
$<HTMLSelectElement>('quality').value = settings.preset === 'custom' ? '' : settings.preset;

async function useInstall(f: InstallFS) {
  try {
    fs = f;
    renderer ??= await Renderer.create(canvas, { settings });
    panel ??= new SettingsPanel(settings, { chain: () => renderer?.host?.chain });
    log(`install: ${f.label}; BC textures ${renderer.supportsBC ? 'native' : 'decoded in WASM'}`);
    await pickWorld();
    $<HTMLButtonElement>('load').disabled = false;
  } catch (e) { log('error: ' + (e as Error).message); throw e; }
}

async function pickWorld() {
  if (!fs) return;
  const w = $<HTMLSelectElement>('world').value;
  const store = await AssetStore.open(fs);
  sectors = parseMetr(await store.readPath(WORLDS[w]));
  const sel = $<HTMLSelectElement>('centre');
  sel.innerHTML = '';
  for (const s of sectors) sel.add(new Option(`${s.index} ${s.name}`, String(s.index)));
  const want = params.get('centre');
  if (want) sel.value = want;
  log(`${w}: ${sectors.length} sectors`);
}

async function load() {
  if (!fs || !renderer) return;
  world?.dispose();
  const w = $<HTMLSelectElement>('world').value;
  const centre = sectors.find((s) => String(s.index) === $<HTMLSelectElement>('centre').value) ?? sectors[0];
  const at = params.get('at')?.split(',').map(Number);
  if (at && at.length === 3 && at.every(Number.isFinite)) cam.pos = at as [number, number, number];
  else cam.pos = [(centre.min[0] + centre.max[0]) / 2, 1800, (centre.min[2] + centre.max[2]) / 2 - 3000];
  cam.yaw = Number(params.get('yaw') ?? 0); cam.pitch = Number(params.get('pitch') ?? -0.25);
  const t0 = performance.now();
  world = await World.create(renderer, fs, WORLDS[w], {
    env: params.get('env') ?? '', quality: worldQuality(settings.settings), log,
    cache: !params.has('nocache'), inThread: params.has('inthread'),
  });
  if (params.has('time') && world.sky) world.sky.clock = { day: 0, fraction: Number(params.get('time')) / 24 };
  const ok = await world.ready(cam.pos, 60000);
  const s = world.stats();
  log(`${w}: neighbourhood ${ok ? 'ready' : 'still loading'} in ${(performance.now() - t0).toFixed(0)} ms (ready() ${JSON.stringify(world.readyTrace)}); ` +
    `${s.resident.ext.join('/')} ext tiers, ${s.resident.int} interiors, ${s.resident.slod} slods, ${(s.triangles / 1e6).toFixed(2)} M tris`);
}

// ---------------------------------------------------------------- input
const keys = new Set<string>();
addEventListener('keydown', (e) => keys.add(e.code));
addEventListener('keyup', (e) => keys.delete(e.code));
canvas.addEventListener('click', () => canvas.requestPointerLock());
addEventListener('mousemove', (e) => {
  if (document.pointerLockElement !== canvas) return;
  cam.yaw += e.movementX * 0.0025;
  cam.pitch = Math.max(-1.5, Math.min(1.5, cam.pitch - e.movementY * 0.0025));
});
addEventListener('wheel', (e) => { speed = Math.max(100, Math.min(50000, speed * (e.deltaY < 0 ? 1.25 : 0.8))); });

function move(dt: number) {
  const { f, r } = cameraBasis(cam);
  const v = speed * dt * (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 5 : 1);
  const add = (d: number[], s: number) => { for (let i = 0; i < 3; i++) cam.pos[i] += d[i] * s; };
  if (keys.has('KeyW')) add(f, v);
  if (keys.has('KeyS')) add(f, -v);
  if (keys.has('KeyD')) add(r, v);
  if (keys.has('KeyA')) add(r, -v);
  if (keys.has('Space')) cam.pos[1] += v;
  if (keys.has('KeyC')) cam.pos[1] -= v;
}

// ---------------------------------------------------------------- scripted flight (benchmark)
interface Flight { path: [number, number, number][]; speed: number; t0: number; legStart: number; leg: number; done: (r: unknown) => void; samples: { t: number; work: number; frame: number; s: ReturnType<World['stats']> | null }[]; lt0: number }
let flight: Flight | undefined;

function stepFlight(now: number) {
  const fl = flight!;
  const a = fl.path[fl.leg], b = fl.path[fl.leg + 1];
  const len = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
  const t = ((now - fl.legStart) / 1000) * fl.speed / len;
  if (t >= 1) {
    fl.leg++; fl.legStart = now;
    if (fl.leg >= fl.path.length - 1) return finishFlight(now);
    return;
  }
  for (let i = 0; i < 3; i++) cam.pos[i] = a[i] + (b[i] - a[i]) * t;
  cam.yaw = Math.atan2(b[0] - a[0], b[2] - a[2]); cam.pitch = -0.08;
}

function stat(xs: number[]) {
  const a = [...xs].sort((p, q) => p - q);
  if (!a.length) return null;
  const at = (p: number) => +a[Math.min(a.length - 1, Math.floor(a.length * p))].toFixed(2);
  return { n: a.length, avg: +(a.reduce((p, q) => p + q, 0) / a.length).toFixed(2), p50: at(0.5), p95: at(0.95), p99: at(0.99), max: +a[a.length - 1].toFixed(2) };
}

function finishFlight(now: number) {
  const fl = flight!;
  flight = undefined;
  const s = world!.stats();
  const lt = perf.longTasks.filter((x) => x.at >= fl.lt0);
  const res = {
    seconds: +((now - fl.t0) / 1000).toFixed(1), distance: Math.round(fl.path.slice(1).reduce((d, p, i) => d + Math.hypot(p[0] - fl.path[i][0], p[2] - fl.path[i][2]), 0)),
    speed: fl.speed, workMs: stat(fl.samples.map((x) => x.work)), frameMs: stat(fl.samples.slice(1).map((x) => x.frame)),
    hitches: Object.fromEntries([33, 50, 100].map((t) => [`over${t}ms`, fl.samples.slice(1).filter((x) => x.frame > t).length])),
    longTasks: { count: lt.length, totalMs: Math.round(lt.reduce((p, q) => p + q.ms, 0)), max: Math.round(Math.max(0, ...lt.map((x) => x.ms))) },
    nearMissingFrames: fl.samples.filter((x) => x.s && x.s.nearMissing > 0).length, frames: fl.samples.length,
    maxResident: Math.max(...fl.samples.map((x) => (x.s ? x.s.resident.ext.reduce((p, q) => p + q, 0) : 0))),
    end: s, memory: memory(),
  };
  log('flythrough: ' + JSON.stringify(res));
  fl.done(res);
}

function memory() {
  return { gpuMB: +((renderer?.gpuBytes ?? 0) / 2 ** 20).toFixed(1), jsHeapMB: (performance as any).memory ? +((performance as any).memory.usedJSHeapSize / 2 ** 20).toFixed(1) : null };
}

(window as any).mxo = {
  classes: { Renderer, World, HttpRangeFS },
  cam, get world() { return world; }, get renderer() { return renderer; }, perf,
  stats: () => world?.stats(),
  goto(x: number, y: number, z: number, yaw = cam.yaw, pitch = cam.pitch) { cam.pos = [x, y, z]; cam.yaw = yaw; cam.pitch = pitch; },
  async ready(timeout = 30000) { return world?.ready(cam.pos, timeout); },
  async load(w: string, q?: string, centre?: number) {
    $<HTMLSelectElement>('world').value = w;
    if (q) (window as any).mxo.setQuality(q);
    await pickWorld();
    if (centre !== undefined) $<HTMLSelectElement>('centre').value = String(centre);
    await load();
    return world?.stats();
  },
  /** Fly a polyline (world x, y, z points) at `speed` units/s; resolves with frame-time and streaming numbers. */
  flythrough(path: [number, number, number][], flySpeed = 3000) {
    return new Promise((done) => {
      const now = performance.now();
      cam.pos = [...path[0]];
      flight = { path, speed: flySpeed, t0: now, legStart: now, leg: 0, done, samples: [], lt0: now };
    });
  },
  /** flythrough, but frames run back to back (not paced by rAF), each waiting for the GPU: works in hidden tabs. */
  flythroughUnpaced(path: [number, number, number][], flySpeed = 3000) {
    const p = (window as any).mxo.flythrough(path, flySpeed);
    manualLoop(() => !flight);
    return p;
  },
  /** A path across the whole loaded world: corner to corner through the middle, at a given height. */
  diagonal(y = 1500, margin = 0.1) {
    const xs = sectors.flatMap((s) => [s.min[0], s.max[0]]), zs = sectors.flatMap((s) => [s.min[2], s.max[2]]);
    const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
    const lx = (x1 - x0) * margin, lz = (z1 - z0) * margin;
    return [[x0 + lx, y, z0 + lz], [x1 - lx, y, z1 - lz]];
  },
  async clearCache() { const ok = await clearDerivedCache(); log(`local cache ${ok ? 'cleared' : 'not available'}`); return ok; },
  storageUsage,
  /** A graphics preset (classic, low, medium, high, remastered; 'ultra' = remastered): post chain + streaming. */
  setQuality(q: string) {
    const p = (q === 'ultra' ? 'remastered' : q) as PresetName;
    if (PRESET_NAMES.includes(p)) settings.usePreset(p);
  },
  settings,
  /**
   * Frame cost per preset: for each, `frames` frames back to back along an orbit around the camera, each waiting
   * for the GPU, with dynamic resolution off (fixed render scale) so presets compare. GPU time from timestamp
   * queries (total and per pass), CPU encode time, wall time per frame. Restores the settings afterwards.
   */
  async benchPresets(frames = 240, presets: PresetName[] = PRESET_NAMES, radius = 1500) {
    if (!renderer) throw new Error('load a world first');
    const saved = { ...settings.settings };
    const centre = [...cam.pos], yaw0 = cam.yaw, pitch0 = cam.pitch;
    const out: Record<string, unknown> = {};
    const avg = (xs: number[]) => (xs.length ? +(xs.reduce((x, y) => x + y, 0) / xs.length).toFixed(3) : null);
    const p95 = (xs: number[]) => (xs.length ? +[...xs].sort((x, y) => x - y)[Math.floor(xs.length * 0.95)].toFixed(3) : null);
    for (const p of presets) {
      settings.usePreset(p);
      settings.set({ dynamicResolution: false }, false);
      const gpu: number[] = [], cpu: number[] = [], wall: number[] = [];
      const passes: Record<string, number[]> = {};
      let seen: unknown = null;
      for (let i = -40; i < frames; i++) {
        const a = (Math.max(0, i) / frames) * Math.PI * 2;
        cam.pos = [centre[0] + Math.sin(a) * radius, centre[1], centre[2] + Math.cos(a) * radius - radius];
        cam.yaw = yaw0 + a * 0.25; cam.pitch = pitch0;
        const t0 = performance.now();
        world?.update(cam.pos);
        const st = renderer.render(cam, canvas);
        await renderer.device.queue.onSubmittedWorkDone();
        if (i < 0) continue; // warm-up: pipelines, targets, history, streaming
        wall.push(performance.now() - t0); cpu.push(st.cpuMs);
        const last = renderer.host?.chain.timer.last;
        if (last && last !== seen) { seen = last; gpu.push(last.total); for (const [k, v] of Object.entries(last.passes)) (passes[k] ??= []).push(v); }
      }
      const cs = renderer.host!.chain.stats;
      out[p] = {
        gpuMs: avg(gpu), gpuP95: p95(gpu), cpuEncodeMs: avg(cpu), wallMs: avg(wall), gpuSamples: gpu.length,
        render: `${cs.renderWidth}x${cs.renderHeight}`, output: `${cs.outputWidth}x${cs.outputHeight}`, aa: cs.aa + (cs.sampleCount > 1 ? ' x' + cs.sampleCount : ''),
        passes: Object.fromEntries(Object.entries(passes).map(([k, v]) => [k, avg(v)])),
      };
      log(`bench ${p}: ` + JSON.stringify(out[p]));
    }
    settings.set(saved);
    cam.pos = centre as [number, number, number]; cam.yaw = yaw0; cam.pitch = pitch0;
    return out;
  },
  /** One frame with a fixed time step (ms), outside rAF (hidden tabs, scripted captures). */
  async step(ms = 1000 / 60) { const now = performance.now(); last = now - ms; tick(now); await renderer?.device.queue.onSubmittedWorkDone(); },
  /**
   * Animated pedestrians walking in circles in front of the camera at height `y` (default: 165 below the eye), to
   * check skinned motion vectors (no TAA ghosting), character shadows and character shading.
   */
  async spawnWalkers(n = 6, y = cam.pos[1] - 165) {
    if (!renderer || !fs) throw new Error('open an install first');
    const lib = new CharacterLibrary(await AssetStore.open(fs));
    chars ??= new CharacterRenderer(renderer.device, renderer.colorFormat, { cullBackFaces: true });
    renderer.drawables.add(walkerDrawable);
    const rids = [0x13000000, 0x13000003, 0x58000989, 0x580002c6];
    const cx = cam.pos[0] + Math.sin(cam.yaw) * 600, cz = cam.pos[2] + Math.cos(cam.yaw) * 600;
    for (let i = 0; i < n; i++) {
      const model = await lib.loadMoa(rids[i % rids.length]);
      walkers.push({ c: chars.add(model, {}), r: 120 + 70 * (i % 3), a: (i / n) * Math.PI * 2, w: (i % 2 ? 1 : -1) * (0.9 + 0.3 * (i % 3)), cx, cz, y });
    }
    log(`spawned ${n} walkers around ${cx.toFixed(0)}, ${y.toFixed(0)}, ${cz.toFixed(0)}`);
  },
};

// ---------------------------------------------------------------- [render] test walkers
let chars: CharacterRenderer | undefined;
const walkers: { c: Character; r: number; a: number; w: number; cx: number; cz: number; y: number }[] = [];
const walkerDrawable = {
  order: 10,
  draw: (f: import('./render/renderer').FrameContext) => { if (chars) { const r = chars.draw(f.pass, f.viewProj, f.eye); f.stats.drawCalls += r.drawCalls; f.stats.triangles += r.triangles; } },
  drawMotion: (ctx: import('./render/post/contract').MotionContext) => chars?.drawMotion(ctx),
  drawShadow: (ctx: import('./render/post/shadows').ShadowContext) => chars?.drawShadow(ctx),
};
function moveWalkers(dt: number) {
  for (const w of walkers) {
    w.a += w.w * dt;
    const x = w.cx + Math.sin(w.a) * w.r, z = w.cz + Math.cos(w.a) * w.r;
    const s = Math.sign(w.w);
    w.c.setTransform({ position: [x, w.y, z], yaw: Math.atan2(Math.cos(w.a) * s, -Math.sin(w.a) * s) });
    w.c.setSpeed(Math.abs(w.w) * w.r);
  }
  if (chars && walkers.length) chars.update(dt);
}

// ---------------------------------------------------------------- loop
let last = performance.now();
/** Unthrottled loop (hidden tabs throttle rAF): frames back to back, each waiting for the GPU, real-time camera. */
let manual = false;
async function manualLoop(until: () => boolean) {
  manual = true;
  const ch = new MessageChannel();
  const yieldNow = () => new Promise<void>((r) => { ch.port1.onmessage = () => r(); ch.port2.postMessage(0); });
  try {
    while (!until()) {
      tick(performance.now());
      await renderer?.device.queue.onSubmittedWorkDone();
      await yieldNow();
    }
  } finally { manual = false; last = performance.now(); }
}
function frame(now: number) {
  if (!manual) tick(now);
  requestAnimationFrame(frame);
}
function tick(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000);
  const frameMs = now - last;
  last = now;
  const w0 = performance.now();
  if (flight) stepFlight(now); else move(dt);
  moveWalkers(dt);
  if (renderer) {
    // [render] the canvas is sized to device pixels by the renderer (CanvasSizer); render scale is a setting
    world?.update(cam.pos);
    const s = renderer.render(cam, canvas);
    const work = performance.now() - w0;
    perf.frames.push(frameMs); perf.work.push(work);
    if (perf.frames.length > 240) { perf.frames.shift(); perf.work.shift(); }
    if (flight) flight.samples.push({ t: now, work, frame: frameMs, s: flight.samples.length % 10 === 0 && world ? world.stats() : null });
    const avg = perf.frames.reduce((a, b) => a + b, 0) / Math.max(1, perf.frames.length);
    const wavg = perf.work.reduce((a, b) => a + b, 0) / Math.max(1, perf.work.length);
    const ws = world?.stats();
    const mem = memory();
    hud.textContent =
      `FPS ${(1000 / avg).toFixed(1)}  (${avg.toFixed(2)} ms)   main-thread ${wavg.toFixed(2)} ms/frame\n` +
      `GPU ${renderer.lastGpuMs != null ? renderer.lastGpuMs.toFixed(2) + ' ms' : 'n/a'}  draws ${s.drawCalls}  tris ${Math.round(s.triangles).toLocaleString()}\n` +
      (ws ? `sectors ext ${ws.resident.ext.join('/')}  int ${ws.resident.int}  slod ${ws.resident.slod}  of ${ws.sectors}\n` +
        `jobs ${ws.running} running ${ws.queued} queued  built ${ws.built} (${ws.cached} cached, ${ws.buildMsAvg} ms avg)\n` +
        `load latency p50 ${ws.latency.p50} p95 ${ws.latency.p95} ms  near missing ${ws.nearMissing}\n` +
        `resident ${(ws.triangles / 1e6).toFixed(2)} M tris  buffers ${(ws.bufferBytes / 2 ** 20).toFixed(0)} MiB  textures ${ws.textures} ${(ws.textureBytes / 2 ** 20).toFixed(0)} MiB\n` : '') +
      `GPU mem ~${mem.gpuMB} MiB  JS heap ${mem.jsHeapMB ?? 'n/a'} MiB  ${canvas.width}x${canvas.height}` +
      (renderer.host ? `  render ${renderer.host.chain.stats.renderWidth}x${renderer.host.chain.stats.renderHeight}` : '') + `  [${settings.preset}]\n` +
      `pos ${cam.pos.map((v) => v.toFixed(0)).join(', ')}  yaw ${cam.yaw.toFixed(2)}  speed ${speed.toFixed(0)}` +
      (world?.sky?.state ? `\nsky ${world.sky.tsecRid.toString(16)}  clear ${world.sky.state.clearColor.map((v) => v.toFixed(2)).join(',')}` : '');
  }
}
requestAnimationFrame(frame);

// ---------------------------------------------------------------- wiring
// [platform] the directory picker, or <input webkitdirectory> where there is none (?picker=input forces it)
$('pick').addEventListener('click', async () => {
  const f = await pickInstallFolder({ forceInput: new URLSearchParams(location.search).get('picker') === 'input', directoryHandle: (d) => new DirectoryHandleFS(d) }).catch((e) => { log('error: ' + (e as Error).message); return null; });
  if (f) await useInstall(f);
});
// [platform] no WebGPU: a message instead of a blank page
void checkWebGPU().then((g) => { if (!g.ok) showFatal(webgpuMessage(g)); });
$('dev').addEventListener('click', () => useInstall(new HttpRangeFS()));
$('world').addEventListener('change', () => pickWorld());
$('load').addEventListener('click', () => load());
$('quality').addEventListener('change', () => { const v = $<HTMLSelectElement>('quality').value; if (v) (window as any).mxo.setQuality(v); });
$('clear').addEventListener('click', () => (window as any).mxo.clearCache());

// Dev server exposes the install at /install/ when MXO_INSTALL is set (vite.config.ts).
fetch('/install/rezmap.ltb', { method: 'HEAD' }).then(async (r) => {
  if (!r.ok) return;
  $('dev').hidden = false;
  if (params.has('auto')) { await useInstall(new HttpRangeFS()); await load(); }
}).catch(() => {});
