/**
 * Stage 3 character viewer (chars.html): NPCs from a .moa rid, players from RSI values or the raw RSIDescription
 * bytes, idle/walk/run and any named clip, orbit camera. Everything is read from the user's install at runtime.
 */
import { AssetStore } from './assets';
import { CharacterLibrary, CharacterModel } from './character/library';
import { Character } from './character/character';
import { RSI_FIELDS, RsiValues, decodeRsi, encodeRsi } from './formats/rsil';
import { CharacterRenderer } from './render/skinned';
import { Camera, cameraBasis, mul4, perspectiveReversedLH, viewLH } from './render/math';
import { DirectoryHandleFS, HttpRangeFS, InstallFS } from './vfs';
import { pickInstallFolder } from './platform/filelist-fs';
import { checkWebGPU, showFatal, webgpuMessage } from './platform/fallback';
import { MxoWasm } from './wasm';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('c');
const hud = $('hud');
const logEl = $('log');
const params = new URLSearchParams(location.search);
const log = (s: string) => { logEl.textContent = (s + '\n' + (logEl.textContent ?? '')).slice(0, 4000); console.log('[chars]', s); };

/** Example looks. NPC RSIs are .moa rids; player looks are RSI field values (sex 0 = male, 1 = female). */
const NPCS: [string, number][] = [
  ['Lady in red (tutorial)', 0x58000989], ['Redpill recruit (F)', 0x580002c6], ['Redpill lieutenant (F)', 0x58000158],
  ['Morpheus', 0x04000556], ['Merovingian', 0x04000557], ['Agent Pace', 0x0400055d], ['Niobe', 0x04000577],
  ['Zero-One robot', 0x5800088f], ['Pedestrian F (fped1)', 0x13000000], ['Pedestrian M (mped1)', 0x13000003],
];
const zero = Object.fromEntries(RSI_FIELDS.map((f) => [f, 0])) as Record<string, number>;
const PLAYERS: [string, RsiValues][] = [
  ['Player F: long sleeve, cargo pants', { ...zero, sex: 1, body: 2, face: 1, shirt: 3, pants: 3, shoes: 1, hair: 2, shirtcolor: 2, pantscolor: 1, haircolor: 3 } as RsiValues],
  ['Player M: long sleeve, straight leg', { ...zero, sex: 0, body: 0, face: 2, shirt: 4, pants: 1, shoes: 1, hair: 3, shirtcolor: 3, haircolor: 2 } as RsiValues],
  ['Player F: dress, boots', { ...zero, sex: 1, body: 0, face: 3, shirt: 1, shoes: 2, hair: 5, haircolor: 6 } as RsiValues],
  ['Player M: coat open, boots', { ...zero, sex: 0, body: 2, face: 4, shirt: 2, coat: 5, pants: 2, shoes: 3, hair: 6, coatcolor: 4 } as RsiValues],
];

let store: AssetStore | undefined;
let lib: CharacterLibrary | undefined;
let device: GPUDevice | undefined;
let ctx: GPUCanvasContext | undefined;
let chars: CharacterRenderer | undefined;
let depth: GPUTexture | undefined;
let focus: Character | undefined;
let speed = 0;
const orbit = { target: [0, 0, 0] as [number, number, number], yaw: Math.PI, pitch: -0.12, dist: 320 };
const stats = { fps: 0, cpuMs: 0, draws: 0, tris: 0, loadMs: 0 };

const state = { get model() { return focus?.model; }, stats, orbit, get characters() { return chars?.characters ?? []; } };

async function initGpu(): Promise<void> {
  if (!navigator.gpu) throw new Error('WebGPU is not available in this browser');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('no WebGPU adapter');
  const features: GPUFeatureName[] = adapter.features.has('texture-compression-bc') ? ['texture-compression-bc'] : [];
  device = await adapter.requestDevice({ requiredFeatures: features });
  ctx = canvas.getContext('webgpu')!;
  const format = navigator.gpu.getPreferredCanvasFormat();
  ctx.configure({ device, format, alphaMode: 'opaque' });
  let wasm: MxoWasm | undefined;
  if (!features.length) wasm = await MxoWasm.load();
  chars = new CharacterRenderer(device, format, { decodeBC: wasm ? (f, d, w, h) => wasm!.decodeBC(f, d, w, h) : undefined, cullBackFaces: params.get('cull') !== '0' });
  requestAnimationFrame(frame);
}

