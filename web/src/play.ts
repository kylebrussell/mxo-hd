/**
 * The browser client in the world (Stages 2 and 4). Log in through the proxy, pick a character, load the .metr the
 * server names (RPC 06), say the map is loaded (RPC 05), spawn where the server's self-view creation puts us, walk on
 * the district's nav mesh (ground, walls, falls) and send our position (03 self-view updates).
 *
 * Stage 4: every 03 list is parsed entry by entry (src/net/views.ts) into an entity store (src/game/entities.ts):
 * other players, NPCs and objects appear as placeholder markers (src/render/markers.ts) with nameplates, move with
 * interpolation and disappear on view delete. The dev observer's stream goes through a second store, which is how the
 * e2e run checks what the server relays about us.
 *
 * Avatars (docs/AVATARS.md): entities with an RSIDescription are drawn as Stage 3 characters (src/game/avatars.ts),
 * our own from the self-view creation (third person, V); markers stay as the fallback.
 */
import { AssetStore } from './assets';
import { WORLDS, type SectorInfo } from './formats/metr';
import { ProxyClient } from './net/client';
import { RPC, parseChat, parseLoadWorld, parsePosition, selfMoveViewList, yawToByte, byteToYaw, unhex } from './net/protocol';
import { hintFrom } from './net/views';
import { Entity, EntityStore } from './game/entities';
import { Nameplates, Plate } from './game/nameplates';
import { MarkerRenderer } from './render/markers';
import { Avatars } from './game/avatars';
import { PlateOcclusion } from './game/occlusion';
import { Renderer } from './render/renderer';
import { Camera, cameraBasis } from './render/math';
import { DirectoryHandleFS, HttpRangeFS, InstallFS } from './vfs';
import { MxoWasm } from './wasm';
import { loadWorldIndex, nearestSectors } from './world/district';
import { World } from './world/world';
import { SettingsPanel } from './render/settings-panel';
import { worldQuality } from './render/settings';
import { NavHit, NavWorld, POSITION_ABOVE_FLOOR, parseNav, type NavPolygon } from './world/nav';
import { loadSectorNav } from './world/interior-nav';
import { WorldObjects, staticUseRecord, doorStateName } from './world/objects';
import { indoorCheck } from './world/objects-e2e';
import { mountHud, type Hud } from './ui';
import { mountCombat, type CombatMount } from './combat/mount';
import { fightE2e } from './combat/e2e';
import { SettingsStore } from './render/settings';
import { BindingStore } from './input/bindings';
import { InputManager } from './input/manager';
import { bindHudActions } from './input/hud-actions';
import { InputPanel } from './input/panel';
import { FocusRing } from './input/focus-ring';
import { TouchControls, isTouchDevice } from './input/touch';
import { VirtualGamepad } from './input/gamepad-shim';
import { padE2e } from './input/e2e';
import { checkWebGPU, showFatal, webgpuMessage } from './platform/fallback';
import { pickInstallFolder } from './platform/filelist-fs';
import { applyMobileDefaults } from './platform/device';
import { showSplash, splashEnabled } from './platform/splash';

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

/** Eye height above the server position (which is 95 above the floor): eyes about 165 above the floor. */
const EYE = 70;
const WALK = 450, RUN = 1600;
const SEND_MS = 100;      // position updates at 10 Hz while moving
const SELF_MARKER = -2;   // marker / avatar id of our own body (third person)

let store: AssetStore | undefined;
let renderer: Renderer | undefined;
let markers: MarkerRenderer | undefined;
let streaming: World | undefined;
let avatars: Avatars | undefined;
/** Doors and other world objects (src/world/objects.ts, docs/WORLDOBJ.md). */
let objects: WorldObjects | undefined;
let occlusion: PlateOcclusion | undefined;
/** This frame's nameplates (anchors for the occlusion test after rendering). */
let framePlates = new Map<number, Plate>();
/** Plate occlusion on (?plates=all turns it off). */
let occludePlates = params.get('plates') !== 'all';
let wasm: MxoWasm | undefined;
let client: ProxyClient | undefined;
let gameHud: Hud | undefined;
/** Stage 6 combat (src/combat/mount.ts), mounted once in the world. */
let combat: CombatMount | undefined;
const cam: Camera = { pos: [0, 2000, 0], yaw: 0, pitch: -0.1 };
let fly = false;
let thirdPerson = params.has('third');

/** What this client sees (src self) and what the dev observer sees (src observer). */
const world = new EntityStore();
const watch = new EntityStore();
const nav = new NavWorld();
const plates = new Nameplates($('plates'));

const net = {
  user: '', handle: '', charId: 0, metr: '', env: '',
  spawn: null as V3 | null, feet: null as V3 | null,
  inWorld: false, movesSent: 0, lastSent: null as V3 | null, lastSentAt: 0,
  /** Every position sent, as the f32 values on the wire. */
  sentPositions: [] as V3[],
  serverSays: null as null | { text: string; at: number },
  sector: null as null | { text: string; at: number },
  observerView: null as number | null,
  /** Each position the observer's parsed stream carried for our view, and whether it equals one we sent. */
  relayed: { count: 0, matched: 0, unmatched: [] as V3[], last: null as V3 | null, at: 0 },
  saved: null as null | { X: number; Y: number; Z: number; at: number },
  sectors: [] as SectorInfo[],
  loaded: null as unknown,
  navHit: null as NavHit | null, grounded: true, blockedMoves: 0,
};
const state = { net, lines, e2e: null as unknown, world, watch, nav };
(window as any).mxoPlay = { state, cam, get client() { return client; }, get avatars() { return avatars; }, get objects() { return objects; }, useDoor, indoorCheck: runIndoorCheck, get occlusion() { return occlusion; }, get combat() { return combat; }, fight, setPlateOcclusion: (v: boolean) => { occludePlates = v; }, walkTo, askServer, saveAndCheck, e2e, navCheck, navSamples, npcCheck, avatarCheck, perf, tick, setThirdPerson: (v: boolean) => { thirdPerson = v; }, get input() { return input; }, get pad() { return pad; }, get focusRing() { return focusRing; }, get touch() { return touch; }, get keyPanel() { return keyPanel; }, padE2e: () => runPadE2e(), get fly() { return fly; }, get thirdPerson() { return thirdPerson; } };

$<HTMLInputElement>('url').value = params.get('proxy') ?? `ws://${location.host}/proxy/ws`;
$<HTMLInputElement>('user').value = params.get('user') ?? 'webrunner';
const devBase = () => $<HTMLInputElement>('url').value.replace(/^ws/, 'http').replace(/\/ws$/, '');

