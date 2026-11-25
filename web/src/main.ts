import { AssetStore } from './assets';
import { WORLDS } from './formats/metr';
import type { SectorInfo } from './formats/metr';
import { Renderer } from './render/renderer';
import { SettingsPanel } from './render/settings-panel';
import { PRESET_NAMES, type PresetName } from './render/settings';
import { CharacterRenderer } from './render/skinned';
import { CharacterLibrary } from './character/library';
import type { Character } from './character/character';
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
let panel: SettingsPanel | undefined;
let chars: CharacterRenderer | undefined;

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
  get settings() { return renderer?.settings; },
  /**
   * Frame cost per preset: for each preset, `frames` uncapped orbit frames at a fixed render scale (dynamic
   * resolution off so the numbers compare), GPU time from timestamp queries (per pass) and CPU encode time.
   */
  async benchPresets(frames = 240, presets: PresetName[] = PRESET_NAMES, radius = 6000) {
    if (!renderer || !geo) throw new Error('load a world first');
    const store = renderer.settings;
    const saved = { ...store.settings };
    const out: Record<string, unknown> = {};
    for (const p of presets) {
      store.usePreset(p);
      store.set({ dynamicResolution: false }, false);
      // warm up: pipelines, targets, TAA history
      for (let i = 0; i < 30; i++) { renderer.render(cam, canvas); await renderer.device.queue.onSubmittedWorkDone(); }
      const gpu: number[] = [], cpu: number[] = [], wall: number[] = [];
      const passes: Record<string, number[]> = {};
      const c = geo.sectors.length ? geo.sectors : [];
      const cx = c.reduce((a, s) => a + (s.min[0] + s.max[0]) / 2, 0) / Math.max(1, c.length);
      const cz = c.reduce((a, s) => a + (s.min[2] + s.max[2]) / 2, 0) / Math.max(1, c.length);
      let lastSeen: unknown = null;
      for (let i = 0; i < frames; i++) {
        const a = (i / frames) * Math.PI * 2;
        cam.pos = [cx + Math.sin(a) * radius, 1500, cz - Math.cos(a) * radius]; cam.yaw = -a + Math.PI * 0.5; cam.pitch = -0.12;
        const t0 = performance.now();
        const st = renderer.render(cam, canvas);
        await renderer.device.queue.onSubmittedWorkDone();
        wall.push(performance.now() - t0); cpu.push(st.cpuMs);
        const last = renderer.host.chain.timer.last;
        if (last && last !== lastSeen) {
          lastSeen = last; gpu.push(last.total);
          for (const [k, v] of Object.entries(last.passes)) (passes[k] ??= []).push(v);
        }
      }
      const avg = (xs: number[]) => xs.length ? +(xs.reduce((x, y) => x + y, 0) / xs.length).toFixed(3) : null;
      const p95 = (xs: number[]) => xs.length ? +[...xs].sort((x, y) => x - y)[Math.floor(xs.length * 0.95)].toFixed(3) : null;
      const st = renderer.host.chain.stats;
      out[p] = { gpuMs: avg(gpu), gpuP95: p95(gpu), cpuEncodeMs: avg(cpu), wallMs: avg(wall), samples: gpu.length,
        render: `${st.renderWidth}x${st.renderHeight}`, output: `${st.outputWidth}x${st.outputHeight}`,
        passes: Object.fromEntries(Object.entries(passes).map(([k, v]) => [k, avg(v)])) };
      log(`bench ${p}: ` + JSON.stringify(out[p]));
    }
    store.set(saved);
    return out;
  },
  spawnWalkers: (n = 6) => spawnWalkers(n),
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
    panel ??= new SettingsPanel(renderer.settings, { chain: () => renderer?.host.chain });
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
  if (params.has('npcs')) await spawnWalkers(Number(params.get('npcs')) || 6);
}

/**
 * ?npcs=N: animated pedestrians walking in circles in front of the camera, to check motion vectors on skinned
 * meshes (no ghosting behind them with TAA), character shadows and character shading.
 */
const walkers: { c: Character; r: number; a: number; w: number; cx: number; cz: number; y: number }[] = [];
async function spawnWalkers(n: number) {
  if (!store || !renderer) return;
  const lib = new CharacterLibrary(store);
  chars ??= new CharacterRenderer(renderer.device, renderer.colorFormat, { decodeBC: renderer.supportsBC ? undefined : (f, d, w, h) => wasm!.decodeBC(f, d, w, h) });
  renderer.drawables.add(chars);
  const rids = [0x13000000, 0x13000003, 0x58000989, 0x580002c6];
  for (let i = 0; i < n; i++) {
    const model = await lib.loadMoa(rids[i % rids.length]);
    const ccx = cam.pos[0] + Math.sin(cam.yaw) * 1500, ccz = cam.pos[2] + Math.cos(cam.yaw) * 1500;
    const y = floorAt(ccx, ccz, cam.pos[1]) ?? cam.pos[1] - 1000;
    const w = { c: chars.add(model, {}), r: 250 + 120 * (i % 3), a: (i / n) * Math.PI * 2, w: (i % 2 ? 1 : -1) * (0.5 + 0.15 * (i % 3)), cx: ccx, cz: ccz, y };
    walkers.push(w);
  }
  log(`spawned ${n} walkers`);
}
/** Highest floor under (x, z) below `top`: a vertical ray against the loaded triangles. */
function floorAt(x: number, z: number, top: number): number | null {
  if (!geo) return null;
  const v = geo.vertices, idx = geo.indices;
  let best: number | null = null;
  for (const b of geo.batches) {
    if (x < b.min[0] || x > b.max[0] || z < b.min[2] || z > b.max[2] || b.min[1] > top) continue;
    for (let i = b.firstIndex; i < b.firstIndex + b.indexCount; i += 3) {
      const a = (idx[i] + b.baseVertex) * 8, c = (idx[i + 1] + b.baseVertex) * 8, e = (idx[i + 2] + b.baseVertex) * 8;
      const ax = v[a], az = v[a + 2], bx = v[c], bz = v[c + 2], ex = v[e], ez = v[e + 2];
      const d = (bz - ez) * (ax - ex) + (ex - bx) * (az - ez);
      if (Math.abs(d) < 1e-6) continue;
      const l1 = ((bz - ez) * (x - ex) + (ex - bx) * (z - ez)) / d, l2 = ((ez - az) * (x - ex) + (ax - ex) * (z - ez)) / d, l3 = 1 - l1 - l2;
      if (l1 < 0 || l2 < 0 || l3 < 0) continue;
      const y = l1 * v[a + 1] + l2 * v[c + 1] + l3 * v[e + 1];
      if (y <= top && (best === null || y > best)) best = y;
    }
  }
  return best;
}
function moveWalkers(dt: number) {
  for (const w of walkers) {
    w.a += w.w * dt;
    const x = w.cx + Math.sin(w.a) * w.r, z = w.cz + Math.cos(w.a) * w.r;
    // tangent heading: d/da (sin a, cos a) = (cos a, -sin a), times the direction of travel
    const yaw = Math.atan2(Math.cos(w.a) * Math.sign(w.w), -Math.sin(w.a) * Math.sign(w.w));
    w.c.setTransform({ position: [x, w.y, z], yaw });
    w.c.setSpeed(Math.abs(w.w) * w.r);
  }
  chars?.update(dt);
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
  moveWalkers(dt);
  if (renderer) {
    // [render] canvas sizing (device pixels) happens in renderer.render (CanvasSizer)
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
