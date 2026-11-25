/**
 * Stage 2: the browser client in the world. Log in through the proxy, pick a character, load the .metr the server
 * names (RPC 06), say the map is loaded (RPC 05), spawn where the server's self-view creation puts us, walk and send
 * our position (03 self-view updates), and show the server's side of it: its ?sector answer, what it relays to the
 * dev observer character, and (dev only) the position it saved in the disposable database.
 */
import { AssetStore } from './assets';
import type { SectorInfo } from './formats/metr';
import { ProxyClient } from './net/client';
import { RPC, findStateUpdates, parseChat, parseLoadWorld, parsePosition, selfMoveViewList, yawToByte } from './net/protocol';
import { Renderer } from './render/renderer';
import { Camera, cameraBasis } from './render/math';
import { DirectoryHandleFS, HttpRangeFS, InstallFS } from './vfs';
import { MxoWasm } from './wasm';
import { loadDistrict, loadWorldIndex, nearestSectors } from './world/district';
import { mountHud, type Hud } from './ui';

type V3 = [number, number, number];
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('c');
const hud = $('hud');
const logEl = $('log');
const params = new URLSearchParams(location.search);
const lines: string[] = [];
const log = (s: string) => {
  const line = `${new Date().toISOString().slice(11, 23)} ${s}`;
  lines.push(line);
  logEl.textContent = lines.slice(-40).reverse().join('\n');
  console.log('[play]', s);
};

const EYE = 165;          // eye height above the feet, world units (~cm)
const WALK = 450, RUN = 1600;
const SEND_MS = 100;      // position updates at 10 Hz while moving

let store: AssetStore | undefined;
let renderer: Renderer | undefined;
let wasm: MxoWasm | undefined;
let client: ProxyClient | undefined;
let gameHud: Hud | undefined;
const cam: Camera = { pos: [0, 2000, 0], yaw: 0, pitch: -0.1 };
let fly = false;

const net = {
  user: '', handle: '', charId: 0, metr: '', env: '',
  spawn: null as V3 | null, feet: null as V3 | null,
  inWorld: false, movesSent: 0, lastSent: null as V3 | null, lastSentAt: 0,
  serverSays: null as null | { text: string; at: number },
  sector: null as null | { text: string; at: number },
  observed: null as null | { pos: V3; yaw?: number; at: number; count: number },
  observerView: null as number | null,
  saved: null as null | { X: number; Y: number; Z: number; at: number },
  others: new Map<number, { name: string; pos: V3 | null; seen: number; moved?: number }>(),
  sectors: [] as SectorInfo[],
  loaded: null as unknown,
};
const state = { net, lines, e2e: null as unknown };
(window as any).mxoPlay = { state, cam, get client() { return client; }, walkTo, askServer, saveAndCheck, e2e };

$<HTMLInputElement>('url').value = params.get('proxy') ?? `ws://${location.host}/proxy/ws`;
$<HTMLInputElement>('user').value = params.get('user') ?? 'webrunner';
const devBase = () => $<HTMLInputElement>('url').value.replace(/^ws/, 'http').replace(/\/ws$/, '');

// ---------------------------------------------------------------- install
async function useInstall(fs: InstallFS) {
  wasm ??= await MxoWasm.load();
  renderer ??= await Renderer.create(canvas);
  store = await AssetStore.open(fs);
  $('install').textContent = `install: ${fs.label}`;
  log(`install: ${fs.label} (${store.rez.records.size} records)`);
}