// ---------------------------------------------------------------- entities → avatars (markers as the fallback)
world.on((what, e) => {
  objects?.onEntity(what, e);
  if (!avatars) return;
  if (what === 'add') {
    avatars.set(e.view, { kind: e.kind, rsi: e.attrs.RSIDescription, name: e.name });
    if (e.name) log(`sees ${e.kind} ${e.name} (view ${e.view}, goid ${e.goid}) at ${e.pos ? fmt(e.pos) : '?'}`);
  } else if (what === 'update') {
    avatars.set(e.view, { kind: e.kind, rsi: e.attrs.RSIDescription, name: e.name }); // no-op unless the RSI changed
  } else if (what === 'remove') {
    avatars.remove(e.view);
    if (e.name) log(`view ${e.view} (${e.name}) deleted`);
  }
});
watch.on((what, e) => {
  if (what === 'add' && e.name === net.handle && net.handle) {
    net.observerView = e.view;
    log(`observer sees ${e.name} as its view ${e.view}, created at ${e.pos ? fmt(e.pos) : '?'}`);
  }
  if (what === 'update' && e.view === net.observerView && e.pos && e.pos !== net.relayed.last) {
    const p = e.pos;
    net.relayed.count++; net.relayed.last = p; net.relayed.at = performance.now();
    if (net.sentPositions.some((s) => s[0] === p[0] && s[1] === p[1] && s[2] === p[2])) net.relayed.matched++;
    else if (net.relayed.unmatched.length < 20) net.relayed.unmatched.push(p);
  }
  if (what === 'remove' && e.view === net.observerView) {
    log(`observer: our view ${e.view} deleted`);
    net.observerView = null;
  }
});

// ---------------------------------------------------------------- install
let gfxPanel: SettingsPanel | undefined;
async function useInstall(fs: InstallFS) {
  wasm ??= await MxoWasm.load();
  if (!renderer) {
    // [platform] first run on a phone or tablet: Classic preset and a HUD scale that fits (src/platform/device.ts)
    const settings = new SettingsStore(undefined, params.get('preset'));
    const mobile = params.has('preset') ? null : applyMobileDefaults(settings);
    if (mobile) log(`mobile device: first-run defaults ${mobile.preset} preset, HUD scale ${mobile.uiScale}`);
    // [platform] ?bc=0: decode BC textures in WASM even where the GPU has them (the fallback path)
    renderer = await Renderer.create(canvas, { settings, bc: params.get('bc') !== '0' });
    log(`renderer: BC textures ${renderer.supportsBC ? 'native' : 'decoded in WASM'}`);
  }
  if (!gfxPanel) {
    // [render] graphics settings (F10 through the action layer): presets drive the post chain and the world's streaming distances
    gfxPanel = new SettingsPanel(renderer.settings, { chain: () => renderer?.host?.chain, hotkey: '' });
    renderer.settings.subscribe((s) => streaming?.setQuality(worldQuality(s)));
  }
  if (!markers) {
    markers = new MarkerRenderer(renderer.device, renderer.colorFormat);
    renderer.drawables.add(markers);
  }
  store = await AssetStore.open(fs);
  if (avatars) { renderer.drawables.delete(avatars); avatars.clear(); }
  const w = wasm;
  avatars = new Avatars(renderer.device, renderer.colorFormat, store, markers, { decodeBC: renderer.supportsBC ? undefined : (f, d, x, y) => w.decodeBC(f, d, x, y) });
  avatars.log = log;
  renderer.drawables.add(avatars);
  if (objects) { renderer.drawables.delete(objects); objects.clear(); }
  objects = new WorldObjects(renderer.device, renderer.colorFormat, store, { decodeBC: renderer.supportsBC ? undefined : (f, d, x, y) => w.decodeBC(f, d, x, y) });
  objects.log = log;
  renderer.drawables.add(objects);
  nav.gate = objects.gate;
  occlusion ??= new PlateOcclusion(renderer.device);
  avatars.set(SELF_MARKER, { kind: 'self' });
  $('install').textContent = `install: ${fs.label}`;
  log(`install: ${fs.label} (${store.rez.records.size} records)`);
}

