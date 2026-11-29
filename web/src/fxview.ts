/**
 * Dev-only FX viewer (fx.html; not a build input): plays one effect from the install on a loop around a placeholder
 * body, with an orbit camera. `?fx=fx_handcombat_Hit_HF_power` or `?id=280005b9`; optional `&yaw=deg`, `&dist=cm`,
 * `&pitch=deg`, `&speed=x`. Drag to orbit, wheel to zoom. `window.fxview` exposes the renderer and its stats.
 */
import { HttpRangeFS } from './vfs';
import { AssetStore } from './assets';
import { FxLibrary } from './combat/fxlib';
import { Renderer } from './render/renderer';
import { FxRenderer } from './render/fx';
import { MarkerRenderer } from './render/markers';
import { FX_KEY_TYPES } from './formats/fxb';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);
const canvas = $<HTMLCanvasElement>('c');
const info = $('info');

/** The anchor: a character's server position (feet + 95). */
const ANCHOR: [number, number, number] = [0, 95, 0];

async function main() {
  const store = await AssetStore.open(new HttpRangeFS());
  const lib = await FxLibrary.load(store);
  const renderer = await Renderer.create(canvas);
  const fx = new FxRenderer(renderer.device, renderer.colorFormat, store, lib, { supportsBC: renderer.supportsBC });
  const body = new MarkerRenderer(renderer.device, renderer.colorFormat);
  body.add(1, { kind: 'player' });
  body.update(1, { pos: ANCHOR, yaw: 0 });
  renderer.drawables.add(body);
  renderer.drawables.add(fx);

  const names = [...lib.pack.names.keys()].map((id) => lib.name(id)!).filter(Boolean).sort();
  $('names').innerHTML = names.map((n) => `<option value="${n}">`).join('');

  let current: number | undefined, handle: number | undefined, playedAt = 0;
  const yaw = ((Number(params.get('yaw')) || 0) * Math.PI) / 180;
  const speed = Number(params.get('speed')) || 1;
  const resolve = (s: string) => {
    s = s.trim();
    if (/^(0x)?[0-9a-f]{8}$/i.test(s)) return parseInt(s.replace(/^0x/i, ''), 16) >>> 0;
    return lib.find(s);
  };
  const play = (s: string | number) => {
    const id = typeof s === 'number' ? s : resolve(s);
    if (handle !== undefined) fx.stop(handle);
    current = id;
    handle = id === undefined ? undefined : fx.play(id, { position: ANCHOR, yaw });
    playedAt = performance.now();
    const e = id !== undefined ? lib.effect(id) : undefined;
    const counts = new Map<string, number>();
    for (const k of e?.keys ?? []) { const n = FX_KEY_TYPES[k.type] ?? `t${k.type}`; counts.set(n, (counts.get(n) ?? 0) + 1); }
    $<HTMLInputElement>('fx').value = id !== undefined ? lib.name(id) ?? id.toString(16) : String(s);
    describe = e ? `${lib.name(id!)} 0x${id!.toString(16)}  ${e.duration.toFixed(2)} s  ${[...counts].map(([k, v]) => `${k}×${v}`).join(' ')}${handle === undefined ? '  (nothing visual)' : ''}` : `not found: ${s}`;
    return handle;
  };
  let describe = '';
  $('play').addEventListener('click', () => play($<HTMLInputElement>('fx').value));
  $('fx').addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') play($<HTMLInputElement>('fx').value); });
  $<HTMLInputElement>('body').addEventListener('change', (e) => {
    if ((e.target as HTMLInputElement).checked) renderer.drawables.add(body); else renderer.drawables.delete(body);
  });

  // orbit camera around the anchor
  const orbit = { yaw: Math.PI + ((Number(params.get('cyaw')) || 20) * Math.PI) / 180, pitch: (-(Number(params.get('pitch')) || 12) * Math.PI) / 180, dist: Number(params.get('dist')) || 450 };
  let drag: { x: number; y: number } | undefined;
  canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointerup', () => { drag = undefined; });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    orbit.yaw += (e.clientX - drag.x) * 0.006; orbit.pitch = Math.max(-1.4, Math.min(1.4, orbit.pitch - (e.clientY - drag.y) * 0.006));
    drag = { x: e.clientX, y: e.clientY };
  });
  canvas.addEventListener('wheel', (e) => { orbit.dist = Math.max(50, Math.min(5000, orbit.dist * Math.exp(e.deltaY * 0.001))); e.preventDefault(); }, { passive: false });

  let paused = false, last = performance.now();
  const frame = () => {
    const now = performance.now();
    const dt = Math.min(0.1, (now - last) / 1000) * speed;
    last = now;
    if (!paused) fx.update(dt);
    if (current !== undefined && $<HTMLInputElement>('loop').checked && fx.stats.active === 0 && now - playedAt > 300) play(current);
    const w = Math.floor(canvas.clientWidth * devicePixelRatio), h = Math.floor(canvas.clientHeight * devicePixelRatio);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    // forward (sin yaw cos pitch, sin pitch, cos yaw cos pitch); the eye sits behind the target along it
    const cp = Math.cos(orbit.pitch), f = [Math.sin(orbit.yaw) * cp, Math.sin(orbit.pitch), Math.cos(orbit.yaw) * cp];
    const target = [ANCHOR[0], ANCHOR[1] - 10, ANCHOR[2]];
    const cam = { pos: [target[0] - f[0] * orbit.dist, target[1] - f[1] * orbit.dist, target[2] - f[2] * orbit.dist] as [number, number, number], yaw: orbit.yaw, pitch: orbit.pitch };
    renderer.render(cam, canvas);
    const s = fx.stats;
    info.textContent = `${describe}\nactive ${s.active}  sprites ${s.sprites}  particles ${s.particles}  drawn ${s.drawn}  textures ${s.textures}  failures ${s.failures}`;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  (window as any).fxview = {
    fx, lib, store, renderer, orbit, play,
    get stats() { return { ...fx.stats }; },
    pause(p = true) { paused = p; },
    /** Advance the simulation by `seconds` in small steps (for deterministic screenshots). */
    advance(seconds: number) { for (let t = 0; t < seconds; t += 1 / 60) fx.update(1 / 60); },
    loop(on: boolean) { $<HTMLInputElement>('loop').checked = on; },
  };
  const first = params.get('id') ?? params.get('fx');
  if (first) play(first);
  else info.textContent = 'type an effect name (e.g. fx_handcombat_Hit_HF_power) or ?fx= / ?id= in the URL';
}

main().catch((e) => { info.textContent = 'error: ' + (e as Error).message; console.error(e); });