// ---------------------------------------------------------------- login → character select → world
async function login() {
  client?.close();
  const url = $<HTMLInputElement>('url').value;
  client = await ProxyClient.connect(url);
  gameHud?.destroy();
  gameHud = mountHud($('ui'), client, { get store() { return store; }, position: () => net.feet, yaw: () => cam.yaw });
  log(`proxy: session ${client.hello!.session}${client.hello!.dev ? ', disposable dev server' : ''}${client.hello!.observer ? ', observer ' + client.hello!.observer : ''}`);
  client.on((e) => {
    if (e.t === 'problem') log(`problem (${e.src}): ${e.text}`);
    if (e.t === 'error') log(`proxy error: ${e.text}`);
    if (e.t === 'creation') onCreation(e);
    if (e.t === 'view' && e.src === 'observer' && net.observerView != null) onObserverView(client!.views[client!.views.length - 1].bytes);
    if (e.t === 'view' && e.src === 'self') onOwnView(client!.views[client!.views.length - 1].bytes);
    if (e.t === 'rpc' && e.src === 'self') {
      const r = client!.rpcs[client!.rpcs.length - 1];
      const chat = r && parseChat(r.bytes);
      if (chat) {
        net.serverSays = { text: chat.text, at: performance.now() };
        if (/^(Sector |No sector)/.test(chat.text)) net.sector = net.serverSays;
        log(`server: ${chat.text}`);
      }
    }
  });
  net.user = $<HTMLInputElement>('user').value;
  const auth = await client.login(net.user, $<HTMLInputElement>('pass').value);
  log(`auth: user ${auth.userId}, ${auth.characters.length} characters`);
  const box = $('chars');
  box.innerHTML = '';
  for (const c of auth.characters) {
    const b = document.createElement('button');
    b.textContent = `${c.handle} (${c.charId})`;
    b.onclick = () => enterWorld(c.charId, c.handle).catch((e) => log('error: ' + (e as Error).message));
    box.append(b);
  }
  return auth;
}