async function useInstall(fs: InstallFS): Promise<void> {
  const t0 = performance.now();
  store = await AssetStore.open(fs);
  lib = new CharacterLibrary(store);
  log(`install: ${fs.label}, ${store.rez.records.size} resources (${Math.round(performance.now() - t0)} ms)`);
  if (!device) await initGpu();
  const which = params.get('moa') ? { moa: parseInt(params.get('moa')!, 16) } : params.get('rsi') ? { hex: params.get('rsi')! } : params.has('lineup') ? 'lineup' : { preset: Number(params.get('preset') ?? 0) };
  if (which === 'lineup') await lineup();
  else if ('moa' in which) await show(() => lib!.loadMoa(which.moa!));
  else if ('hex' in which) await show(() => lib!.loadRsi(hexBytes(which.hex!)));
  else await selectPreset(which.preset!);
}

function hexBytes(h: string): Uint8Array { const s = h.replace(/[^0-9a-f]/gi, ''); return new Uint8Array(s.match(/../g)?.map((x) => parseInt(x, 16)) ?? []); }

async function selectPreset(i: number): Promise<void> {
  if (!lib) return;
  if (i < PLAYERS.length) { const v = PLAYERS[i][1]; setRsiFields(v); await show(() => lib!.loadRsi(v)); }
  else await show(() => lib!.loadMoa(NPCS[i - PLAYERS.length][1]));
}

function clearAll(): void { if (!chars) return; for (const c of [...chars.characters]) chars.remove(c); focus = undefined; }

async function show(load: () => Promise<CharacterModel>): Promise<void> {
  if (!chars) return;
  const t0 = performance.now();
  let model: CharacterModel;
  try { model = await load(); } catch (e) { log('load failed: ' + (e as Error).message); throw e; }
  clearAll();
  focus = chars.add(model, { position: [0, 0, 0], yaw: 0 });
  await focus.ready;
  focus.setSpeed(speed);
  stats.loadMs = Math.round(performance.now() - t0);
  orbit.target = [0, (model.max[1] - model.min[1]) * 0.55, 0];
  fillClips(model);
  log(`${model.name}: ${model.rig.bones.length} bones, ${model.pieces.length} pieces, ${model.textures.size} textures, ${model.clips.length} clips, ${stats.loadMs} ms` + (model.notes.length ? ` (${model.notes.join('; ')})` : ''));
  if (model.source.rsi) $<HTMLInputElement>('rsiHex').value = [...encodeRsi(model.source.rsi)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Two players from RSI values and three NPCs side by side, each at a different speed. */
async function lineup(): Promise<void> {
  if (!chars || !lib) return;
  const t0 = performance.now();
  const looks: (() => Promise<CharacterModel>)[] = [
    () => lib!.loadRsi(PLAYERS[0][1]), () => lib!.loadRsi(PLAYERS[1][1]),
    () => lib!.loadMoa(0x58000989), () => lib!.loadMoa(0x04000556), () => lib!.loadMoa(0x0400055d),
  ];
  const models = await Promise.all(looks.map((f) => f()));
  clearAll();
  const speeds = [0, 180, 0, 600, 180];
  models.forEach((m, i) => {
    const c = chars!.add(m, { position: [(i - 2) * 110, 0, 0], yaw: 0 });
    c.ready.then(() => c.setSpeed(speeds[i]));
    if (i === 0) focus = c;
  });
  await Promise.all(chars.characters.map((c) => c.ready));
  stats.loadMs = Math.round(performance.now() - t0);
  orbit.target = [0, 95, 0]; orbit.dist = 620;
  if (focus) fillClips(focus.model);
  log(`line-up: ${models.map((m) => m.name).join(', ')} (${stats.loadMs} ms)`);
}

function fillClips(m: CharacterModel): void {
  const f = $<HTMLInputElement>('filter').value.toLowerCase();
  const sel = $<HTMLSelectElement>('clips');
  sel.innerHTML = '';
  for (const n of m.clips.filter((c) => !f || c.toLowerCase().includes(f)).slice(0, 2000)) sel.add(new Option(n, n));
}

function setRsiFields(v: RsiValues): void {
  for (const k of ['sex', 'body', ...RSI_FIELDS]) { const el = document.getElementById('rsi_' + k) as HTMLInputElement | null; if (el) el.value = String((v as any)[k] ?? 0); }
}
function rsiFromFields(): RsiValues {
  const v: any = {};
  for (const k of ['sex', 'body', ...RSI_FIELDS]) v[k] = Number((document.getElementById('rsi_' + k) as HTMLInputElement).value) || 0;
  return v;
}

function frame(): void {
  requestAnimationFrame(frame);
  const now = performance.now();
  const dt = Math.min(0.1, (now - (frame as any).last || 16) / 1000);
  (frame as any).last = now;
  renderFrame(dt);
}

/** Advance animations by dt and draw one frame (also driven directly by chars.tick when rAF is throttled). */
function renderFrame(dt: number): void {
  if (!device || !ctx || !chars) return;
  stats.fps = stats.fps * 0.95 + (1 / Math.max(dt, 1e-3)) * 0.05;
  const t0 = performance.now();
  if ($<HTMLInputElement>('spin').checked && focus) focus.yaw += dt * 0.6;
  chars.update(dt);
  const w = Math.max(1, Math.floor(canvas.clientWidth * devicePixelRatio)), h = Math.max(1, Math.floor(canvas.clientHeight * devicePixelRatio));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  if (!depth || depth.width !== w || depth.height !== h) { depth?.destroy(); depth = device.createTexture({ size: [w, h], format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT }); }
  const cam = orbitCamera();
  const vp = mul4(perspectiveReversedLH(0.8, w / h, 5), viewLH(cam));
  const enc = device.createCommandEncoder();
  const pass = enc.beginRenderPass({
    colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0.07, 0.1, 0.08, 1] }],
    depthStencilAttachment: { view: depth.createView(), depthLoadOp: 'clear', depthClearValue: 0, depthStoreOp: 'discard' },
  });
  const r = chars.draw(pass, vp, cam.pos);
  pass.end();
  device.queue.submit([enc.finish()]);
  stats.cpuMs = performance.now() - t0; stats.draws = r.drawCalls; stats.tris = r.triangles;
  drawHud();
}

