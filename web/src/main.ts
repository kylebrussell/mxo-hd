import { AssetStore } from './assets';
import { WORLDS } from './formats/metr';
import type { SectorInfo } from './formats/metr';
import { Renderer } from './render/renderer';
import { Camera, cameraBasis } from './render/math';
import { DirectoryHandleFS, HttpRangeFS, InstallFS } from './vfs';
import { MxoWasm } from './wasm';
import { DistrictGeometry, loadDistrict, loadWorldIndex, nearestSectors } from './world/district';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('c');
const hud = $('hud');
const logEl = $('log');
const params = new URLSearchParams(location.search);
const log = (s: string) => { logEl.textContent = (s + '\n' + (logEl.textContent ?? '')).slice(0, 4000); console.log('[mxo]', s); };

let store: AssetStore | undefined;
let renderer: Renderer | undefined;
let wasm: MxoWasm | undefined;
let sectors: SectorInfo[] = [];
let geo: DistrictGeometry | undefined;
const cam: Camera = { pos: [0, 2000, 0], yaw: 0, pitch: -0.2 };
let speed = 1500; // units per second (1 unit ~ 1 cm)

const state = {
  frame: { fps: 0, frameMs: 0, cpuMs: 0, gpuMs: null as number | null, drawCalls: 0, triangles: 0 },
  load: null as unknown,
  bench: null as unknown,
};
(window as any).mxo = {
  state, cam, get geo() { return geo; }, get renderer() { return renderer; },
  /**
   * Uncapped throughput: render `frames` frames of the benchmark orbit back-to-back, waiting for the GPU to finish
   * each one. Independent of vsync and of rAF throttling (e.g. a hidden tab). Returns frames per second.
   */
  async throughput(frames = 300, radius = 6000) {
    if (!renderer || !geo) throw new Error('load a world first');
    const c = geo.sectors.length ? geo.sectors : [];
    const cx = c.reduce((a, s) => a + (s.min[0] + s.max[0]) / 2, 0) / Math.max(1, c.length);
    const cz = c.reduce((a, s) => a + (s.min[2] + s.max[2]) / 2, 0) / Math.max(1, c.length);
    const saved = { ...cam, pos: [...cam.pos] as [number, number, number] };
    const t0 = performance.now();
    const cpu: number[] = [];
    let draws = 0, tris = 0;
    for (let i = 0; i < frames; i++) {
      const a = (i / frames) * Math.PI * 2;
      cam.pos = [cx + Math.sin(a) * radius, 1500, cz - Math.cos(a) * radius]; cam.yaw = -a + Math.PI * 0.5; cam.pitch = -0.12;
      const s = renderer.render(cam, canvas);
      cpu.push(s.cpuMs); draws += s.drawCalls; tris += s.triangles;
      await renderer.device.queue.onSubmittedWorkDone();
    }
    const ms = performance.now() - t0;
    Object.assign(cam, saved);
    const r = { frames, ms: Math.round(ms), fps: +(frames / (ms / 1000)).toFixed(1), avgCpuEncodeMs: +(cpu.reduce((a, b) => a + b, 0) / frames).toFixed(3),
      avgDraws: Math.round(draws / frames), avgTris: Math.round(tris / frames), width: canvas.width, height: canvas.height, memory: memory() };
    log('throughput: ' + JSON.stringify(r));
    return r;
  },
  async loadWorld(world: string, centre: number | undefined, count: number, props = true) {
    $<HTMLSelectElement>('world').value = world;
    await pickWorld();
    if (centre !== undefined) $<HTMLSelectElement>('centre').value = String(centre);
    $<HTMLInputElement>('count').value = String(count);
    $<HTMLInputElement>('props').checked = props;
    await load();
    return state.load;
  },
};

for (const w of Object.keys(WORLDS)) $<HTMLSelectElement>('world').add(new Option(w, w));
$<HTMLSelectElement>('world').value = params.get('world') ?? 'tutorial';