// ---------------------------------------------------------------- login → character select → world
async function login() {
  combat?.dispose(); combat = undefined;
  client?.close();
  world.clear(); watch.clear();
  const url = $<HTMLInputElement>('url').value;
  client = await ProxyClient.connect(url);
  gameHud?.destroy();
  gameHud = mountHud($('ui'), client, { get store() { return store; }, position: () => net.feet, yaw: () => cam.yaw, get settings() { return renderer?.settings; }, chain: () => renderer?.host?.chain });
  log(`proxy: session ${client.hello!.session}${client.hello!.dev ? ', disposable dev server' : ''}${client.hello!.observer ? ', observer ' + client.hello!.observer : ''}`);
  const c = client;
  c.on((e) => {
    if (e.t === 'problem') log(`problem (${e.src}): ${e.text}`);
    if (e.t === 'error') log(`proxy error: ${e.text}`);
    if (e.t === 'creation') (e.src === 'self' ? world : watch).hints.push(hintFrom(e));
    if (e.t === 'view') {
      const v = c.views[c.views.length - 1];
      const r = (e.src === 'self' ? world : watch).ingest(v.bytes, v.at);
      if (e.src === 'self') { objects?.noteCreations(r.events); onOwnCorrection(); }
    }
    if (e.t === 'rpc' && e.src === 'self') {
      const r = c.rpcs[c.rpcs.length - 1];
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
  for (const ch of auth.characters) {
    const b = document.createElement('button');
    b.textContent = `${ch.handle} (${ch.charId})`;
    b.onclick = () => enterWorld(ch.charId, ch.handle).catch((e) => log('error: ' + (e as Error).message));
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
  const w = await client.waitFor(() => {
    for (const r of client!.rpcs) if (r.src === 'self') { const x = parseLoadWorld(r.bytes); if (x) return x; }
    return null;
  }, 'RPC 06 (load world)');
  net.metr = w.metr; net.env = w.env;
  log(`server says load ${w.metr}${w.env ? ' (' + w.env + ')' : ''}`);
  net.sectors = await loadWorldIndex(store, w.metr);

  client.rpc(RPC.spawnReady);
  log('sent 05 CLIENT_SPAWN_READY; waiting for the self spawn');
  const self = await client.waitFor(() => client!.creations.find((c) => c.src === 'self' && c.view === 2), 'the self-view creation');
  const spawn = parsePosition(self.attrs.Position);
  if (!spawn) throw new Error('self creation has no Position');
  net.spawn = spawn; net.feet = [...spawn]; net.inWorld = false; net.lastSent = [...spawn];
  cam.pos = [spawn[0], spawn[1] + EYE, spawn[2]];
  log(`spawned at ${fmt(spawn)} (server-given, view 2 creation, ${Object.keys(self.attrs).length} attributes)`);
  avatars?.set(SELF_MARKER, { kind: 'self', rsi: self.attrs.RSIDescription ? unhex(self.attrs.RSIDescription) : null, name: handle });

  const here = sectorAt(spawn) ?? net.sectors[0];
  const pick = nearestSectors(net.sectors, here, Number($<HTMLInputElement>('count').value) || 49);
  log(`loading ${pick.length} sectors around ${here.name}…`);
  const t1 = performance.now();
  // Stage 1 streaming world: sectors load/unload around the camera in workers (src/world/world.ts).
  streaming?.dispose();
  streaming = await World.create(renderer, store.fs, w.metr, { env: w.env, quality: params.get('quality') ?? worldQuality(renderer.settings.settings), log });
  await streaming.ready(spawn);
  const g = { stats: { triangles: streaming.stats().triangles } };
  const t2 = performance.now();
  const navCount = await loadNav(pick);
  net.loaded = { sector: here.name, sectors: pick.length, triangles: g.stats.triangles, ms: Math.round(t2 - t1), navSectors: navCount, navMs: Math.round(performance.now() - t2) };
  log(`loaded ${g.stats.triangles.toLocaleString()} tris in ${(t2 - t1).toFixed(0)} ms; nav for ${navCount} sectors in ${(performance.now() - t2).toFixed(0)} ms`);
  // Stand on the floor the server's position is above.
  const hit = nav.locate(spawn[0], spawn[1], spawn[2]);
  net.navHit = hit;
  log(hit ? `spawn on nav: sector ${hit.sector.info.index} region ${hit.region} polygon ${hit.polygon} floor ${hit.floorY.toFixed(1)} (position − 95 = ${(spawn[1] - POSITION_ABOVE_FLOOR).toFixed(1)})` : 'spawn is on no nav polygon');

  client.rpc(RPC.loadingComplete);
  await startCombat();
  cam.pos = [spawn[0], spawn[1] + EYE, spawn[2]];
  net.inWorld = true; // only now does movement go to the server
  cam.pitch = -0.08;
  $<HTMLButtonElement>('ask').disabled = false;
  $<HTMLButtonElement>('save').disabled = false;
  log('in world: walk with WASD on the nav mesh; your position goes to the server at 10 Hz');
}

async function loadNav(sectors: SectorInfo[]) {
  let n = 0;
  await Promise.all(sectors.map(async (s) => {
    if (nav.has(s.index) || !s.nav || !store!.has(s.nav)) return;
    try {
      // Outdoor .nav plus the interiors the .sidi places (INAV), and the sector's doors and other objects.
      const l = await loadSectorNav(store!, s, parseNav(await store!.read(s.nav)).regions, inavCache);
      // No region shift: the live server numbers interiors as the record walk does (docs/WORLDOBJ.md).
      nav.add(s, { regions: l.regions }, l.outdoorRegions); n++;
      await objects?.addSector(s);
    } catch (e) { log(`nav ${s.name}: ${(e as Error).message}`); }
  }));
  return n;
}

const inavCache = new Map<number, Promise<NavPolygon[] | null>>();
let navLoading = false;
/** Walking off the loaded area: load the nav of the sectors around the new one. */
function ensureNav(p: V3) {
  if (navLoading || !store) return;
  const s = sectorAt(p);
  if (!s || nav.has(s.index)) return;
  navLoading = true;
  loadNav(nearestSectors(net.sectors, s, 9)).finally(() => { navLoading = false; });
}

function sectorAt(p: V3 | number[]) {
  return net.sectors.find((s) => p[0] >= s.min[0] && p[0] <= s.max[0] && p[2] >= s.min[2] && p[2] <= s.max[2]);
}

/** The server moving us (an own-view update with a position, e.g. a correction). */
let ownSeen = 0;
function onOwnCorrection() {
  const o = world.own;
  if (!o || o.at === ownSeen) return;
  ownSeen = o.at;
  const p = o.ev.state?.pos;
  if (p && net.inWorld) {
    log(`server set our position to ${fmt(p)} (own view, flags ${o.ev.state!.flags.toString(16)})`);
    net.feet = [...p]; net.lastSent = [...p];
  }
}

// ---------------------------------------------------------------- position → server
function sendPosition(force = false) {
  if (!client || !net.feet || !net.inWorld) return;
  const now = performance.now();
  const moved = !net.lastSent || Math.hypot(net.feet[0] - net.lastSent[0], net.feet[1] - net.lastSent[1], net.feet[2] - net.lastSent[2]) > 1;
  if (!force && (!moved || now - net.lastSentAt < SEND_MS)) return;
  client.view(selfMoveViewList(net.feet[0], net.feet[1], net.feet[2], yawToByte(cam.yaw)));
  net.sentPositions.push([Math.fround(net.feet[0]), Math.fround(net.feet[1]), Math.fround(net.feet[2])]);
  if (net.sentPositions.length > 5000) net.sentPositions.splice(0, 1000);
  net.lastSent = [...net.feet]; net.lastSentAt = now; net.movesSent++;
}

function askServer() { client?.chat('?sector'); }

async function askSector(): Promise<string | null> {
  const t = performance.now();
  askServer();
  const reply = await client!.waitFor(() => (net.sector && net.sector.at >= t ? net.sector : null), 'the ?sector reply', 8000).catch(() => null);
  return reply?.text ?? null;
}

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

/** One walking step over the nav mesh (or free in fly mode / off the mesh). */
function stepFeet(to: V3, dt: number) {
  const r = nav.move(net.feet!, to, dt);
  net.feet = r.pos; net.navHit = r.hit; net.grounded = r.grounded;
  if (r.blocked) net.blockedMoves++;
  ensureNav(r.pos);
  return r;
}

/** Scripted walk: straight towards (x, z) at walking speed over the nav mesh, sending updates as the keyboard does. */
async function walkTo(x: number, z: number, speed = WALK) {
  if (!net.feet || !net.inWorld) throw new Error('not in world');
  cam.yaw = Math.atan2(x - net.feet[0], z - net.feet[2]);
  let last = performance.now(), stuck = 0;
  for (;;) {
    await new Promise((r) => setTimeout(r, 25));
    const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    const f = net.feet!, d = Math.hypot(x - f[0], z - f[2]);
    if (d < 0.5) break;
    const v = Math.min(d, speed * dt);
    const before = [...f];
    stepFeet([f[0] + ((x - f[0]) / d) * v, f[1], f[2] + ((z - f[2]) / d) * v], dt);
    // Stuck: 9 steps in a row that went nowhere (a count over the whole leg used to end long walks early).
    if (Math.hypot(net.feet![0] - before[0], net.feet![2] - before[2]) < 0.05) { if (++stuck > 8) { log(`walk blocked at ${fmt(net.feet!)}`); break; } } else stuck = 0;
    sendPosition();
  }
  sendPosition(true);
  return net.feet;
}

// ---------------------------------------------------------------- combat (Stage 6, docs/COMBAT.md)
/** Before a fight: were we in third person (we switch to it while interlocked: the camera shows both fighters). */
let thirdBeforeFight: boolean | null = null;
async function startCombat() {
  combat?.dispose(); combat = undefined;
  if (!client || !store || !renderer || !avatars || params.get('combat') === '0') return; // ?combat=0: without combat
  const w = wasm;
  try {
    combat = await mountCombat({
      client, store, renderer, avatars, world, hud: gameHud, canvas, container: $('ui'), selfId: SELF_MARKER, input,
      selfPosition: () => net.feet, log,
      decodeBC: renderer.supportsBC || !w ? undefined : (f, d, x, y) => w.decodeBC(f, d, x, y),
      onFight: (on) => {
        if (on) { thirdBeforeFight = thirdPerson; thirdPerson = true; }
        else if (thirdBeforeFight !== null) { thirdPerson = thirdBeforeFight; thirdBeforeFight = null; }
      },
    });
  } catch (e) { log(`combat unavailable: ${(e as Error).message}`); }
}

/** The scripted fight (src/combat/e2e.ts): Awakened + Cheap Shot loaded; ?ability=&slot=&gun=&weaken= override the defaults. */
function fight() {
  if (!combat || !gameHud || !client) throw new Error('not in world');
  return fightE2e({
    combat, world, hud: gameHud, feet: () => net.feet!, walkTo: (x, z) => walkTo(x, z, RUN), chat: (t) => client!.chat(t), log,
    abilities: [{ id: 2, level: 10, slot: 0 }, { id: Number(params.get('ability') ?? 198), level: 1, slot: Number(params.get('slot') ?? 5) }],
    use: Number(params.get('ability') ?? 198),
    gunGoid: params.get('gun') === '0' ? undefined : Number(params.get('gun') ?? 2565),
    weaken: Number(params.get('weaken') ?? 12),
  });
}

// ---------------------------------------------------------------- checks used by the e2e run
/** Our nav answer at the current position against the server's ?sector "Nav: … region R polygon P floor F". */
async function navCheck() {
  const f = net.feet!;
  const text = await askSector();
  const m = text && /Nav: (outdoor|indoor) region (\d+) polygon (\d+) floor (-?\d+)/.exec(text);
  const ours = nav.locate(f[0], f[1], f[2]);
  const r = {
    at: f.map((v) => +v.toFixed(2)),
    server: m ? { region: +m[2], polygon: +m[3], floor: +m[4] } : null,
    client: ours ? { sector: ours.sector.info.index, indoor: NavWorld.indoors(ours), region: ours.region, serverRegion: NavWorld.serverRegion(ours), polygon: ours.polygon, floor: +ours.floorY.toFixed(2) } : null,
    feetAboveFloor: ours ? +(f[1] - ours.floorY).toFixed(2) : null,
    match: false,
  };
  r.match = !!(r.server && r.client && r.server.region === NavWorld.serverRegion(ours!) && r.server.polygon === r.client.polygon &&
    r.server.floor === Math.trunc(ours!.floorY) && Math.abs(r.feetAboveFloor! - POSITION_ABOVE_FLOOR) < 0.5);
  return r;
}

/**
 * Our floor against the server's at polygons around us, beyond where the scripted walk goes: up to `n` polygon
 * centres within `radius`, spread over the floor heights found (slopes included). For each we put ourselves there
 * (the server takes any position: STAGE2.md) at our floor + 95 and ask ?sector; the server locates that position on
 * its own nav data. Afterwards we go back where we were.
 */
async function navSamples(n = 8, radius = 2500) {
  const f0: V3 = [...net.feet!];
  const cands: { p: V3; floor: number; sloped: boolean }[] = [];
  for (const s of nav.sectors) {
    for (const polys of s.nav.regions) for (const poly of polys) {
      const cx = poly.edges.reduce((a, e) => a + e.x, 0) / poly.edges.length + s.originX;
      const cz = poly.edges.reduce((a, e) => a + e.z, 0) / poly.edges.length + s.originZ;
      if (Math.hypot(cx - f0[0], cz - f0[2]) > radius || Math.min(poly.maxX - poly.minX, poly.maxZ - poly.minZ) < 60) continue;
      const floor = -(poly.a * (cx - s.originX) + poly.c * (cz - s.originZ) + poly.d) / poly.b;
      // only points where this polygon is the one the server would pick at floor + 95
      const at = nav.locate(cx, floor + POSITION_ABOVE_FLOOR, cz);
      if (!at || at.poly !== poly) continue;
      cands.push({ p: [cx, floor + POSITION_ABOVE_FLOOR, cz], floor, sloped: poly.a !== 0 || poly.c !== 0 });
    }
  }
  cands.sort((a, b) => a.floor - b.floor);
  const pick: typeof cands = [];
  const sloped = cands.filter((c) => c.sloped);
  for (let i = 0; i < Math.min(2, sloped.length); i++) pick.push(sloped[Math.floor((i + 0.5) * sloped.length / 2)]);
  for (let i = 0; pick.length < n && i < n; i++) {
    const c = cands[Math.floor((i + 0.5) * cands.length / n)];
    if (c && !pick.includes(c)) pick.push(c);
  }
  const out: unknown[] = [];
  for (const c of pick) {
    net.feet = [...c.p];
    sendPosition(true);
    await new Promise((r) => setTimeout(r, 250));
    out.push({ ...(await navCheck()), sloped: c.sloped });
  }
  net.feet = f0;
  sendPosition(true);
  await new Promise((r) => setTimeout(r, 250));
  return { candidates: cands.length, checks: out, pass: out.length > 0 && out.every((c: any) => c.match) };
}

/** NPCs we see: count, and whether their server positions stand on our nav floor (the server puts NPCs at floor + 95). */
function npcCheck() {
  const npcs = [...world.entities.values()].filter((e) => e.kind === 'npc' && e.pos);
  let onMesh = 0, onFloor = 0;
  const sample: unknown[] = [];
  for (const e of npcs) {
    const h = nav.locate(e.pos![0], e.pos![1], e.pos![2]);
    if (h) { onMesh++; if (Math.abs(e.pos![1] - POSITION_ABOVE_FLOOR - h.floorY) < 2) onFloor++; }
    if (sample.length < 6) sample.push({ view: e.view, name: e.name, pos: e.pos!.map((v) => +v.toFixed(1)), floor: h ? +h.floorY.toFixed(1) : null, updates: e.updates });
  }
  return { npcs: npcs.length, onMesh, onFloor, moving: npcs.filter((e) => e.updates > 0).length, sample };
}

/**
 * Avatars against entities: every entity with an RSIDescription has a loaded avatar (not the marker fallback), and
 * each avatar stands where the entity is drawn: feet at the interpolated server position − 95, placed this frame.
 * NPC feet are also compared with the nav floor under them. Our own avatar comes from the self-view creation.
 */
async function avatarCheck(timeoutMs = 20000) {
  if (!avatars) return { pass: false, error: 'no avatars' };
  await Promise.race([avatars.settled(), new Promise((r) => setTimeout(r, timeoutMs))]);
  // Place everything for this moment (draws one frame directly: rAF may not run in a hidden tab).
  const now = performance.now();
  drawFrame(now, 0);
  const rows: any[] = [];
  let withRsi = 0, withAvatar = 0, maxFeet = 0, maxSample = 0, maxFloor = 0, onFloor = 0;
  const missing: unknown[] = [];
  for (const e of world.entities.values()) {
    const rsi = e.attrs.RSIDescription;
    if (!rsi || rsi.every((b) => b === 0)) continue;
    withRsi++;
    const i = avatars.info(e.view);
    if (!i || !i.avatar || !i.feet || !i.pos) { if (missing.length < 10) missing.push({ view: e.view, name: e.name, look: i?.look, failed: i?.failed }); continue; }
    withAvatar++;
    const feetD = Math.hypot(i.feet[0] - i.pos[0], i.feet[1] - (i.pos[1] - POSITION_ABOVE_FLOOR), i.feet[2] - i.pos[2]);
    const s = world.sample(e, now);
    const sampleD = s ? Math.hypot(s.pos[0] - i.pos[0], s.pos[1] - i.pos[1], s.pos[2] - i.pos[2]) : 0;
    maxFeet = Math.max(maxFeet, feetD); maxSample = Math.max(maxSample, sampleD);
    const h = nav.locate(i.pos[0], i.pos[1], i.pos[2]);
    if (h) { const fd = Math.abs(i.feet[1] - h.floorY); maxFloor = Math.max(maxFloor, fd); if (fd < 2) onFloor++; }
    if (rows.length < 8) rows.push({ view: e.view, name: e.name, kind: e.kind, look: i.look, model: i.model, state: i.state, speed: i.speed, groundOffset: i.groundOffset, height: i.height, feet: i.feet.map((v) => +v.toFixed(1)), floor: h ? +h.floorY.toFixed(1) : null });
  }
  const self = avatars.info(SELF_MARKER);
  const selfOk = !!self?.avatar && !!self.feet && !!net.feet && Math.hypot(self.feet[0] - net.feet[0], self.feet[1] - (net.feet[1] - POSITION_ABOVE_FLOOR), self.feet[2] - net.feet[2]) < 0.01;
  const offsets = avatars.ids().map((id) => avatars!.info(id)?.groundOffset).filter((v): v is number => v != null);
  const r = {
    entities: world.entities.size, withRsi, withAvatar, missing, failures: [...avatars.failures],
    maxFeetDelta: +maxFeet.toFixed(4), maxSampleDelta: +maxSample.toFixed(2), npcsOnNavFloor: onFloor, maxFloorDelta: +maxFloor.toFixed(2),
    groundOffset: offsets.length ? { min: +Math.min(...offsets).toFixed(1), max: +Math.max(...offsets).toFixed(1) } : null,
    self: self && { look: self.look, model: self.model, avatar: self.avatar, feet: self.feet?.map((v) => +v.toFixed(1)), ok: selfOk },
    stats: avatars.stats, plates: occlusion ? { ...occlusion.last, at: undefined } : null, sample: rows, pass: false,
  };
  r.pass = withRsi > 0 && withAvatar === withRsi && maxFeet < 0.01 && maxSample < 60 && selfOk;
  return r;
}

/** Frame times over `ms` (rAF), with the avatar stats at the end. */
async function perf(ms = 5000, lod = true) {
  if (avatars) avatars.lod = lod;
  const times: number[] = [], upd: number[] = [], cpu: number[] = [];
  const t0 = performance.now();
  let prev = t0;
  while (performance.now() - t0 < ms) {
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    const t = performance.now();
    times.push(t - prev); prev = t;
    upd.push(avatars?.stats.updateMs ?? 0); cpu.push(lastRenderCpuMs);
  }
  if (avatars) avatars.lod = true;
  const q = (a: number[], f: number) => { const b = [...a].sort((x, y) => x - y); return +b[Math.min(b.length - 1, Math.floor(f * b.length))].toFixed(2); };
  const mean = (a: number[]) => +(a.reduce((x, y) => x + y, 0) / Math.max(1, a.length)).toFixed(2);
  return { lod, frames: times.length, frameMs: { mean: mean(times), p50: q(times, 0.5), p95: q(times, 0.95) }, avatarUpdateMs: { mean: mean(upd), p95: q(upd, 0.95) },
    renderCpuMs: { mean: mean(cpu), p95: q(cpu, 0.95) }, gpuMs: renderer?.lastGpuMs ?? null, avatars: avatars?.stats };
}

/** E: use the nearest door (within 250) through the static interaction RPC; the server's door view drives it open. */
function useDoor() {
  const f = net.feet;
  if (!client || !objects || !f || !net.inWorld) return null;
  const d = objects.doorsNear(f[0], f[1] - POSITION_ABOVE_FLOOR, f[2], 250, 200)[0];
  if (!d) { log('no door within reach'); return null; }
  client.rpc(staticUseRecord(d.mxoId, 3));
  log(`use door 0x${d.mxoId.toString(16)} (goid ${d.goid}, now ${doorStateName(objects.doorState(d))})`);
  return d;
}

/** Into the nearest climbing building, through its door, up its floors, against ?sector (src/world/objects-e2e.ts). */
function runIndoorCheck() {
  return indoorCheck({
    nav, objects: objects!, feet: () => net.feet!, walkTo, navCheck, log,
    setFeet: (p) => { net.feet = [...p]; nav.current = null; sendPosition(true); },
    rpc: (b) => client!.rpc(b),
  });
}

/**
 * ?walk=<world>&at=x,y,z: no server. Streams the world and its nav (interiors, doors) around a position and walks
 * there locally (nothing is sent), for checking indoor walking and the drawn objects without a disposable server.
 */
async function walkOffline(name: string, at: number[]) {
  if (!store || !renderer) throw new Error('open an install first');
  const metr = WORLDS[name] ?? name;
  net.sectors = await loadWorldIndex(store, metr);
  const spawn: V3 = at.length === 3 && at.every(Number.isFinite) ? [at[0], at[1], at[2]] : [17020, 495, 2693];
  streaming?.dispose();
  streaming = await World.create(renderer, store.fs, metr, { env: params.get('env') ?? '', quality: params.get('quality') ?? 'medium', log });
  await streaming.ready(spawn);
  const here = sectorAt(spawn) ?? net.sectors[0];
  await loadNav(nearestSectors(net.sectors, here, 25));
  net.spawn = spawn; net.feet = [...spawn]; net.inWorld = true;
  cam.pos = [spawn[0], spawn[1] + EYE, spawn[2]];
  log(`offline walk in ${name} at ${fmt(spawn)}: ${objects?.stats.doors ?? 0} doors among ${objects?.stats.statics ?? 0} statics`);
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
    const navChecks: unknown[] = [];
    navChecks.push(await navCheck());
    const [sx, , sz] = net.spawn!;
    await walkTo(sx + 600, sz);
    await new Promise((r) => setTimeout(r, 400));
    navChecks.push(await navCheck());
    await walkTo(sx + 600, sz + 400);
    await new Promise((r) => setTimeout(r, 600));
    navChecks.push(await navCheck());
    const samples = await navSamples();
    out.nav = { checks: navChecks, samples, pass: navChecks.every((c: any) => c.match) && samples.pass, blockedMoves: net.blockedMoves };
    out.final = net.feet; out.movesSent = net.movesSent;
    out.observerRelayed = {
      updates: net.relayed.count, matchedSent: net.relayed.matched, unmatched: net.relayed.unmatched,
      last: net.relayed.last, distanceFromClient: net.relayed.last ? +dist(net.relayed.last, net.feet!).toFixed(3) : null,
    };
    out.views = { self: { ...world.stats }, observer: { ...watch.stats }, entities: world.entities.size, errors: world.lastErrors.slice(-5) };
    out.npcs = npcCheck();
    out.avatars = await avatarCheck();
    if (params.get('indoor') !== '0') out.indoor = await runIndoorCheck();
    const saved = await saveAndCheck();
    if (saved) out.saved = { pos: [saved.X, saved.Y, saved.Z], distanceFromClient: +Math.hypot(saved.X - net.feet![0], saved.Z - net.feet![2]).toFixed(3) };
    out.problems = [...client!.problems];
    const rel = out.observerRelayed as any;
    const relayOk = !client!.hello!.observer || (rel.updates > 0 && rel.matchedSent === rel.updates && rel.distanceFromClient < 1);
    const parseOk = world.stats.errors === 0 && watch.stats.errors === 0;
    out.pass = !!(out.saved && (out.saved as any).distanceFromClient < 1 && relayOk && parseOk && (out.nav as any).pass && (out.avatars as any).pass && (!out.indoor || (out.indoor as any).pass));
    if (params.get('e2e') === 'pad') {
      // [input] a session on the (shim) gamepad: walk, target, fight, use a door (src/input/e2e.ts)
      out.pad = await runPadE2e();
      out.pass = out.pass && (out.pad as any).pass;
    }
    if (params.get('e2e') === 'fight') {
      if (!combat) throw new Error('combat did not mount');
      out.fight = await fight();
      out.pass = out.pass && (out.fight as any).pass;
    }
    if (params.get('e2e') === 'relog') {
      // Log out and back in: the server should spawn us where we walked to. It releases a character only after
      // 30 s without UDP (there's no instant logout without the 30 s jack-out), so wait that out first. Meanwhile
      // the observer's stream (still open in this tab) must delete its view of us.
      const final = net.feet!;
      const ourView = net.observerView;
      const closedAt = performance.now();
      let deletedAfter: number | null = null;
      const off = watch.on((w, e) => { if (w === 'remove' && e.view === ourView) deletedAfter = Math.round(performance.now() - closedAt); });
      // Keep the observer stream: close only our own sessions, the socket stays for the observer's records.
      client!.close();
      // A fresh socket carries the observer's stream again (the old one is closed): reconnect at once, select later.
      const watcher = await ProxyClient.connect($<HTMLInputElement>('url').value);
      watcher.on((e) => {
        if (e.t === 'view' && e.src === 'observer') { const v = watcher.views[watcher.views.length - 1]; watch.ingest(v.bytes, v.at); }
        if (e.t === 'creation' && e.src === 'observer') watch.hints.push(hintFrom(e));
      });
      log('relog: waiting 35 s for the server to release the character…');
      await new Promise((r) => setTimeout(r, 35000));
      off();
      out.observerDelete = { view: ourView, deletedAfterMs: deletedAfter, gone: ourView != null && !watch.entities.has(ourView) };
      watcher.close();
      net.observerView = null; net.relayed = { count: 0, matched: 0, unmatched: [], last: null, at: 0 };
      await login();
      await enterWorld(ch.charId, ch.handle);
      out.relogSpawn = net.spawn;
      out.relogDistance = +dist(net.spawn!, final).toFixed(3);
      await new Promise((r) => setTimeout(r, 3000)); // let the views around the new spawn arrive
      out.relogAvatars = await avatarCheck();
      out.pass = out.pass && (out.relogAvatars as any).pass;
      out.pass = out.pass && (out.relogDistance as number) < 1 && (!client!.hello!.observer || (out.observerDelete as any).gone);
    }
  } catch (e) {
    out.error = (e as Error).message;
    out.pass = false;
  }
  out.finished = new Date().toISOString();
  log('e2e: ' + JSON.stringify(out));
  return out;
}

// ---------------------------------------------------------------- input (src/input, docs/INPUT.md) and frame loop
/** Bindings (saved per browser) and the action layer: every key, button, pad and touch input below is an action. */
const bindings = new BindingStore();
const input = new InputManager(bindings, { canvas, pointerLock: true });
input.register('fly.toggle', () => { fly = !fly; log(fly ? 'fly (not sent)' : 'walk'); });
input.register('camera.mode', () => { thirdPerson = !thirdPerson; });
input.register('use', () => { useDoor(); });
input.register('ui.graphics', () => gfxPanel?.toggle());
bindHudActions(input, () => gameHud);
/** The key-binding window (F9), also offered inside the HUD's options window. */
const keyPanel = new InputPanel(input);
input.register('ui.keybindings', () => keyPanel.toggle());
/** Gamepad menu navigation over the HUD (Back): ability bar, target list, chat. */
const focusRing = new FocusRing(undefined, (on) => log(on ? 'menu navigation: d-pad moves, A uses, B closes' : 'menu navigation off'));
input.menu = focusRing;
input.register('ui.menu', () => focusRing.toggle());
/** Touch controls on touch screens (or ?touch=1), per the input settings. */
let touch: TouchControls | undefined;
const syncTouch = () => {
  const want = params.get('touch') === '1' || (params.get('touch') !== '0' && (bindings.settings.touch === 'on' || (bindings.settings.touch === 'auto' && isTouchDevice())));
  if (want && !touch) touch = new TouchControls(input);
  if (touch) touch.visible = want;
};
syncTouch();
bindings.subscribe(syncTouch);
/** ?gamepad=shim: a scripted virtual pad (src/input/gamepad-shim.ts) in place of a physical one, driven from scripts. */
const pad = params.get('gamepad') === 'shim' ? new VirtualGamepad().install() : undefined;
offerKeyBindingsInOptions();

/** Input and movement for one step (the frame loop's; scripted runs pump it when rAF is throttled in a hidden tab). */
let lastInputAt = performance.now();
function inputStep(now: number) {
  const dt = Math.min(0.1, Math.max(0, (now - lastInputAt) / 1000));
  lastInputAt = now;
  input.poll(now);
  move(dt);
}

function move(dt: number) {
  input.mode = fly ? 'fly' : null;
  // Mouse look (pointer locked), turn keys, right stick and touch drag, in radians.
  const look = input.takeLook(dt);
  cam.yaw += look.yaw;
  cam.pitch = Math.max(-1.5, Math.min(1.5, cam.pitch + look.pitch));
  const { f, r } = cameraBasis(cam);
  const m = input.move();
  const v = (m.run ? RUN : WALK) * dt * (fly ? 4 : 1);
  const fw: V3 = fly ? f : norm([f[0], 0, f[2]]);
  let dx = fw[0] * m.forward + r[0] * m.strafe, dy = fw[1] * m.forward, dz = fw[2] * m.forward + r[2] * m.strafe;
  if (fly) dy += m.up;
  if (fly || !net.feet || !net.inWorld) {
    cam.pos = [cam.pos[0] + dx * v, cam.pos[1] + dy * v, cam.pos[2] + dz * v];
    return;
  }
  // Walking: always step (gravity keeps acting when no key is down), then put the camera on the body.
  if (combat?.inFight) { dx = 0; dz = 0; } // interlocked: the fight places us
  const l = Math.hypot(dx, dz);
  const f0 = net.feet;
  // Keys walk at full speed in any direction; a stick or touch stick part-way over walks slower (tilt < 1).
  const step = v * Math.min(1, m.tilt);
  const to: V3 = l > 0 ? [f0[0] + (dx / l) * step, f0[1], f0[2] + (dz / l) * step] : [...f0];
  stepFeet(to, dt);
  placeCamera();
  sendPosition();
}

/**
 * The HUD's options window (src/ui) hosts the graphics panel; until it offers a section hook, an "Advanced Key
 * Bindings" button (the original's Game_Button_KeyBindings label) is added to it from outside when it opens.
 */
function offerKeyBindingsInOptions() {
  const add = (root: Element) => {
    if (root.querySelector('.mxo-keys-open')) return;
    const b = document.createElement('button');
    b.className = 'mxo-keys-open'; b.textContent = 'Advanced Key Bindings';
    b.title = 'Keyboard, mouse, gamepad and touch controls (F9)';
    Object.assign(b.style, { margin: '4px 2px', font: '11px Tahoma, Verdana, sans-serif', color: '#d8f5da', background: '#0c2414', border: '1px solid #3a7a48', borderRadius: '3px', cursor: 'pointer', pointerEvents: 'auto' });
    b.onclick = (e) => { e.stopPropagation(); keyPanel.toggle(true); };
    root.prepend(b);
  };
  new MutationObserver(() => { for (const el of document.querySelectorAll('.uia-options')) if (el.childElementCount) add(el); })
    .observe($('ui'), { childList: true, subtree: true });
}

/** ?e2e=pad: a whole session on the gamepad (src/input/e2e.ts). */
async function runPadE2e() {
  if (!gameHud || !client || !objects) throw new Error('not in world');
  const p = pad ?? new VirtualGamepad().install();
  return padE2e({
    pad: p, input, hud: gameHud, world, objects, nav, combat: () => combat, cam, feet: () => net.feet, focusRing, log, sectorAt: () => net.sector?.at ?? 0,
    chat: (t) => client!.chat(t), doorState: (d) => doorStateName(objects!.doorState(d)),
    pump: () => { if (performance.now() - lastInputAt > 40) inputStep(performance.now()); },
  });
}

function placeCamera() {
  const p = net.feet!;
  if (!thirdPerson) { cam.pos = [p[0], p[1] + EYE, p[2]]; return; }
  const { f } = cameraBasis(cam);
  const back = 420;
  cam.pos = [p[0] - f[0] * back, p[1] + EYE + 60 - f[1] * back, p[2] - f[2] * back];
}

const norm = (a: V3): V3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const fmt = (p: number[]) => p.map((v) => v.toFixed(1)).join(', ');
const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const wrap = (t: string) => t.replace(/(.{1,64})(\s|$)/g, '$1\n    ').trimEnd();
const age = (t: number) => `${((performance.now() - t) / 1000).toFixed(1)} s ago`;

/** Positions this frame: markers and nameplates for every entity with a position. */
function drawEntities(now: number, dt: number) {
  if (!avatars) return;
  const pl = new Map<number, Plate>();
  for (const e of world.entities.values()) {
    const s = world.sample(e, now);
    if (!s) continue;
    // Interlock: fighters stand where the round entries put them (combat placement override).
    const cp = combat?.placement(e.view, now, { pos: s.pos, yaw: byteToYaw(s.yaw) });
    const pos = cp?.pos ?? s.pos;
    avatars.place(e.view, pos, cp?.yaw ?? byteToYaw(s.yaw), now);
    // Nameplates sit just above the head: Plate positions are lifted by plates.lift, so subtract it here.
    const top = avatars.headTop(e.view);
    const at: V3 = top !== null ? [pos[0], top + PLATE_GAP - plates.lift, pos[2]] : pos;
    if (e.kind !== 'object' || e.name) pl.set(e.view, { text: label(e), kind: e.kind, pos: at, occluded: occludePlates && !!occlusion?.occluded(e.view) });
  }
  if (net.feet) {
    const cp = combat?.placement(SELF_MARKER, now, { pos: net.feet, yaw: cam.yaw });
    avatars.place(SELF_MARKER, cp?.pos ?? net.feet, cp?.yaw ?? cam.yaw, now);
  }
  avatars.setHidden(SELF_MARKER, !thirdPerson);
  avatars.update(dt, cam.pos, renderer?.lastViewProj);
  if (renderer?.lastViewProj) plates.layout(pl, renderer.lastViewProj, cam.pos, canvas.clientWidth, canvas.clientHeight);
  framePlates = pl;
}
/** Gap between the top of the head and the bottom of the nameplate. */
const PLATE_GAP = 12;
const avatarLine = () => {
  const s = avatars!.stats;
  return `avatars        ${s.avatars}/${s.entities} drawn as characters (${s.models} models, ${s.loading} loading, ${s.failed} failed → marker), ${s.drawn} visible, ${s.animatedThisFrame} posed, update ${s.updateMs.toFixed(2)} ms, ${s.drawCalls} draws` +
    (occlusion ? `
plates         ${occlusion.last.occluded}/${occlusion.last.tested} hidden behind the world (depth test, read back in ${occlusion.last.ms} ms)` : '');
};
const combatLine = (c: CombatMount) => {
  const s = c.controller.stats, fx = c.fx.stats, a = c.audio.stats;
  return `combat         ${c.inFight ? 'IN FIGHT  ' : ''}entries ${s.entries}, steps ${s.steps}, rpcs ${s.rpcs}, shots ${s.shots}, decode failures ${s.decodeFailures}; fx ${fx.active} active / ${fx.drawn} quads; audio ${c.audio.state} ${a.started}/${a.scheduled}  [G engage, T tactic, Q withdraw, R fire, X stand down]`;
};
const label = (e: Entity) => (e.name ?? `${e.kind} ${e.goid}`) + (e.dead ? ' (dead)' : '');

let last = performance.now();
let lastRenderCpuMs = 0;
/** Entities, avatars and the world for one frame. */
function drawFrame(now: number, dt: number) {
  drawEntities(now, dt);
  objects?.update(dt, cam.pos);
  if (renderer) {
    // [render] canvas sizing (device pixels), render scale and the post chain happen in renderer.render
    streaming?.update(cam.pos);
    combat?.frame(now, dt, cam.pos, cameraBasis(cam).f);
    lastRenderCpuMs = renderer.render(cam, canvas).cpuMs;
    // Depth-test the nameplate anchors against what was just drawn; the answer is used a frame or two later.
    if (occludePlates && occlusion) {
      occlusion.test(renderer.depthTexture, renderer.lastViewProj,
        [...framePlates].map(([id, p]) => ({ id, pos: [p.pos[0], p.pos[1] + plates.lift, p.pos[2]] as V3 })));
    }
  }
}

/**
 * Draws n frames directly (no rAF: the browser pane throttles rAF when hidden), dt apart in entity time, and returns
 * the CPU cost of each part. For checks and benchmarks; the GPU time is the renderer's timestamp query, if any.
 */
async function tick(n = 1, dt = 1 / 60) {
  const upd: number[] = [], cpu: number[] = [], total: number[] = [];
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    drawFrame(t0, dt);
    total.push(performance.now() - t0);
    upd.push(avatars?.stats.updateMs ?? 0); cpu.push(lastRenderCpuMs);
    if (renderer && i % 10 === 9) await renderer.device.queue.onSubmittedWorkDone();
  }
  if (renderer) await renderer.device.queue.onSubmittedWorkDone();
  const mean = (a: number[]) => +(a.reduce((x, y) => x + y, 0) / Math.max(1, a.length)).toFixed(3);
  const p95 = (a: number[]) => +[...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(0.95 * a.length))].toFixed(3);
  return { frames: n, cpuFrameMs: { mean: mean(total), p95: p95(total) }, avatarUpdateMs: { mean: mean(upd), p95: p95(upd) }, renderCpuMs: { mean: mean(cpu), p95: p95(cpu) }, gpuMs: renderer?.lastGpuMs ?? null, avatars: avatars?.stats };
}
function frame(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  inputStep(now); // [input] gamepad poll (buttons to actions, sticks), then movement
  drawFrame(now, dt);
  const f = net.feet, h = net.navHit, rel = net.relayed;
  const ents = [...world.entities.values()];
  const count = (k: string) => ents.filter((e) => e.kind === k).length;
  const near = f ? ents.filter((e) => e.pos && e.kind !== 'object').sort((a, b) => dist(a.pos!, f) - dist(b.pos!, f)).slice(0, 5) : [];
  hud.textContent = [
    client ? `proxy ${client.open ? 'open' : 'closed'}  session ${client.hello?.session ?? '?'}  rpcs in ${client.rpcs.length}  views in ${client.views.length}` : 'not connected',
    net.handle ? `character ${net.handle} (${net.charId})` : '',
    net.metr ? `world (RPC 06) ${net.metr.split('/').pop()}` : '',
    net.spawn ? `spawn (server) ${fmt(net.spawn)}` : '',
    f ? `you            ${fmt(f)}  yaw ${yawToByte(cam.yaw)}${fly ? '  [fly: not sent]' : ''}${thirdPerson ? '  [3rd person]' : ''}` : '',
    f ? (h ? `nav            sector ${h.sector.info.index} region ${h.region} polygon ${h.polygon} floor ${h.floorY.toFixed(1)}${net.grounded ? '' : '  [falling]'}` : 'nav            no polygon (free move)') : '',
    f ? `sent ${net.movesSent} position updates${net.lastSent ? '; last ' + fmt(net.lastSent) : ''}` : '',
    rel.last ? `observer sees  ${fmt(rel.last)}  Δ ${f ? dist(rel.last, f).toFixed(1) : '?'}  (${rel.matched}/${rel.count} = sent, ${age(rel.at)})` : '',
    avatars ? avatarLine() : '',
    combat ? combatLine(combat) : '',
    `entities       ${count('player')} players, ${count('npc')} NPCs, ${count('object')} objects  (views parsed ${world.stats.sections}, errors ${world.stats.errors}, deletes ${world.stats.deletes})`,
    net.saved ? `DB saved       ${fmt([net.saved.X, net.saved.Y, net.saved.Z])}  (${age(net.saved.at)})` : '',
    net.sector ? `server ?sector: ${wrap(net.sector.text)}  (${age(net.sector.at)})` : '',
    net.serverSays && net.serverSays !== net.sector ? `server: ${net.serverSays.text.slice(0, 90)}` : '',
    ...near.map((x) => `nearby ${x.kind === 'npc' ? 'NPC ' : ''}${x.name} at ${fmt(x.pos!)}  ${dist(x.pos!, f!).toFixed(0)} away${x.updates ? '  (moved ' + age(x.updated) + ')' : ''}`),
    client?.problems.length ? `problems: ${client.problems.length}` : '',
  ].filter(Boolean).join('\n');
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ---------------------------------------------------------------- wiring
// [platform] the directory picker where the browser has one, else <input webkitdirectory> (?picker=input forces it)
$('pick').addEventListener('click', async () => {
  try {
    const fs = await pickInstallFolder({ forceInput: params.get('picker') === 'input', directoryHandle: (d) => new DirectoryHandleFS(d) });
    if (fs) await useInstall(fs);
  } catch (e) { log('error: ' + (e as Error).message); }
});
$('login').addEventListener('click', () => login().catch((e) => log('error: ' + (e as Error).message)));
$('ask').addEventListener('click', () => askServer());
$('save').addEventListener('click', () => saveAndCheck());

// [platform] no WebGPU: say so instead of a blank page; otherwise the title card (in place of the Bink splash videos)
const gpuCheck = checkWebGPU();
gpuCheck.then((g) => {
  if (!g.ok) { showFatal(webgpuMessage(g)); log(`WebGPU unavailable: ${g.detail}`); }
  else if (splashEnabled(params)) void showSplash({ install: () => store?.fs });
});
fetch('/install/rezmap.ltb', { method: 'HEAD' }).then(async (r) => {
  if (!r.ok) return;
  if (!(await gpuCheck).ok) return;
  await useInstall(new HttpRangeFS());
  if (params.has('e2e')) await e2e();
  else if (params.has('walk')) await walkOffline(params.get('walk') || 'slums', (params.get('at') ?? '').split(',').map(Number));
  else if (params.has('auto')) {
    // ?auto&user=…&char=…: log in and enter the world (for two-tab runs).
    const auth = await login();
    const ch = auth.characters.find((c) => c.handle === params.get('char')) ?? auth.characters[0];
    await enterWorld(ch.charId, ch.handle);
  }
}).catch((e) => log('error: ' + (e as Error).message));