function orbitCamera(): Camera {
  const cam: Camera = { pos: [0, 0, 0], yaw: orbit.yaw, pitch: orbit.pitch };
  const { f } = cameraBasis(cam);
  cam.pos = [orbit.target[0] - f[0] * orbit.dist, orbit.target[1] - f[1] * orbit.dist, orbit.target[2] - f[2] * orbit.dist];
  return cam;
}

function drawHud(): void {
  if (!focus) { hud.textContent = 'no model'; return; }
  const m = focus.model;
  const tris = m.pieces.reduce((a, p) => a + p.lod.indices.length / 3, 0);
  const layers = focus.player.activeLayers.map((l) => `  ${l.name.padEnd(22)} t=${l.time.toFixed(2)}s w=${l.weight.toFixed(2)}`).join('\n');
  const cur = focus.player.current;
  hud.textContent = [
    m.name,
    `bones ${m.rig.bones.length} (body ${m.rig.bodyCount})  pieces ${m.pieces.length}  tris ${tris}`,
    `textures ${m.textures.size}  clips ${m.clips.length}  load ${stats.loadMs} ms`,
    `size ${(m.max[1] - m.min[1]).toFixed(0)} units tall, ground offset ${m.groundOffset.toFixed(1)}`,
    `state ${focus.locomotionState}  speed ${speed} u/s`,
    cur ? `clip ${cur.name}: ${cur.duration.toFixed(3)} s, natural speed ${cur.naturalSpeed.toFixed(0)} u/s, ${cur.tracks.length} tracks, ${cur.events.length} events` : '',
    layers,
    `characters ${chars?.characters.length ?? 0}  draws ${stats.draws}  tris ${stats.tris}`,
    `fps ${stats.fps.toFixed(0)}  cpu ${stats.cpuMs.toFixed(2)} ms  gpu mem ${((chars?.gpuBytes ?? 0) / 1048576).toFixed(1)} MiB`,
  ].filter(Boolean).join('\n');
}