async function enterWorld(charId: number, handle: string) {
  if (!client || !store || !renderer || !wasm) throw new Error('connect and open an install first');
  net.charId = charId; net.handle = handle;
  log(`select ${handle}: margin load…`);
  const t0 = performance.now();
  for (let attempt = 0; ; attempt++) {
    try { await client.select(charId); break; } catch (e) {
      // The server releases a character 30 s after its last UDP packet (no instant logout without the jack-out).
      if (!/already in use/i.test((e as Error).message) || attempt >= 10) throw e;
      log(`${handle} is still in use on the server (a previous session); retrying in 5 s…`);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
  log(`world session up (${(performance.now() - t0).toFixed(0)} ms); waiting for the server's world load (RPC 06)`);
  const world = await client.waitFor(() => {
    for (const r of client!.rpcs) if (r.src === 'self') { const w = parseLoadWorld(r.bytes); if (w) return w; }
    return null;
  }, 'RPC 06 (load world)');
  net.metr = world.metr; net.env = world.env;
  log(`server says load ${world.metr}${world.env ? ' (' + world.env + ')' : ''}`);
  net.sectors = await loadWorldIndex(store, world.metr);

  client.rpc(RPC.spawnReady);
  log('sent 05 CLIENT_SPAWN_READY; waiting for the self spawn');
  const self = await client.waitFor(() => client!.creations.find((c) => c.src === 'self' && c.view === 2), 'the self-view creation');
  const spawn = parsePosition(self.attrs.Position);
  if (!spawn) throw new Error('self creation has no Position');
  net.spawn = spawn; net.feet = [...spawn]; net.inWorld = false; net.lastSent = [...spawn];
  cam.pos = [spawn[0], spawn[1] + EYE, spawn[2]];
  log(`spawned at ${fmt(spawn)} (server-given, view 2 creation, ${Object.keys(self.attrs).length} attributes)`);

  const here = sectorAt(spawn) ?? net.sectors[0];
  const pick = nearestSectors(net.sectors, here, Number($<HTMLInputElement>('count').value) || 49);
  log(`loading ${pick.length} sectors around ${here.name}…`);
  const t1 = performance.now();
  const g = await loadDistrict(store, wasm, net.sectors, { sectors: pick.map((s) => s.index), includeProps: true });
  renderer.setGeometry(g);
  const queue = [...g.textures];
  const worker = async () => {
    for (let rid; (rid = queue.pop()) !== undefined;) {
      if (!store!.has(rid) || renderer!.hasTexture(rid)) continue;
      renderer!.addTexture(rid, await store!.read(rid), wasm!);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  net.loaded = { sector: here.name, sectors: pick.length, triangles: g.stats.triangles, ms: Math.round(performance.now() - t1) };
  log(`loaded ${g.stats.triangles.toLocaleString()} tris in ${(performance.now() - t1).toFixed(0)} ms`);

  client.rpc(RPC.loadingComplete);
  cam.pos = [spawn[0], spawn[1] + EYE, spawn[2]];
  net.inWorld = true; // only now does movement go to the server
  cam.pitch = -0.08;
  $<HTMLButtonElement>('ask').disabled = false;
  $<HTMLButtonElement>('save').disabled = false;
  log('in world: walk with WASD; your position goes to the server at 10 Hz');
}

function sectorAt(p: V3) {
  return net.sectors.find((s) => p[0] >= s.min[0] && p[0] <= s.max[0] && p[2] >= s.min[2] && p[2] <= s.max[2]);
}

function onCreation(e: Extract<import('./net/client').ProxyEvent, { t: 'creation' }>) {
  const pos = parsePosition(e.attrs.Position);
  if (e.src === 'self' && e.view !== 2) {
    net.others.set(e.view, { name: e.name ?? `goid ${e.goid}`, pos, seen: performance.now() });
    if (e.name) log(`sees ${e.name} (view ${e.view}) at ${pos ? fmt(pos) : '?'}`);
  }
  if (e.src === 'observer' && e.name && e.name === net.handle) {
    net.observerView = e.view;
    log(`observer sees ${e.name} as its view ${e.view}, created at ${pos ? fmt(pos) : '?'}`);
    if (pos) net.observed = { pos, at: performance.now(), count: 0 };
  }
}

function onObserverView(section: Uint8Array) {
  const ups = findStateUpdates(section, net.observerView!);
  const last = ups[ups.length - 1];
  if (last?.pos) net.observed = { pos: last.pos, yaw: last.yaw, at: performance.now(), count: (net.observed?.count ?? 0) + ups.length };
}

/** Other players' (and NPCs') movement the server relays to us, for views we know the creation of. */
function onOwnView(section: Uint8Array) {
  for (const [view, o] of net.others) {
    const ups = findStateUpdates(section, view);
    const last = ups[ups.length - 1];
    if (last?.pos) { o.pos = last.pos; o.moved = performance.now(); }
  }
}

// ---------------------------------------------------------------- position → server
function sendPosition(force = false) {
  if (!client || !net.feet || !net.inWorld) return;
  const now = performance.now();
  const moved = !net.lastSent || Math.hypot(net.feet[0] - net.lastSent[0], net.feet[1] - net.lastSent[1], net.feet[2] - net.lastSent[2]) > 1;
  if (!force && (!moved || now - net.lastSentAt < SEND_MS)) return;
  client.view(selfMoveViewList(net.feet[0], net.feet[1], net.feet[2], yawToByte(cam.yaw)));
  net.lastSent = [...net.feet]; net.lastSentAt = now; net.movesSent++;
}

function askServer() { client?.chat('?sector'); }

async function saveAndCheck() {
  if (!client) return null;
  client.chat('?save');
  await new Promise((r) => setTimeout(r, 800));
  const r = await fetch(`${devBase()}/dev/position?handle=${encodeURIComponent(net.handle)}`);
  if (!r.ok) { log(`DB check unavailable (${r.status}): dev server only`); return null; }
  const p = await r.json();
  net.saved = { X: p.x, Y: p.y, Z: p.z, at: performance.now() };
  log(`server saved ${net.handle} at ${fmt([p.x, p.y, p.z])} (disposable DB)`);
  return net.saved;
}

/** Scripted walk: straight line to (x, z) at walking speed, sending updates as the keyboard path does. */
async function walkTo(x: number, z: number, speed = WALK) {
  if (!net.feet || !net.inWorld) throw new Error('not in world');
  const from: V3 = [...net.feet];
  const d = Math.hypot(x - from[0], z - from[2]);
  cam.yaw = Math.atan2(x - from[0], z - from[2]);
  const ms = (d / speed) * 1000;
  const t0 = performance.now();
  while (true) {
    const t = Math.min(1, (performance.now() - t0) / ms);
    net.feet = [from[0] + (x - from[0]) * t, from[1], from[2] + (z - from[2]) * t];
    cam.pos = [net.feet[0], net.feet[1] + EYE, net.feet[2]];
    sendPosition(t === 1);
    if (t === 1) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  return net.feet;
}

// ---------------------------------------------------------------- end-to-end check (?e2e)
async function e2e() {
  const out: Record<string, unknown> = { started: new Date().toISOString() };
  state.e2e = out;
  try {
    const auth = await login();
    const ch = auth.characters.find((c) => c.handle === (params.get('char') ?? 'WebRunner')) ?? auth.characters[0];
    out.characters = auth.characters.map((c) => c.handle);
    await enterWorld(ch.charId, ch.handle);
    out.metr = net.metr; out.spawn = net.spawn; out.loaded = net.loaded;
    if (client!.hello!.observer) {
      await client!.waitFor(() => net.observerView, 'the observer to see us', 15000).catch(() => null);
      out.observerView = net.observerView;
    }
    const [sx, , sz] = net.spawn!;
    await walkTo(sx + 600, sz);
    await walkTo(sx + 600, sz + 400);
    await new Promise((r) => setTimeout(r, 600));
    out.final = net.feet; out.movesSent = net.movesSent;
    if (net.observed) {
      const dd = Math.hypot(net.observed.pos[0] - net.feet![0], net.observed.pos[2] - net.feet![2]);
      out.observerRelayed = { pos: net.observed.pos, updates: net.observed.count, distanceFromClient: +dd.toFixed(3) };
    }
    const t = performance.now();
    askServer();
    const reply = await client!.waitFor(() => (net.serverSays && net.serverSays.at >= t ? net.serverSays : null), 'the ?sector reply', 8000).catch(() => null);
    out.sector = reply?.text ?? null;
    const saved = await saveAndCheck();
    if (saved) out.saved = { pos: [saved.X, saved.Y, saved.Z], distanceFromClient: +Math.hypot(saved.X - net.feet![0], saved.Z - net.feet![2]).toFixed(3) };
    out.problems = [...client!.problems];
    out.pass = !!(out.saved && (out.saved as any).distanceFromClient < 1 && (!client!.hello!.observer || (out.observerRelayed && (out.observerRelayed as any).distanceFromClient < 1)));
    if (params.get('e2e') === 'relog') {
      // Log out and back in: the server should spawn us where we walked to. It releases a character only after
      // 30 s without UDP (there's no instant logout without the 30 s jack-out), so wait that out first.
      const final = net.feet!;
      client!.close();
      log('relog: waiting 35 s for the server to release the character…');
      await new Promise((r) => setTimeout(r, 35000));
      net.observerView = null; net.observed = null; net.others.clear();
      await login();
      await enterWorld(ch.charId, ch.handle);
      out.relogSpawn = net.spawn;
      out.relogDistance = +dist(net.spawn!, final).toFixed(3);
      out.pass = out.pass && (out.relogDistance as number) < 1;
    }
  } catch (e) {
    out.error = (e as Error).message;
    out.pass = false;
  }
  out.finished = new Date().toISOString();
  log('e2e: ' + JSON.stringify(out));
  return out;
}

// ---------------------------------------------------------------- input and frame loop
const keys = new Set<string>();
addEventListener('keydown', (e) => { keys.add(e.code); if (e.code === 'KeyF') { fly = !fly; log(fly ? 'fly (not sent)' : 'walk'); } });
addEventListener('keyup', (e) => keys.delete(e.code));
canvas.addEventListener('click', () => canvas.requestPointerLock());
addEventListener('mousemove', (e) => {
  if (document.pointerLockElement !== canvas) return;
  cam.yaw += e.movementX * 0.0025;
  cam.pitch = Math.max(-1.5, Math.min(1.5, cam.pitch - e.movementY * 0.0025));
});

function move(dt: number) {
  const { f, r } = cameraBasis(cam);
  const run = keys.has('ShiftLeft') || keys.has('ShiftRight');
  const v = (run ? RUN : WALK) * dt * (fly ? 4 : 1);
  const fw: V3 = fly ? f : norm([f[0], 0, f[2]]);
  let dx = 0, dy = 0, dz = 0;
  if (keys.has('KeyW')) { dx += fw[0]; dy += fw[1]; dz += fw[2]; }
  if (keys.has('KeyS')) { dx -= fw[0]; dy -= fw[1]; dz -= fw[2]; }
  if (keys.has('KeyD')) { dx += r[0]; dz += r[2]; }
  if (keys.has('KeyA')) { dx -= r[0]; dz -= r[2]; }
  if (fly && keys.has('Space')) dy += 1;
  if (fly && keys.has('KeyC')) dy -= 1;
  cam.pos = [cam.pos[0] + dx * v, cam.pos[1] + dy * v, cam.pos[2] + dz * v];
  if (!fly && net.feet && net.inWorld) {
    net.feet = [cam.pos[0], net.feet[1], cam.pos[2]]; // no ground collision yet: walk at the spawn height
    cam.pos[1] = net.feet[1] + EYE;
    sendPosition();
  }
}
const norm = (a: V3): V3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const fmt = (p: number[]) => p.map((v) => v.toFixed(1)).join(', ');
/** Named views by distance, one per name (views come and go with range; deletes aren't tracked yet, so keep the latest). */
function nearby(f: V3 | null) {
  if (!f) return [];
  const byName = new Map<string, { name: string; pos: V3 | null; seen: number; moved?: number }>();
  for (const o of net.others.values()) {
    const prev = byName.get(o.name);
    if (o.pos && (!prev || Math.max(o.seen, o.moved ?? 0) > Math.max(prev.seen, prev.moved ?? 0))) byName.set(o.name, o);
  }
  return [...byName.values()].sort((a, b) => dist(a.pos!, f) - dist(b.pos!, f));
}
const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const wrap = (t: string) => t.replace(/(.{1,64})(\s|$)/g, '$1\n    ').trimEnd();
const age = (t: number) => `${((performance.now() - t) / 1000).toFixed(1)} s ago`;

let last = performance.now();
function frame(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  move(dt);
  if (renderer) {
    if (canvas.width !== canvas.clientWidth * devicePixelRatio || canvas.height !== canvas.clientHeight * devicePixelRatio) {
      canvas.width = canvas.clientWidth * devicePixelRatio;
      canvas.height = canvas.clientHeight * devicePixelRatio;
    }
    renderer.render(cam, canvas);
  }
  const o = net.observed, f = net.feet;
  hud.textContent = [
    client ? `proxy ${client.open ? 'open' : 'closed'}  session ${client.hello?.session ?? '?'}  rpcs in ${client.rpcs.length}  views in ${client.views.length}` : 'not connected',
    net.handle ? `character ${net.handle} (${net.charId})` : '',
    net.metr ? `world (RPC 06) ${net.metr.split('/').pop()}` : '',
    net.spawn ? `spawn (server) ${fmt(net.spawn)}` : '',
    f ? `you            ${fmt(f)}  yaw ${yawToByte(cam.yaw)}${fly ? '  [fly: not sent]' : ''}` : '',
    f ? `sent ${net.movesSent} position updates${net.lastSent ? '; last ' + fmt(net.lastSent) : ''}` : '',
    o ? `observer sees  ${fmt(o.pos)}  Δ ${f ? Math.hypot(o.pos[0] - f[0], o.pos[2] - f[2]).toFixed(1) : '?'}  (${o.count} relayed, ${age(o.at)})` : '',
    net.saved ? `DB saved       ${fmt([net.saved.X, net.saved.Y, net.saved.Z])}  (${age(net.saved.at)})` : '',
    net.sector ? `server ?sector: ${wrap(net.sector.text)}  (${age(net.sector.at)})` : '',
    net.serverSays && net.serverSays !== net.sector ? `server: ${net.serverSays.text.slice(0, 90)}` : '',
    ...nearby(f).slice(0, 4)
      .map((x) => `nearby ${x.name} at ${fmt(x.pos!)}${x.moved ? '  (moved ' + age(x.moved) + ')' : ''}`),
    client?.problems.length ? `problems: ${client.problems.length}` : '',
  ].filter(Boolean).join('\n');
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ---------------------------------------------------------------- wiring
$('pick').addEventListener('click', async () => {
  if (!('showDirectoryPicker' in window)) { log('this browser has no directory picker; use the dev server route'); return; }
  const dir = await (window as any).showDirectoryPicker({ mode: 'read' });
  await useInstall(new DirectoryHandleFS(dir));
});
$('login').addEventListener('click', () => login().catch((e) => log('error: ' + (e as Error).message)));
$('ask').addEventListener('click', () => askServer());
$('save').addEventListener('click', () => saveAndCheck());

fetch('/install/rezmap.ltb', { method: 'HEAD' }).then(async (r) => {
  if (!r.ok) return;
  await useInstall(new HttpRangeFS());
  if (params.has('e2e')) await e2e();
}).catch((e) => log('error: ' + (e as Error).message));