async function useInstall(fs: InstallFS) {
  try {
    wasm ??= await MxoWasm.load();
    renderer ??= await Renderer.create(canvas);
    const t0 = performance.now();
    store = await AssetStore.open(fs);
    log(`install: ${fs.label}; rezmap ${store.rez.records.size} records in ${(performance.now() - t0).toFixed(0)} ms; BC textures ${renderer.supportsBC ? 'native' : 'decoded in WASM'}`);
    await pickWorld();
    $<HTMLButtonElement>('load').disabled = false;
  } catch (e) { log('error: ' + (e as Error).message); throw e; }
}

async function pickWorld() {
  if (!store) return;
  const w = $<HTMLSelectElement>('world').value;
  sectors = await loadWorldIndex(store, WORLDS[w]);
  const sel = $<HTMLSelectElement>('centre');
  sel.innerHTML = '';
  for (const s of sectors) sel.add(new Option(`${s.index} ${s.name}`, String(s.index)));
  const want = params.get('centre');
  if (want) sel.value = want;
  $<HTMLInputElement>('count').value = params.get('count') ?? String(Math.min(sectors.length, 36));
  log(`${w}: ${sectors.length} sectors`);
}

async function load() {
  if (!store || !renderer || !wasm) return;
  const centre = sectors.find((s) => String(s.index) === $<HTMLSelectElement>('centre').value) ?? sectors[0];
  const count = Number($<HTMLInputElement>('count').value) || 36;
  const pick = nearestSectors(sectors, centre, count);
  log(`loading ${pick.length} sectors around ${centre.name}…`);
  const t0 = performance.now();
  const g = await loadDistrict(store, wasm, sectors, { sectors: pick.map((s) => s.index), includeProps: $<HTMLInputElement>('props').checked, onProgress: log });
  const t1 = performance.now();
  renderer.setGeometry(g);
  let texBytes = 0, texN = 0;
  const queue = [...g.textures];
  const worker = async () => {
    for (let rid; (rid = queue.pop()) !== undefined;) {
      if (!store!.has(rid) || renderer!.hasTexture(rid)) continue;
      const b = await store!.read(rid);
      texBytes += b.length; texN++;
      renderer!.addTexture(rid, b, wasm!);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  await renderer.device.queue.onSubmittedWorkDone();
  const t2 = performance.now();
  geo = g;
  state.load = { ...g.stats, textures: texN, textureFileBytes: texBytes, geometryMs: Math.round(t1 - t0), textureMs: Math.round(t2 - t1), totalMs: Math.round(t2 - t0) };
  log(`loaded: ${g.stats.triangles.toLocaleString()} tris, ${g.batches.length} batches, ${texN} textures in ${(t2 - t0).toFixed(0)} ms ` +
      `(parse ${g.stats.parseMs.toFixed(0)}, wasm bake ${g.stats.bakeMs.toFixed(0)}, textures ${(t2 - t1).toFixed(0)})`);
  // camera: above the centre sector, looking along +Z
  const cx = (centre.min[0] + centre.max[0]) / 2, cz = (centre.min[2] + centre.max[2]) / 2;
  cam.pos = [cx, 1800, cz - 3000]; cam.yaw = 0; cam.pitch = -0.25;
  if (params.has('bench')) bench(Number(params.get('bench')) || 20, cx, cz);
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

// ---------------------------------------------------------------- benchmark: scripted orbit
let benchRun: { t0: number; dur: number; cx: number; cz: number; frames: number[]; cpu: number[]; gpu: number[] } | undefined;
function bench(seconds: number, cx: number, cz: number) {
  benchRun = { t0: performance.now(), dur: seconds * 1000, cx, cz, frames: [], cpu: [], gpu: [] };
  log(`benchmark: ${seconds}s orbit`);
}

// ---------------------------------------------------------------- loop
let last = performance.now();
const ring: number[] = [];
function frame(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (benchRun) {
    const t = (now - benchRun.t0) / benchRun.dur;
    const a = t * Math.PI * 2;
    cam.pos = [benchRun.cx + Math.sin(a) * 6000, 1500 + 600 * Math.sin(a * 3), benchRun.cz - Math.cos(a) * 6000];
    cam.yaw = -a + Math.PI * 0.5; cam.pitch = -0.12;
  } else move(dt);
  if (renderer) {
    if (canvas.width !== canvas.clientWidth * devicePixelRatio || canvas.height !== canvas.clientHeight * devicePixelRatio) {
      canvas.width = canvas.clientWidth * devicePixelRatio;
      canvas.height = canvas.clientHeight * devicePixelRatio;
    }
    const s = renderer.render(cam, canvas);
    ring.push(dt * 1000);
    if (ring.length > 120) ring.shift();
    const avg = ring.reduce((a, b) => a + b, 0) / ring.length;
    Object.assign(state.frame, { fps: 1000 / avg, frameMs: avg, cpuMs: s.cpuMs, gpuMs: renderer.lastGpuMs, drawCalls: s.drawCalls, triangles: s.triangles });
    if (benchRun) {
      benchRun.frames.push(dt * 1000); benchRun.cpu.push(s.cpuMs);
      if (renderer.lastGpuMs != null) benchRun.gpu.push(renderer.lastGpuMs);
      if (now - benchRun.t0 > benchRun.dur) {
        const stat = (xs: number[]) => {
          const a = [...xs].sort((p, q) => p - q);
          return a.length ? { avg: +(a.reduce((p, q) => p + q, 0) / a.length).toFixed(3), p50: +a[a.length >> 1].toFixed(3), p95: +a[Math.floor(a.length * 0.95)].toFixed(3), max: +a[a.length - 1].toFixed(3) } : null;
        };
        const fr = stat(benchRun.frames.slice(10));
        state.bench = { frames: benchRun.frames.length, fps: fr ? +(1000 / fr.avg).toFixed(1) : 0, frameMs: fr, cpuMs: stat(benchRun.cpu), gpuMs: stat(benchRun.gpu),
          width: canvas.width, height: canvas.height, memory: memory() };
        log('benchmark: ' + JSON.stringify(state.bench));
        benchRun = undefined;
      }
    }
    const mem = memory();
    hud.textContent =
      `FPS ${state.frame.fps.toFixed(1)}  (${avg.toFixed(2)} ms)\n` +
      `CPU encode ${s.cpuMs.toFixed(2)} ms   GPU ${renderer.lastGpuMs != null ? renderer.lastGpuMs.toFixed(2) + ' ms' : 'n/a'}\n` +
      `draws ${s.drawCalls}  tris ${Math.round(s.triangles).toLocaleString()}\n` +
      `GPU mem ~${(mem.gpuBytes / 2 ** 20).toFixed(1)} MiB  JS heap ${mem.jsHeapBytes ? (mem.jsHeapBytes / 2 ** 20).toFixed(1) + ' MiB' : 'n/a'}\n` +
      `textures ${renderer.textureCount}  ${canvas.width}x${canvas.height}\n` +
      `pos ${cam.pos.map((v) => v.toFixed(0)).join(', ')}  speed ${speed.toFixed(0)}`;
  }
  requestAnimationFrame(frame);
}
function memory() {
  return { gpuBytes: renderer?.gpuBytes ?? 0, jsHeapBytes: (performance as any).memory?.usedJSHeapSize ?? null };
}
requestAnimationFrame(frame);

// ---------------------------------------------------------------- wiring
$('pick').addEventListener('click', async () => {
  if (!('showDirectoryPicker' in window)) { log('this browser has no directory picker; use the dev server route'); return; }
  const dir = await (window as any).showDirectoryPicker({ mode: 'read' });
  await useInstall(new DirectoryHandleFS(dir));
});
$('dev').addEventListener('click', () => useInstall(new HttpRangeFS()));
$('world').addEventListener('change', () => pickWorld());
$('load').addEventListener('click', () => load());

// Dev server exposes the install at /install/ when MXO_INSTALL is set (vite.config.ts).
fetch('/install/rezmap.ltb', { method: 'HEAD' }).then(async (r) => {
  if (!r.ok) return;
  $('dev').hidden = false;
  if (params.has('auto')) { await useInstall(new HttpRangeFS()); await load(); }
}).catch(() => {});