// ------------------------------------------------------------------ UI wiring
const presetSel = $<HTMLSelectElement>('preset');
[...PLAYERS.map((p) => p[0]), ...NPCS.map(([n, r]) => `${n} (${r.toString(16).padStart(8, '0')})`)].forEach((n, i) => presetSel.add(new Option(n, String(i))));
presetSel.onchange = () => selectPreset(Number(presetSel.value));
const rsiBox = $('rsi');
for (const k of ['sex', 'body', ...RSI_FIELDS]) {
  const l = document.createElement('label');
  l.textContent = k.replace('color', 'col');
  const inp = document.createElement('input'); inp.type = 'number'; inp.min = '0'; inp.max = '63'; inp.value = '0'; inp.id = 'rsi_' + k;
  l.appendChild(inp); rsiBox.appendChild(l);
}
$('loadRsi').onclick = () => lib && show(() => lib!.loadRsi(rsiFromFields()));
$('loadMoa').onclick = () => lib && show(() => lib!.loadMoa(parseInt($<HTMLInputElement>('moa').value, 16)));
$('loadHex').onclick = () => { if (!lib) return; const b = hexBytes($<HTMLInputElement>('rsiHex').value); setRsiFields(decodeRsi(b)); show(() => lib!.loadRsi(b)); };
$('lineup').onclick = () => lineup();
const speedEl = $<HTMLInputElement>('speed');
const setSpeed = (v: number) => { speed = v; speedEl.value = String(v); $('speedV').textContent = String(v); for (const c of chars?.characters ?? []) if (c === focus || chars!.characters.length === 1) c.setSpeed(v); };
speedEl.oninput = () => setSpeed(Number(speedEl.value));
document.querySelectorAll<HTMLButtonElement>('[data-speed]').forEach((b) => { b.onclick = () => setSpeed(Number(b.dataset.speed)); });
$('filter').oninput = () => focus && fillClips(focus.model);
const playSelected = async () => {
  const name = $<HTMLSelectElement>('clips').value;
  if (!focus || !name) return;
  const ok = await focus.play(name, { loop: $<HTMLInputElement>('loop').checked, fade: 0.2 });
  log(ok ? `play ${name}` : `${name}: not available for this model`);
};
$('play').onclick = playSelected;
$('clips').ondblclick = playSelected;
$('stop').onclick = () => focus?.stopClip();

let drag: { x: number; y: number; button: number } | undefined;
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, button: e.button }; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener('pointerup', () => { drag = undefined; });
canvas.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  drag.x = e.clientX; drag.y = e.clientY;
  if (drag.button === 2) {
    const { r } = cameraBasis({ pos: [0, 0, 0], yaw: orbit.yaw, pitch: 0 });
    const s = orbit.dist / 600;
    orbit.target = [orbit.target[0] - r[0] * dx * s, orbit.target[1] + dy * s, orbit.target[2] - r[2] * dx * s];
  } else {
    orbit.yaw += dx * 0.008;
    orbit.pitch = Math.max(-1.4, Math.min(1.4, orbit.pitch - dy * 0.006));
  }
});
canvas.addEventListener('wheel', (e) => { orbit.dist = Math.max(60, Math.min(5000, orbit.dist * Math.exp(e.deltaY * 0.001))); e.preventDefault(); }, { passive: false });

$('pick').onclick = async () => {
  // [platform] the directory picker, or <input webkitdirectory> where there is none
  const f = await pickInstallFolder({ forceInput: params.get('picker') === 'input', directoryHandle: (d) => new DirectoryHandleFS(d) });
  if (f) await useInstall(f);
};
void checkWebGPU().then((g) => { if (!g.ok) showFatal(webgpuMessage(g)); });
const devBtn = $<HTMLButtonElement>('dev');
devBtn.onclick = () => useInstall(new HttpRangeFS());
fetch('/install/rezmap.ltb', { method: 'HEAD' }).then((r) => {
  if (!r.ok) return;
  devBtn.hidden = false;
  if (!params.has('manual')) useInstall(new HttpRangeFS()).catch((e) => log('error: ' + (e as Error).message));
}).catch(() => {});

(window as any).chars = {
  state, orbit, show, lineup, selectPreset, setSpeed,
  get lib() { return lib; }, get renderer() { return chars; }, get focus() { return focus; },
  loadMoa: (rid: number) => show(() => lib!.loadMoa(rid)),
  loadRsi: (v: RsiValues | string) => show(() => lib!.loadRsi(typeof v === 'string' ? hexBytes(v) : v)),
  play: (name: string, loop = false) => focus?.play(name, { loop }),
  /** Advance n frames of dt seconds synchronously (hidden tabs throttle requestAnimationFrame). */
  tick: (dt = 1 / 60, n = 1) => { for (let i = 0; i < n; i++) renderFrame(dt); },
};

/** H toggles the panels (clean screenshots); ?clean starts hidden. */
const togglePanels = (show?: boolean) => { for (const id of ['panel', 'hud']) { const el = $(id); el.style.display = (show ?? el.style.display === 'none') ? '' : 'none'; } };
if (params.has('clean')) togglePanels(false);
addEventListener('keydown', (e) => { if (e.key === 'h' && !(e.target instanceof HTMLInputElement)) togglePanels(); });
(window as any).chars.togglePanels = togglePanels;
