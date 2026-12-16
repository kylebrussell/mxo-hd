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
import { setCompactRezMapEnabled } from './formats/rezmap';
import { setCharacterBytesKept } from './character/library';
import { setBuildCacheByCount } from './world/sector-build';
import { WORLDS, type SectorInfo } from './formats/metr';
import { ProxyClient, selectRetryable, setClientHistoryCaps } from './net/client';
import { isDevHost, proxyHttpBase, resolveProxyUrl } from './net/proxy-url';
import { RPC, parseChat, parseLoadWorld, parsePosition, selfMoveViewList, yawToByte, byteToYaw, unhex } from './net/protocol';
import { hintFrom } from './net/views';
import { attrUint } from './net/attrs';
import { Entity, EntityStore } from './game/entities';
import { Nameplates, Plate } from './game/nameplates';
import { PlatePool } from './game/plate-pool';
import { CharacterPreview } from './game/character-preview';
import { MarkerRenderer } from './render/markers';
import { Avatars, type AvatarsApi } from './game/avatars';
import { PlateOcclusion, type PlateOcclusionApi } from './game/occlusion';
import { Renderer } from './render/renderer';
import { LocalBackend, renderWorkerSupport, type RenderBackend } from './render/backend';
import { WorkerBackend } from './render/worker-backend';
import { Camera, cameraBasis } from './render/math';
import { DirectoryHandleFS, HostedFS, HttpRangeFS, InstallFS, setBlockIdleMs } from './vfs';
import { assetHealth, onAssetEvent, showAssetNotice } from './platform/asset-health';
import { MxoWasm } from './wasm';
import { loadWorldIndex, nearestSectors } from './world/district';
import { World, installSource, openExecutor, type WorldOptions } from './world/world';
import type { Executor } from './workers/pool';
import { SettingsPanel } from './render/settings-panel';
import { snapDetail, worldQuality } from './render/settings';
import { NAV_EDGE_F_STRIDE, NAV_POLY_STRIDE, NavHit, NavWorld, POSITION_ABOVE_FLOOR, parseNav, navNeighborhood, type NavPolygon } from './world/nav';
import { loadSectorNav } from './world/interior-nav';
import { WorldObjects, staticUseRecord, doorStateName, PASSABLE, doorwayStep, type WorldObjectsApi } from './world/objects';
import { PropsRemote } from './world/objects-remote';
import { indoorCheck } from './world/objects-e2e';
import { mountHud, type Hud } from './ui';
import { mountCombat, preloadCombat, type CombatMount, type CombatScene } from './combat/mount';
import { FxRenderer } from './render/fx';
import { mountItems } from './ui/items/mount';
import { fightE2e } from './combat/e2e';
import { openerE2e } from './combat/opener-e2e';
import { throwsE2e } from './combat/throws-e2e';
import { mountMissions, type MissionMount } from './game/mission-mount';
import { SettingsStore } from './render/settings';
import { BindingStore } from './input/bindings';
import { InputManager } from './input/manager';
import { bindHudActions } from './input/hud-actions';
import { InputPanel } from './input/panel';
import { FocusRing } from './input/focus-ring';
import { TouchControls, isTouchDevice } from './input/touch';
import { VirtualGamepad } from './input/gamepad-shim';
import { padE2e } from './input/e2e';
import { mountMovement } from './input/world-moves';
import { HYPER_JUMP_ABILITY, HYPER_JUMP_BETA } from './input/movement';
import { mountHyperJumpAim } from './game/hyperjump-aim';
import { mountMusic } from './audio/music-host';
import { defaultGameClock } from './world/game-clock';
import { checkWebGPU, showFatal, webgpuMessage } from './platform/fallback';
import { pickInstallFolder } from './platform/filelist-fs';
import { applyMobileDefaults, deviceInfo, hasSavedSettings } from './platform/device';
import { adapterFacts, applyHardwarePreset, WORLD_CACHE_TIERS, type AdapterFacts, type WorldCacheTier } from './render/gpu-class';
import { showSplash, splashEnabled } from './platform/splash';
import { GameSession, type LoadWorld } from './game/session';
import { SessionPanel, type PickerDistrict } from './game/session-panel';
import { HardlineWindows } from './ui/parity/hardline-window'; // [parity] the stock hardline windows (PARITY-GAPS #10)
import { ElevatorWindow } from './ui/parity/elevator-panel'; // [parity] the stock elevator panel (PARITY-GAPS #15)
import { mountWorldMenu, type WorldMenuController } from './ui/parity/world-menu-controller'; // [parity] 3D world right-click PopupMenu.uia
import { SelectScreen, fetchDevRsi, rememberLook, selectEntries } from './game/select';
import { leakTrace, memorySnapshot, startLeakTrace, trackGpuMemory, type MemorySnapshot } from './game/memory';
import * as SN from './net/session';
import { nearestHardline, parseHdl, type Hardline } from './formats/hdl';
import { cookedChunks, parseCodf, transportSpaces } from './formats/codf';
import { loadSta, setStaOptEnabled, STA } from './ui/install/sta';
import type { StaticObject } from './world/objects';
import { ElevatorRide, missionFloor } from './game/elevator-ride';
import { E2E_HOME, homePlan, untilNavAt } from './game/e2e-home';
import { nearestUsable } from './world/interact';
import { teleportYaw } from './game/teleport-yaw';
import { mountSocial, type SocialMount } from './ui/s8social/mount'; // [s8social]
import { socialE2e } from './ui/s8social/e2e'; // [s8social]
import { mountParity, type ParityMount } from './ui/parity/mount'; // [parity]
import { FollowController, following } from './ui/parity/follow'; // [parity] PARITY-GAPS #36 Follow
import { canMoveSelf } from './game/dead-gate'; // [parity] PARITY-GAPS #37 no walking while dead
import { PVP_FLAG } from './ui/state';
import { missionsOf } from './game/missions';
import { hasPlayE2e, runPlayE2e, type PlayHooks } from './e2e/registry';
import { mark as perfMark, FrameWindow } from './perf/perf';
import { perfE2e } from './perf/perf-e2e';
import { decodeSectorNavPack, unpackSectorNav, type DecodedSectorNavPack, type SectorNavPack } from './world/sector-nav-pack';
import { setGobTablesProvider, unpackGobTables } from './ui/install/gob-tables';
import { setUiArtDecoder } from './ui/uia/art';
import { CancelledError } from './workers/pool';
import { effectiveParams, webMode } from './frontdoor/mode'; // docs/HOSTING.md "Front door"
import { apiBase, assetSources, loadWebConfig, type AssetSources, type WebConfig } from './frontdoor/config';
import { loginErrorText, mountPlayDoor } from './frontdoor/play-door';

// Count GPU buffers and textures from the start (docs/SESSION.md: world changes must not leak).
trackGpuMemory();

type V3 = [number, number, number];
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('c');
/**
 * docs/PERF.md: the canvas's CSS size, kept by a ResizeObserver. Reading clientWidth in a frame after the HUD changed
 * forced a synchronous layout of the page (the missions markers, nameplates and combat UI each read it every frame).
 */
const cssSize = { w: canvas.clientWidth, h: canvas.clientHeight };
new ResizeObserver((e) => { const r = e[e.length - 1].contentRect; cssSize.w = r.width; cssSize.h = r.height; }).observe(canvas);
/** docs/HOSTING.md "Front door": production builds (and ?frontdoor=1) show the login card and ignore dev URL parameters. */
const mode = webMode(new URLSearchParams(location.search), isDevHost(location.hostname) ? undefined : 'production');
const params = effectiveParams(new URLSearchParams(location.search), mode);
if (params.get('stacache') === '0') setStaOptEnabled(false);
if (params.get('compactrez') === '0') setCompactRezMapEnabled(false);
// docs/PERF.md frame round 25: the proxy client's history caps; &clientcap=0 unbounded (A/B), &clientcaps=views:100,… (?e2e=history)
if (params.get('clientcap') === '0') setClientHistoryCaps(false);
else if (params.get('clientcaps')) setClientHistoryCaps(Object.fromEntries((params.get('clientcaps') ?? '').split(',').map((kv) => kv.split(':')).filter(([k, v]) => k && Number(v) > 0).map(([k, v]) => [k, Number(v)])));
if (params.get('charbytes') === '0') setCharacterBytesKept(true); // docs/PERF.md frame round 26: every record's bytes kept (A/B)
if (params.get('blockidle') === '0') setBlockIdleMs(0); // docs/PERF.md frame round 26: install blocks kept until the LRU drops them (A/B)
if (params.get('workercache') === 'count') setBuildCacheByCount(true); // docs/PERF.md frame round 27: build caches capped by count (A/B)
/**
 * The host's mxo-config.json ({} without one): asset locations, account API, contact (src/frontdoor/config.ts). Read only
 * with the front door: the dev page probes its install at once, as before.
 */
const webConfig: Promise<WebConfig> = mode.frontdoor ? loadWebConfig() : Promise.resolve({});
/** Where the game data comes from; set (from ?assets/&hosted/&derived, then mxo-config.json) before the install opens. */
let sources: AssetSources = assetSources(params, {}, mode.devParams);
const localPlay = mode.devControls;
// Keep the developer UI inert even before the app and its stylesheet have loaded.
document.querySelectorAll<HTMLTemplateElement>('template[data-local]').forEach(template => {
  if (localPlay) template.replaceWith(template.content);
  else template.remove();
});
const dev = localPlay ? {
  hud: $('hud'), log: $('log'), proxy: $<HTMLInputElement>('url'), count: $<HTMLInputElement>('count'),
  ask: $<HTMLButtonElement>('ask'), save: $<HTMLButtonElement>('save'),
} : null;
const lines: string[] = [];
const log = (s: string) => {
  if (dev) {
    lines.push(`${new Date().toISOString().slice(11, 23)} ${s}`);
    dev.log.textContent = lines.slice(-40).reverse().join('\n');
  }
  console.log('[play]', s);
};

/** Eye height above the server position (which is 95 above the floor): eyes about 165 above the floor. */
const EYE = 70;
const WALK = 450, RUN = 1600;
const SEND_MS = 100;      // position updates at 10 Hz while moving
const SELF_MARKER = -2;   // marker / avatar id of our own body (third person)

let store: AssetStore | undefined;
let renderer: Renderer | undefined;
/**
 * What the page knows of the GPU side whichever thread draws: the settings and whether textures stay BC-compressed.
 * docs/RENDER-WORKER.md step 3c: with the render worker there is no renderer on the page at all.
 */
let gfx: { settings: SettingsStore; supportsBC: boolean } | undefined;
/** docs/RENDER-WORKER.md: the GPU side behind one seam (step 1: the main-thread backend, same calls as before). */
let backend: RenderBackend | undefined;
let markers: MarkerRenderer | undefined;
let streaming: World | undefined;
/** docs/PERF.md: the install's asset workers, started at install time and shared by every world (not one pool per world). */
let pool: Promise<Executor> | undefined;
/** World options that reuse the install's pool and AssetStore. */
const shared = async (o: WorldOptions): Promise<WorldOptions> => ({ ...o, store, executor: await pool?.catch(() => undefined) });
/**
 * docs/RENDER-WORKER.md: a streaming world, on the page or (render worker) in the worker; there the page holds a
 * WorldProxy with what it uses of World (ready, stats, setQuality, dispose, the A/B flags).
 */
async function openWorld(metr: string, o: WorldOptions): Promise<World> {
  if (backend instanceof WorkerBackend) return await backend.openWorld({ metr, env: o.env, quality: o.quality, infos: o.infos }) as unknown as World;
  return World.create(renderer!, store!.fs, metr, await shared(o));
}
/** &noentities=1: characters, doors, props and markers not drawn (the A/B against a render worker that doesn't draw them yet). */
const noEntities = params.get('noentities') === '1';
/** &noentities=static: doors and props not drawn (step 3a's A/B: what the render worker doesn't draw yet). */
const noStatic = noEntities || params.get('noentities') === 'static';
/** The post chain's numbers from whichever thread draws. */
const chainStats = () => (backend instanceof WorkerBackend ? backend.chain.stats : renderer?.host?.chain.stats);

/**
 * docs/RENDER-WORKER.md: start the render worker when `settings.renderWorker` ('auto' / 'on') or `&worker=1` asks and
 * the browser can (renderWorkerSupport). The canvas can only be handed over once: a worker that fails after that turns
 * the setting off and reloads, so the next load draws on the page.
 */
/**
 * docs/RENDER-WORKER.md step 3c: a WebGPU device on the page while the renderer is in the worker, for what still draws
 * here (the character preview's canvases) and the first-run GPU probe. Asked for on first use.
 */
let pageGpuP: Promise<{ device: GPUDevice; adapter: AdapterFacts; bc: boolean } | null> | undefined;
function pageGpu(): Promise<{ device: GPUDevice; adapter: AdapterFacts; bc: boolean } | null> {
  return pageGpuP ??= (async () => {
    const a = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    if (!a) return null;
    const bc = a.features.has('texture-compression-bc') && params.get('bc') !== '0';
    const device = await a.requestDevice({ requiredFeatures: bc ? ['texture-compression-bc'] : [] });
    return { device, adapter: adapterFacts(a), bc };
  })().catch(() => null);
}

/** docs/RENDER-WORKER.md step 3c: where combat's FX draw (the page's renderer or the worker), and its camera matrices. */
function combatScene(): CombatScene {
  const w = wasm;
  return {
    viewProj: () => backend?.viewProj() ?? null,
    fx: (lib) => {
      if (backend instanceof WorkerBackend) return { fx: backend.fx(), remove: () => {} };
      const r = renderer!;
      const fx = new FxRenderer(r.device, r.colorFormat, store!, lib, { decodeBC: r.supportsBC || !w ? undefined : (f, d, x, y) => w.decodeBC(f, d, x, y), supportsBC: r.supportsBC });
      return { fx, remove: r.addDrawable(fx) };
    },
  };
}

async function startRenderWorker(settings: SettingsStore): Promise<WorkerBackend | undefined> {
  const forced = params.get('worker');
  if (forced === '0' || (forced !== '1' && settings.settings.renderWorker === 'off')) return undefined;
  const sup = await renderWorkerSupport();
  state.renderWorker = sup;
  if (!sup.ok) { log(`render worker: not available (${sup.reason}); drawing on the page`); return undefined; }
  try {
    // &workerslow=N: the laptop model for the render worker (CDP's CPU throttling doesn't reach workers)
    // docs/RENDER-WORKER.md "Frame pacing": &workerpace=message draws on the page's frame messages (steps 2–4) instead
    // of the worker's own requestAnimationFrame
    const b = await WorkerBackend.start(canvas, settings, { bc: params.get('bc') !== '0', log, slow: Number(params.get('workerslow') ?? 1), pace: params.get('workerpace') === 'message' ? 'message' : 'raf',
      // docs/RENDER-WORKER.md "Late latch": &latch=<ms> (opt-in; default 0, off)
      latch: params.has('latch') ? Number(params.get('latch')) : undefined });
    b.onPresented = (r) => perfWindow?.presented(r.submittedAt - performance.timeOrigin, r.fresh ? r.submittedAt - r.sentAt : undefined, r.cpuMs, r.sentAt - performance.timeOrigin);
    log(`render worker: drawing in a worker (BC textures ${b.supportsBC ? 'native' : 'decoded'}, frames on ${b.pace === 'raf' ? `its own requestAnimationFrame, late latch ${b.latch} ms` : 'frame messages from the page'})`);
    return b;
  } catch (e) {
    log(`render worker: failed (${(e as Error).message}); turning it off and reloading`);
    if (forced !== '1') { settings.set({ renderWorker: 'off' }); location.reload(); }
    throw e;
  }
}
let avatars: AvatarsApi | undefined;
/** Doors and other world objects (src/world/objects.ts, docs/WORLDOBJ.md). */
let objects: WorldObjectsApi | undefined;
let occlusion: PlateOcclusionApi | undefined;
/** This frame's nameplates (anchors for the occlusion test after rendering). */
let framePlates = new Map<number, Plate>();
/** Plate occlusion on (?plates=all turns it off). */
let occludePlates = params.get('plates') !== 'all';
let wasm: MxoWasm | undefined;
let client: ProxyClient | undefined;
let gameHud: Hud | undefined;
/** Stage 6 combat (src/combat/mount.ts), mounted once in the world. */
let combat: CombatMount | undefined;
/** [missions] Stage 8 lane B (src/game/mission-mount.ts), mounted per proxy connection. */
let missions: MissionMount | undefined;
const cam: Camera = { pos: [0, 2000, 0], yaw: 0, pitch: -0.1 };
let fly = false;
let thirdPerson = params.has('third') || !params.has('first');
let cameraClose = false;

/** What this client sees (src self) and what the dev observer sees (src observer). */
const world = new EntityStore();
const watch = new EntityStore();
const nav = new NavWorld();
const plates = new Nameplates($('plates'));

const net = {
  user: '', handle: '', charId: 0, metr: '', env: '',
  /** The background nav load of the rest of the ring after entering a world (docs/PERF.md). */
  navRest: null as Promise<number> | null,
  spawn: null as V3 | null, feet: null as V3 | null,
  inWorld: false, movesSent: 0, lastSent: null as V3 | null, lastSentAt: 0, lastSentYaw: null as number | null,
  /** Every position sent, as the f32 values on the wire. */
  sentPositions: [] as V3[],
  serverSays: null as null | { text: string; at: number },
  sector: null as null | { text: string; at: number },
  observerView: null as number | null,
  /** [openers] Positional own-view updates (the server setting or echoing our position), newest last. */
  ownPositions: [] as { at: number; pos: V3; flags: number }[],
  /** Each position the observer's parsed stream carried for our view, and whether it equals one we sent. */
  relayed: { count: 0, matched: 0, unmatched: [] as V3[], last: null as V3 | null, at: 0 },
  saved: null as null | { X: number; Y: number; Z: number; at: number },
  sectors: [] as SectorInfo[],
  loaded: null as unknown,
  navHit: null as NavHit | null, grounded: true, blockedMoves: 0,
  /** The 06's district id (901 = the Loading Area). */
  district: null as number | null,
  /** The account's characters from the last login (character select). */
  characters: [] as { handle: string; charId: number }[],
  /** How long the last select waited for the server to release the character (ms), and how many tries. */
  release: null as null | { ms: number; tries: number },
};
const state = { net, lines, e2e: null as unknown, world, watch, nav, memory: [] as MemorySnapshot[], trace: null as unknown, traces: [] as unknown[], renderWorker: null as unknown, gpuProbe: null as unknown };
(window as any).mxoPlay = { state, cam, plates, get framePlates() { return framePlates; }, get renderer() { return renderer; }, get streaming() { return streaming; }, get client() { return client; }, get avatars() { return avatars; }, get objects() { return objects; }, useDoor, indoorCheck: runIndoorCheck, get occlusion() { return occlusion; }, get combat() { return combat; }, fight, get session() { return session; }, get select() { return select; }, get panel() { return panel; }, get elevatorUi() { return elevatorUi; }, actions: { use: () => useDoor(), travel: () => travelFromNearestBooth(), jackOut: () => jackOut(), logout: () => logout() }, memory: () => memNote('now'), startLeakTrace, leakTrace, hardlinesOf, travelE2e, jackoutE2e, elevatorCheck, respawnCheck, hardlineTrip, snap, setPlateOcclusion: (v: boolean) => { occludePlates = v; }, walkTo, askServer, saveAndCheck, e2e, navCheck, navSamples, npcCheck, avatarCheck, perf, tick, setThirdPerson: (v: boolean) => { thirdPerson = v; }, get input() { return input; }, get pad() { return pad; }, get focusRing() { return focusRing; }, get touch() { return touch; }, get keyPanel() { return keyPanel; }, padE2e: () => runPadE2e(), throws: () => throwsRun(), openers: () => openers(), get fly() { return fly; }, get thirdPerson() { return thirdPerson; },
  /** [lod] A fixed view for comparison screenshots (fly mode: nothing is sent). */
  setView: (pos: number[], yaw: number, pitch: number) => { fly = true; cam.pos = [pos[0], pos[1], pos[2]]; cam.yaw = yaw; cam.pitch = pitch; } };

const syncLayout = () => {
  document.body.classList.toggle('mobile-layout', deviceInfo().mobile || matchMedia('(max-width: 640px), (pointer: coarse)').matches);
};
syncLayout();
window.addEventListener('resize', syncLayout);
const intro = $<HTMLDetailsElement>('intro');
const introVideo = intro.querySelector('video')!;
intro.hidden = localPlay || !splashEnabled(params);
intro.querySelector('summary')!.addEventListener('click', () => {
  if (intro.open) return;
  if (!introVideo.hasAttribute('src')) introVideo.src = '/media/startup.mp4';
  void introVideo.play().catch(() => { /* The native Play control stays available. */ });
});
intro.addEventListener('toggle', () => {
  if (!intro.open) introVideo.pause();
});
const proxyUrl = () => resolveProxyUrl(location, params, dev?.proxy.value);
const devBase = () => proxyHttpBase(proxyUrl());
const door = mountPlayDoor({ mode, config: webConfig });
if (dev) {
  document.body.classList.remove('hosted');
  document.title = 'mxo-web · play';
  $('panel').querySelector('h1')!.textContent = 'mxo-web · play: proxy → mxo-hd → world';
  $('install').textContent = 'install: none';
  $<HTMLButtonElement>('login').disabled = false;
  dev.proxy.value = resolveProxyUrl(location, params);
  $<HTMLInputElement>('user').value = params.get('user') ?? 'webrunner';
  $<HTMLInputElement>('pass').value = 'x';
} else {
  const signup = $<HTMLButtonElement>('signup');
  signup.textContent = 'Create account & play';
  signup.type = 'submit';
  signup.disabled = true;
  signup.hidden = false;
}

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
    // What we sent, or where the server itself put us (the spawn: it relays that too, e.g. after a world change).
    const sp = net.spawn && net.spawn.map(Math.fround);
    if (net.sentPositions.some((s) => s[0] === p[0] && s[1] === p[1] && s[2] === p[2]) || (sp && sp[0] === p[0] && sp[1] === p[1] && sp[2] === p[2])) net.relayed.matched++;
    else if (net.relayed.unmatched.length < 20) net.relayed.unmatched.push(p);
  }
  if (what === 'remove' && e.view === net.observerView) {
    log(`observer: our view ${e.view} deleted`);
    net.observerView = null;
  }
});

// [items] Stage 8 lane A: the own avatar follows equip / unequip, ability effects play, ?e2e=items (src/ui/items/mount.ts)
const items = mountItems({ client: () => client, hud: () => gameHud, avatars: () => avatars, combat: () => combat, world, watch, observerView: () => net.observerView, selfId: SELF_MARKER, handle: () => net.handle, selfPosition: () => net.feet, log, district: () => net.district, phase: () => session.phase, leaveLoadingArea: (to) => session.leaveLoadingArea(to), walkTo: (x, z) => walkTo(x, z).then((f) => (f ? [...f] as V3 : null)) });
(window as any).mxoItemsMount = items;

// ---------------------------------------------------------------- install
let gfxPanel: SettingsPanel | undefined;
async function useInstall(fs: InstallFS) {
  perfMark('installOpen');
  wasm ??= await MxoWasm.load();
  if (!gfx) {
    // [platform] first run on a phone or tablet: Classic preset and a HUD scale that fits (src/platform/device.ts)
    const settings = new SettingsStore(undefined, params.get('preset'));
    // docs/PERF.md "Hardware-aware defaults": no saved settings yet (read before anything below saves them)
    const firstRun = !params.has('preset') && !hasSavedSettings();
    const mobile = params.has('preset') ? null : applyMobileDefaults(settings);
    if (mobile) log(`mobile device: first-run defaults ${mobile.preset} preset, HUD scale ${mobile.uiScale}`);
    // docs/RENDER-WORKER.md: the renderer in a worker when the setting (or &worker=1) asks and the browser can; then
    // everything draws there (step 3c) and the page has no renderer. Otherwise the renderer draws on the page.
    const wb = await startRenderWorker(settings);
    if (wb) wb.occlude = () => occludePlates;
    // [platform] ?bc=0: decode BC textures in WASM even where the GPU has them (the fallback path)
    if (!wb) renderer = await Renderer.create(canvas, { settings, bc: params.get('bc') !== '0' });
    gfx = { settings, supportsBC: wb ? wb.supportsBC : renderer!.supportsBC };
    backend = wb ?? new LocalBackend(renderer!, canvas, { world: () => streaming, objects: () => (noStatic ? undefined : objects), occlusion: () => (occlusion instanceof PlateOcclusion ? occlusion : undefined), occlude: () => occludePlates });
    log(`renderer: BC textures ${gfx.supportsBC ? 'native' : 'decoded in WASM'}${wb ? ' (render worker)' : ''}`);
    // docs/RENDER-WORKER.md: &workerprobe=1 reports whether this browser could run the renderer in a worker
    if (params.has('workerprobe')) void renderWorkerSupport().then((r) => { state.renderWorker = r; log(`render worker: ${r.ok ? 'supported' : 'not available: ' + r.reason}`); });
    // First run on a desktop or laptop: a preset that fits this GPU at this screen's resolution (render/gpu-class.ts).
    // In the background (the probe is ~10-100 ms of GPU), done long before a world loads. &gpuprobe=1 measures and logs
    // without applying (perf runs, which set ?preset=); &gpuprobe=force probes a software adapter too.
    if ((firstRun && !mobile) || params.has('gpuprobe')) {
      const px = Math.round(innerWidth * devicePixelRatio) * Math.round(innerHeight * devicePixelRatio);
      // with the render worker, on a device of the page's own (docs/RENDER-WORKER.md step 3c)
      void (renderer ? Promise.resolve({ device: renderer.device, adapter: renderer.adapter }) : pageGpu()).then((r) => r && applyHardwarePreset(settings, r.device, r.adapter, px, firstRun && !mobile, params.get('gpuprobe') === 'force').then((c) => {
        state.gpuProbe = c;
        log(`graphics: ${c.class} GPU (${r.adapter.vendor || '?'} ${r.adapter.architecture || ''}), probe ${c.probe ? `${c.probe.score} MP/ms (${c.probe.ms} ms, ${c.probe.timing})` : 'n/a'}, ${firstRun && !mobile ? 'first-run preset' : 'would choose'} ${c.preset}: ${c.reason}`);
      }));
    }
    // docs/PERF.md: &uncapped=1 (tools/perf-run.mjs --uncapped) holds the render scale, so real fps shows costs; &dd= sets
    // the draw distance (draw-distance measurements at 1x and 4x)
    if (params.get('uncapped') === '1') settings.set({ dynamicResolution: false });
    if (params.has('dd')) settings.set({ drawDistance: Number(params.get('dd')) });
    if (params.has('wb')) settings.set({ worldBundles: params.get('wb') === '1' }); // docs/PERF.md frame round 5 A/B
    if (params.has('maxpx')) settings.set({ maxPixels: Number(params.get('maxpx')) }); // resolution cap A/B (0 = native)
    if (params.has('cull')) settings.set({ gpuCulling: params.get('cull') === '1' }); // [lod] A/B of GPU culling
    if (params.has('horizon')) settings.set({ cityHorizon: params.get('horizon') === '1' }); // [lod] HLOD to the horizon
    if (params.has('others')) settings.set({ otherDistricts: params.get('others') === '1' }); // [lod] other districts
    if (params.has('far')) settings.set({ farTextures: params.get('far') === '1' }); // [lod] textured far LOD
    if (params.has('facades')) settings.set({ farFacades: params.get('facades') === '1' }); // [lod] far façades
    if (params.has('glow')) settings.set({ farGlow: params.get('glow') === '1' }); // [lod] far window glow
    if (params.has('skyline')) settings.set({ skylineBake: params.get('skyline') === '1' }); // [lod] skyline bake
    if (params.has('meshes')) settings.set({ skylineMeshes: params.get('meshes') === '1' }); // [lod] skyline stand-ins
    if (params.has('detail')) settings.set({ buildingDetail: snapDetail(Number(params.get('detail')), 1) }); // [lod] building detail distance
    if (params.has('atmos')) settings.set({ atmosphere: params.get('atmos') === '1' }); // [lod] haze (atmosphere)
    if (params.has('fade')) settings.set({ lodFade: params.get('fade') === '1' }); // [lod] dithered LOD fades
    if (params.has('imp')) settings.set({ impostors: params.get('imp') === '1' }); // [lod] character impostors
  }
  if (!gfxPanel) {
    // [render] graphics settings (F10 through the action layer): presets drive the post chain and the world's streaming distances
    gfxPanel = new SettingsPanel(gfx.settings, { chain: () => (backend instanceof WorkerBackend ? backend.chain as never : renderer?.host?.chain), hotkey: '' });
    gfx.settings.subscribe((s) => streaming?.setQuality(worldQuality(s)));
  }
  if (!markers && renderer) {
    markers = new MarkerRenderer(renderer.device, renderer.colorFormat);
    if (!noEntities) renderer.drawables.add(markers);
  }
  store = await AssetStore.open(fs);
  // docs/PERF.md: the workers read the install's indexes while the player logs in (combat data: at character select).
  if (pool) { const old = pool; pool = undefined; old.then((p) => p.dispose(), () => {}); }
  // docs/PERF.md "Hosted load": &derived=<url> reads prebuilt sector bundles and textures (tools/prebuild.ts) from a host
  pool = openExecutor(fs, gfx.supportsBC, { ...(params.has('workers') ? { workers: Number(params.get('workers')) } : backend instanceof WorkerBackend ? { workers: 2 } : {}), derived: sources.derived ?? undefined });
  // docs/RENDER-WORKER.md: the render worker reads the same install with its own reader and asset workers
  if (backend instanceof WorkerBackend) {
    const src = installSource(fs);
    if (!src) throw new Error('this install source can not be opened in the render worker');
    backend.setInstall(src, { ...(params.has('workers') ? { workers: Number(params.get('workers')) } : {}), derived: sources.derived ?? undefined, urgentBelow: Number(params.get('urgent') ?? 1600) });
  }
  // the spawn's sectors (priority = distance, < 1500) and their textures (d / 4 + 100) first, alone (src/workers/pool.ts)
  { const urgent = Number(params.get('urgent') ?? 1600); pool.then((p) => { p.urgentBelow = urgent > 0 ? urgent : Infinity; }, () => {}); }
  // docs/PERF.md "Laptop load": the GOB's field tables (HUD names and icons, door and prop models) from an asset worker
  // (src/ui/install/gob-tables.ts), not parsed on this thread twice; `&gobtables=0` parses them here, as before
  { const p = pool; setGobTablesProvider(params.get('gobtables') === '0' ? null : () => p.then((ex) => ex.submit('gobTables', { type: 'gobTables' }, -1))
    .then((r) => (r.type === 'blob' && r.bytes?.length ? unpackGobTables(r.bytes) : null))); }
  // docs/PERF.md "HUD round 7": the HUD's textures decoded in an asset worker on a cold load; `&uiartworker=0` here
  { const p = pool; setUiArtDecoder(params.get('uiartworker') === '0' ? null : (rid) => p.then((ex) => ex.submit('uiart:' + rid, { type: 'uiArt', rid }, 1700))
    .then((r) => (r.type === 'blob' ? r.bytes : null))); }
  if (avatars) { if (avatars instanceof Avatars) renderer?.drawables.delete(avatars); avatars.clear(); }
  const w = wasm;
  const rs = gfx.settings, bc = gfx.supportsBC;
  // docs/RENDER-WORKER.md step 3a: with the render worker the avatars and their markers load, animate and draw there
  avatars = backend instanceof WorkerBackend ? backend.avatars(store)
    : new Avatars(renderer!.device, renderer!.colorFormat, store, markers!, { decodeBC: bc ? undefined : (f, d, x, y) => w.decodeBC(f, d, x, y), impostors: () => rs.settings.impostors });
  avatars.log = log;
  if (!noEntities && avatars instanceof Avatars) renderer!.drawables.add(avatars);
  // [s8social] your 3D character in the Status and Inventory windows (src/game/character-preview.ts)
  {
    const mp = (window as any).mxoPlay;
    mp.preview?.dispose(); mp.preview = undefined;
    const av = avatars;
    // with the render worker the preview draws on a device of the page's own (docs/RENDER-WORKER.md step 3c)
    const g = renderer ? { device: renderer.device, bc: renderer.supportsBC } : await pageGpu();
    // docs/PERF.md frame round 19: `&previewpoll=0` restores the 60 Hz 3-query DOM polling in CharacterPreview (A/B)
    if (g) mp.preview = new CharacterPreview(g.device, { model: () => av.character(SELF_MARKER)?.model, decodeBC: g.bc ? undefined : (f, d, x, y) => w.decodeBC(f, d, x, y), fastPoll: params.get('previewpoll') !== '0' });
    else log('character preview: no WebGPU device on the page');
  }
  if (objects) { if (objects instanceof WorldObjects) renderer?.drawables.delete(objects); objects.clear(); }
  // docs/RENDER-WORKER.md step 3b: with the render worker the doors, booths and props draw there; the page keeps the index
  const remoteObjects = backend instanceof WorkerBackend ? backend.objects(store) : null;
  objects = remoteObjects?.objects ?? new WorldObjects(renderer!.device, renderer!.colorFormat, store, { decodeBC: bc ? undefined : (f, d, x, y) => w.decodeBC(f, d, x, y) });
  // docs/PERF.md frame round 9: `&objgrid=0` plans doors and booths by scanning every static, as before (A/B)
  if (objects instanceof WorldObjects && params.get('objgrid') === '0') objects.useGrid = false;
  objects.log = log;
  if (!noStatic && objects instanceof WorldObjects) renderer!.drawables.add(objects);
  nav.gate = objects.gate;
  nav.doorClearance = objects.doorClearance;
  // [world8 props] game-object props (cabinets, computers, desks…) from the statics the objects layer streams; they
  // follow objects.reset() through its onReset hook. Checks and lane B's use hooks: mxoPlay.props (src/world/props.ts).
  {
    const mp = (window as any).mxoPlay;
    if (mp.props) { if (!(mp.props instanceof PropsRemote)) renderer?.removeDrawable(mp.props); mp.props.dispose(); }
    if (remoteObjects) mp.props = remoteObjects.props;
    else {
      const { WorldProps } = await import('./world/props');
      mp.props = new WorldProps(renderer!.device, renderer!.colorFormat, store, objects as WorldObjects, { settings: rs, decodeBC: bc ? undefined : (f, d, x, y) => w.decodeBC(f, d, x, y) });
      if (params.get('proplod') === '0') mp.props.animLod = false; // docs/PERF.md frame round 10: A/B
      if (!noStatic) renderer!.addDrawable(mp.props); // docs/RENDER.md: the drawable contract
    }
    mp.props.log = log;
  }
  // [/world8 props]
  // the nameplate occlusion test runs where the frame is drawn (docs/RENDER-WORKER.md step 3c)
  occlusion ??= backend instanceof WorkerBackend ? backend.occlusion : new PlateOcclusion(renderer!.device);
  avatars.set(SELF_MARKER, { kind: 'self' });
  select = new SelectScreen(avatars);
  if (renderer) defaultLighting ??= structuredClone(renderer.lighting);
  if (localPlay) $('install').textContent = `install: ${fs.label}`;
  log(`install: ${fs.label} (${store.rez.size} records)`);
  perfMark('installReady');
}

// ---------------------------------------------------------------- login → character select → world
/** The world generation the last dropped-views log line was for (one line per world change). */
let dropLogGen = -1;
async function login(fromHostedForm = false) {
  combat?.dispose(); combat = undefined;
  if (net.inWorld || streaming) await teardownWorld('login');
  session.reset();
  client?.close();
  world.clear(); watch.clear();
  perfMark('login');
  const url = proxyUrl();
  client = await ProxyClient.connect(url);
  perfMark('connected');
  gameHud?.destroy(); gameHud = undefined; panelRemove = null; hardlineUi?.destroy(); hardlineUi = undefined; elevatorUi?.reset(); elevatorUi = undefined; // the HUD mounts with the character (enterWorld)
  // [missions] mission state, server teleports, E on mission NPCs / objects, ?e2e=mission (src/game/mission-mount.ts)
  missions?.dispose();
  missions = mountMissions({
    client, hud: () => gameHud, nav, objects: () => objects, log, position: () => net.feet,
    moveTo: (p) => { net.feet = [...p]; nav.current = null; nav.vy = 0; sendPosition(true); },
    walkTo: (x, z, speed) => walkTo(x, z, speed).then((f) => f ?? null),
    viewProj: () => backend?.viewProj() ?? undefined, size: () => ({ w: cssSize.w, h: cssSize.h }),
    snap: params.has('snap') ? snap : undefined, combat: () => combat,
    frame: async () => { await tick(12); drawFrame(performance.now(), 0); const b = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, 'image/jpeg', 0.9)); return b ? { image: await createImageBitmap(b), scene: canvas } : null; },
  });
  log(`proxy: session ${client.hello!.session}${client.hello!.dev ? ', disposable dev server' : ''}${client.hello!.observer ? ', observer ' + client.hello!.observer : ''}`);
  const c = client;
  c.on((e) => {
    if (e.t === 'problem') log(`problem (${e.src}): ${e.text}`);
    if (e.t === 'error') log(`proxy error: ${e.text}`);
    // Between an 81 07 and its 06 (and after 80 fe 00) the server's self views belong to no world we keep: dropped,
    // else they stay as ghost entities with avatars until the next unload (src/game/session.ts acceptsViews).
    const stale = (e.t === 'creation' || e.t === 'view') && e.src === 'self' && !session.acceptsViews();
    if (stale && e.t === 'view') {
      session.droppedViews++;
      if (dropLogGen !== session.generation) { dropLogGen = session.generation; log(`dropped a self view list that came during the world change (phase ${session.phase}): the old transport's`); }
    }
    if (e.t === 'creation' && !stale) (e.src === 'self' ? world : watch).hints.push(hintFrom(e));
    if (e.t === 'view' && !stale) {
      const v = c.views.at(-1)!;
      const r = (e.src === 'self' ? world : watch).ingest(v.bytes, v.at);
      if (e.src === 'self') {
        objects?.noteCreations(r.events);
        // [world8 movement] every own-view update of the list (a jump reply holds the delta and then a positional view)
        for (const ev of r.events) if (ev.type === 'update' && ev.view === 2 && ev.attrs) moves.controller.onOwnAttrs(ev.attrs);
        // [items] the HUD's own vitals from the same decoded updates (a jump reply's IS debit has a state part too)
        // [parity] non-self entity vitals / death (SendNpcDies part 07) also stay synced in HudState for Target.uia and corpse Search
        for (const ev of r.events) {
          if (ev.type !== 'update' || ev.guessed) continue;
          if (ev.view === 2) { if (ev.attrs) gameHud?.state.onSelfAttrs(ev.attrs); }
          else { const wEn = world.entities.get(ev.view); if (ev.attrs || wEn) gameHud?.state.onEntityAttrs(ev.view, ev.attrs, wEn?.dead); }
        }
        // [openers] every positional own-view update (a list can carry one, then an attribute-only one: world.own keeps the last)
        for (const ev of r.events) if (ev.type === 'update' && ev.view === 2 && ev.state?.pos) { net.ownPositions.push({ at: performance.now(), pos: [...ev.state.pos], flags: ev.state.flags }); if (net.ownPositions.length > 200) net.ownPositions.shift(); }
        onOwnCorrection();
      }
    }
    if (e.t === 'rpc' && e.src === 'self') {
      const r = c.rpcs.at(-1)!;
      const chat = r && parseChat(r.bytes);
      if (chat) {
        net.serverSays = { text: chat.text, at: performance.now() };
        if (/^(Sector |No sector)/.test(chat.text)) net.sector = net.serverSays;
        log(`server: ${chat.text}`);
      }
      // World changes, the Loading Area, jack-out, booths and elevators (src/game/session.ts).
      if (r) session.onRpc(r.bytes);
      if (r) moves.controller.onRpc(r.bytes); // [world8 movement] the jump's 80 c3 clock echo
    }
  });
  net.user = $<HTMLInputElement>('user').value;
  // docs/PERF.md: the dev server's character-select looks (a harness-only lookup) load during the auth round trip
  devRsi = client.hello?.dev ? fetchDevRsi(devBase(), net.user).finally(() => perfMark('devRsi')) : undefined;
  const auth = await client.login(net.user, $<HTMLInputElement>('pass').value);
  if (!localPlay) {
    const sessionClient = client;
    sessionClient.onDisconnect(() => {
      if (sessionClient !== client) return;
      document.exitPointerLock?.();
      const lost = $<HTMLDialogElement>('lost-connection');
      lost.oncancel = (event) => event.preventDefault();
      lost.querySelector('button')!.onclick = () => location.reload();
      lost.showModal();
    });
  }
  if (door.active) $<HTMLInputElement>('pass').value = ''; // the password doesn't stay in the page once used
  perfMark('auth');
  log(`auth: user ${auth.userId}, ${auth.characters.length} characters`);
  net.characters = [...auth.characters];
  await showSelect(fromHostedForm);
  return auth;
}

/**
 * docs/PERF.md "Laptop load": the HUD view waits for this (opened once the player has control and the first frames are
 * drawn), so its build isn't on the select → control path. `&hudlate=0` builds it at select, as before.
 */
let hudGate: { promise: Promise<void>; open: () => void } | null = null;
function openHudGate() {
  const g = hudGate;
  if (!g) return;
  requestAnimationFrame(() => requestAnimationFrame(() => g.open()));
}

/** A fresh HUD for the current proxy connection (each world session starts with clean HUD state). */
function remountHud() {
  gameHud?.destroy();
  panelRemove = null;
  if (!client) return;
  hudGate?.open(); // a previous gate nobody opened (a failed select): let its HUD go
  let open!: () => void;
  hudGate = params.get('hudlate') === '0' ? null : { promise: new Promise<void>((r) => { open = r; }), open: () => open() };
  gameHud = mountHud($('ui'), client, { get store() { return store; }, position: () => net.feet, yaw: () => cam.yaw, get settings() { return gfx?.settings; }, chain: () => (backend instanceof WorkerBackend ? backend.chain as never : renderer?.host?.chain),
    onMissionsOpen: () => { $('first-mission').hidden = true; },
    opponent: (view) => { const id = combat?.controller.opponent(view === 2 ? SELF_MARKER : view); return id === SELF_MARKER ? 2 : id; },
    inFight: () => !!(combat?.inFight || combat?.ui.inCombat),
    conditions: (view) => attrUint(world.entities.get(view)?.attrs.ConditionStateFlags),
    entityPos: (view) => world.entities.get(view)?.pos, freeFireSlot: () => combat?.freeFireSlot, forceCombat: () => combat?.forceCombat,
    forceCombatAct: () => { combat?.act.engage(); }, freeFireAct: () => { combat?.act.fire(); },
    selectForceCombat: (sel) => { combat?.selectForceCombat(sel); }, selectFreeFire: (slot) => { combat?.selectFreeFire(slot); },
    openSupport: (bug = false) => parity?.openSupport(bug), jackOut: () => { jackOut(); },
    toggleCrew: () => { void social?.crew.toggle(); }, toggleFaction: () => { void social?.faction.toggle(); },
    openBackground: () => { parity?.playerInfo('set', ''); },
    hasSimulacra: () => !!parity?.sim.sim,
    toggleSimulacra: () => { parity?.simWin.toggle(); },
    openMail: () => { parity?.openMail(); },
    toggleTeam: () => { void social?.team.toggle(); },
    onAbilityCast: (id) => (id === HYPER_JUMP_ABILITY || id === HYPER_JUMP_BETA ? (hyperJumpAim.toggle(), true) : false) }, { viewAfter: hudGate?.promise });
  // The automatic database-save notification is useful only in the development client.
  if (!localPlay) gameHud.state.chatFilters.push(line => line.stringId !== 0x2e000064);
  // [session] the hardline / elevator / jack-out panel, through the HUD (it follows the css -> uia swap)
  panel.hide();
  panelRemove = gameHud.addPanel('session', panel.el, { rect: { x: 500, y: 110, w: 270, h: 330 }, frame: false });
  hardlineUi?.destroy(); hardlineUi = new HardlineWindows(gameHud, () => store, log); // [parity] with the HUD, so the Loading Area has it too
  elevatorUi?.reset(); elevatorUi = new ElevatorWindow(hardlineUi.host); // [parity] ElevatorPanel.uia
  worldMenu?.destroy();
  worldMenu = mountWorldMenu({
    hud: gameHud, client, store: () => store, canvas,
    viewProj: () => backend?.viewProj() ?? null,
    world, avatars: () => avatars, combat: () => combat, social: () => social, parity: () => parity,
    missions: () => missionsOf(client!), objects: () => objects,
    feet: () => net.feet, inWorld: () => net.inWorld,
    suppressContextMenu: () => hyperJumpAim.active,
    openBooth: (d) => openBooth(d),
    usePanel: (d) => { elevatorAt = d; client?.rpc(staticUseRecord(d.mxoId, SN.PANEL_USE)); log(`use elevator panel 0x${d.mxoId.toString(16)} (sector ${d.sector})`); },
    useDoorStatic: (d) => { client?.rpc(staticUseRecord(d.mxoId, 3)); log(`use door 0x${d.mxoId.toString(16)} (goid ${d.goid})`); },
    log,
  });
}

/** The dev looks for the next select screen, fetched with the login (fetchDevRsi). */
let devRsi: Promise<Map<number, Uint8Array>> | undefined;

// Loading combat and the HUD competes with the creator for bandwidth and main-thread time.
// A new player needs their form and first 3D preview before either of these.
function preloadWorldUi(st: AssetStore) {
  preloadCombat(st).catch(() => {});
  if (params.get('hud') !== 'css') void import('./ui/uia/hud').then((m) => m.loadHudLayouts(st)).then(() => perfMark('hudLayouts')).catch(() => {});
}

/** Character select: the account's characters as avatars in a row, a button each, and the create form. */
async function showSelect(firstLogin = false) {
  intro.open = false;
  introVideo.pause();
  document.body.dataset.screen = 'characters';
  $<HTMLButtonElement>('logout').disabled = false;
  const box = $('chars');
  box.innerHTML = '';
  const status = $('character-status');
  const connection = client;
  if (!localPlay) {
    document.body.classList.remove('has-preview');
    $('panel').querySelector('h1')!.textContent = net.characters.length ? 'Choose a character' : 'Create your first character';
    status.textContent = 'Logged in. Loading characters…';
  }
  perfMark('selectScreen');
  const entries = await selectEntries(net.characters, { proxy: proxyUrl(), devBase: client?.hello?.dev ? devBase() : undefined, user: net.user, devRsi });
  if (connection !== client) return;
  if (!localPlay) document.body.classList.toggle('has-preview', entries.length > 0 && entries.every((e) => e.rsi));
  status.textContent = '';
  devRsi = undefined; // a later select (after a jack-out) asks again
  perfMark('selectLooks');
  if (store && (localPlay || entries.length)) preloadWorldUi(store);
  if (!net.inWorld) {
    door.status(entries.length ? 'Choose a character.' : 'Create your first character.', 'ok');
    select?.show(entries);
    // docs/PERF.md frame round 30: when the line-up stands drawn (what a player waits for after logging in)
    void avatars?.settled().then(() => perfMark('lineUp'));
    log(`character select: ${entries.map((e) => `${e.handle} (${e.source === 'none' ? 'no look yet' : 'look from ' + e.source})`).join(', ')}`);
  }
  const run = async (message: string, action: () => Promise<void>, failure: string) => {
    if (!localPlay) {
      status.textContent = message;
      box.inert = true;
    }
    try {
      await action();
      if (connection === client) status.textContent = '';
    } catch (e) {
      if (!localPlay && connection === client) status.textContent = failure;
      log('error: ' + (e as Error).message);
    } finally {
      if (connection === client) box.inert = false;
    }
  };
  entries.forEach((ch, i) => {
    const b = document.createElement('button');
    let replay = !localPlay && params.get('intro') === '1';
    b.textContent = localPlay ? `${ch.handle} (${ch.charId})` : replay ? `Start training as ${ch.handle}` : `Enter world as ${ch.handle}`;
    b.className = 'primary';
    b.onmouseenter = () => select?.select(i);
    b.onfocus = () => select?.select(i);
    b.onclick = () => run(`Entering the world as ${ch.handle}…`, async () => {
      if (replay) {
        await train(ch.rsi, 'enter');
        replay = false;
        b.textContent = `Enter world as ${ch.handle}`;
        params.delete('intro');
      }
      await entering(ch.handle, () => enterWorld(ch.charId, ch.handle));
    },
      'Could not enter the world. Log out and try again.');
    box.append(b);
  });
  const c = document.createElement('button');
  c.textContent = localPlay ? 'Create…' : 'Create character';
  if (!entries.length) c.className = 'primary';
  const openCreator = () => run('Opening character creator…', createForm,
    'Could not load the character creator. Select Create character to retry.');
  c.onclick = openCreator;
  box.append(c);
  if (!localPlay && entries.length && params.get('intro') !== '1') {
    const practice = document.createElement('button');
    practice.textContent = 'Practice controls';
    practice.onclick = () => run('Opening training…', async () => {
      await train(entries[0].rsi, 'practice');
      await showSelect();
    }, 'Training unavailable. You can still enter the world.');
    box.append(practice);
  }
  if (firstLogin && !entries.length) await openCreator();
}

// [world8 create] The creation screen (src/game/create-panel.ts): name, trait, sex, body and every appearance choice of
// the install's StartingCharacterData.xml, previewed as the select screen's only avatar; margin 0c gets the 16 fields.
// mxoPlay.createCharacter({ handle, sex: 'female', body: 'slender', head, hair, clothes: { shirt: 842 }, ... }) creates
// and enters the world, and returns what it sent plus the server's row and self-view RSI (compareCreated).
let creationData: { store: AssetStore; data: Promise<import('./game/creation-data').CreationData> } | undefined;
async function loadCreation() {
  if (!store || !avatars) throw new Error('open an install first');
  if (creationData?.store !== store) {
    const st = store, lib = avatars.lib;
    const url = st.fs instanceof HttpRangeFS ? sources.creation : undefined;
    creationData = { store, data: import('./game/creation-data').then((m) => m.loadCreator(st, url, () => lib.rsiLibrary())) };
  }
  const [data, panel] = await Promise.all([creationData.data, import('./game/create-panel')]);
  return { data, panel };
}
let createPanel: import('./game/create-panel').CreatePanel | undefined;
async function createForm() {
  if (createPanel?.el.isConnected) return;
  const connection = client;
  perfMark('creatorStart');
  try {
    const { data, panel } = await loadCreation();
    if (connection !== client || net.inWorld) return;
    log(`creation: ready in ${data.ms} ms (${data.catalog.male.unresolved.length + data.catalog.female.unresolved.length} unresolved choices)`);
    let firstPreview = true;
    createPanel = new panel.CreatePanel({
      data, hosted: !localPlay, training: !localPlay && !net.characters.length,
      preview: (rsi) => {
        if (net.inWorld || !select || !avatars) return;
        select.show([{ charId: -1, handle: '', rsi, source: 'none' }]);
        if (localPlay) return;
        // Show loading in the preview area so the form is usable and its buttons never shift.
        const status = $('creator-preview');
        status.textContent = 'Loading your preview…';
        status.setAttribute('aria-busy', 'true');
        const finish = (failed: boolean) => {
          // Appearance edits can overtake the first model download.
          if (client !== connection || select?.entries[0]?.rsi !== rsi || !createPanel?.el.isConnected) return;
          status.textContent = failed ? 'Preview unavailable. Try another look.' : '';
          status.removeAttribute('aria-busy');
          if (firstPreview) {
            firstPreview = false;
            perfMark('creatorPreview');
            if (store && !net.inWorld && !net.characters.length) preloadWorldUi(store);
          }
        };
        void avatars.settled().then(() => finish(!!select?.info()[0]?.failed), () => finish(true));
      },
      onCreate: async (r, training) => {
        if (training) {
          await train(data.catalog.rsi(r.appearance), 'create');
          // A handle can be taken after training. Keep the look and retry directly.
          if (createPanel) createPanel.finishTraining();
        }
        await entering(r.handle, () => createCharacter(r));
        createPanel?.close();
      },
      onCancel: () => { void showSelect(); },
    });
    document.body.append(createPanel.el);
    if (!localPlay) document.body.dataset.screen = 'create';
    perfMark('creatorForm');
  } catch (e) {
    if (connection === client) creationData = undefined;
    throw e;
  }
}
async function scriptedCreate(o: import('./game/create-panel').CreateOptions) {
  const { data, panel } = await loadCreation();
  const req = panel.createRequest(data, o);
  const sent = panel.describeRequest(data, req);
  const created = await createCharacter(req);
  const self = client!.creations.filter((c) => c.src === 'self' && c.view === 2).at(-1)?.attrs.RSIDescription ?? null;
  let row: number[] | null = null;
  if (client!.hello?.dev) {
    try { row = ((await (await fetch(`${devBase()}/dev/rsi?user=${encodeURIComponent(net.user)}`)).json()) as { charId: number; values: number[] }[]).find((x) => x.charId === created.charId)?.values ?? null; } catch { /* not a dev server */ }
  }
  return { ...created, ...sent, server: panel.compareCreated(sent.row, row, self) };
}
Object.assign((window as any).mxoPlay, { createCharacter: scriptedCreate, creation: () => loadCreation().then((x) => x.data), get createPanel() { return createPanel; } });

/** Margin character creation, then into the world on the same margin (proxy create). */
async function createCharacter(c: { handle: string; first: string; last: string; background: string; trait: number; appearance?: import('./game/appearance').Appearance }) {
  if (!client) throw new Error('log in first');
  log(`creating ${c.handle} (trait ${c.trait}${c.appearance ? ', ' + c.appearance.sex : ''})…`);
  const mark = client.rpcs.length;
  remountHud();
  const { appearance, ...rest } = c;
  const created = await client.create({ ...rest, appearance: appearance ? (await import('./game/appearance')).marginFields(appearance, (await loadCreation()).data.catalog) : undefined });
  log(`created ${created.handle} (${created.charId})`);
  net.characters.push({ handle: created.handle, charId: created.charId });
  net.charId = created.charId; net.handle = created.handle;
  await enterLoaded(mark);
  return created;
}
// [/world8 create]

// The stock loading screen (Splash.uia, src/ui/uia/loading-splash.ts) from choosing a character to control.
let splash: import('./ui/uia/loading-splash').LoadingSplash | null | undefined;
async function loadingSplash() {
  if (splash === undefined && store && params.get('hud') !== 'css') {
    const st = store;
    splash = await Promise.all([import('./ui/uia/hud'), import('./ui/uia/loading-splash')])
      .then(async ([h, m]) => new m.LoadingSplash(await h.loadHudLayouts(st))).catch(() => null);
  }
  return splash ?? null;
}
const splashAt = (stage: import('./ui/uia/loading-splash').SplashStage, frac: number) => splash?.progress(stage, frac);

// Keep character selection and the unfinished world out of sight during the handoff.
async function entering(handle: string, load: () => Promise<unknown>) {
  const transition = $('transition');
  if (!localPlay) {
    transition.textContent = `Entering the world as ${handle}…`;
    transition.hidden = false;
    $('panel').inert = true;
  }
  try {
    await load();
    if (!localPlay && net.inWorld && atUriahStart() && !missions?.state.active && gameHud?.state.self.level === 1) {
      $('open-contacts').textContent = touch?.visible ? 'Open contacts' : 'Open contacts (J)';
      $('first-mission').hidden = false;
    }
  } finally {
    transition.hidden = true;
    $('panel').inert = false;
  }
}

function atUriahStart() {
  return net.district === 1 && !!net.spawn && dist(net.spawn, [12300, -704, 59700]) < 2;
}

async function enterWorld(charId: number, handle: string) {
  if (!client || !store || !gfx || !wasm) throw new Error('connect and open an install first');
  const connection = client;
  net.charId = charId; net.handle = handle;
  (await loadingSplash())?.show('negotiating');
  perfMark('select');
  log(`select ${handle}: margin load…`);
  const t0 = performance.now();
  const mark = client.rpcs.length;
  remountHud();
  let tries = 0, sawInUse = false;
  for (; ; tries++) {
    if (connection !== client) return;
    try { await connection.select(charId); break; } catch (e) {
      // The server releases a character 30 s after its last UDP packet, after a jack-out too (docs/SESSION.md).
      // "no world session" in that window answers a stray rpc/view, not the select (src/net/client.ts).
      const msg = (e as Error).message;
      if (!selectRetryable(msg, sawInUse) || tries >= 40) throw e;
      if (!sawInUse) log(`${handle} is still in use on the server (a previous session); retrying every 2 s…`);
      sawInUse ||= /already in use/i.test(msg);
      if (sawInUse && !localPlay) $('transition').textContent = `Reconnecting ${handle}… Waiting for the last session to close.`;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  if (connection !== client) return;
  perfMark('worldSession');
  net.release = { ms: Math.round(performance.now() - t0), tries };
  log(`world session up (${(performance.now() - t0).toFixed(0)} ms${tries ? `, after ${tries} retries while the server still held the character` : ''}); waiting for the server's world load (RPC 06)`);
  await enterLoaded(mark);
}

/** After select or create: the first 06 since `mark`, loaded like every later one; then the session runs. */
async function enterLoaded(mark: number) {
  const c = client!;
  const rec = await c.waitFor(() => c.rpcs.slice(mark).find((r) => r.src === 'self' && parseLoadWorld(r.bytes)), 'RPC 06 (load world)');
  const w = parseLoadWorld(rec.bytes)!;
  perfMark('rpc06');
  const district = SN.loadWorldDistrict(rec.bytes);
  select?.hide();
  try { await loadInto({ ...w, district, loadingArea: district === SN.LOADING_AREA }); } finally { openHudGate(); splash?.hide(); }
  document.body.dataset.screen = 'game';
  session.entered();
  if (district === SN.LOADING_AREA) session.phase = 'loadingArea';
  $<HTMLButtonElement>('jackout').disabled = false;
  $<HTMLButtonElement>('logout').disabled = false;
  door.setInWorld(true);
}

/**
 * Loads the world a 06 names (the first one after select, and every one after a world change): the sector index,
 * 05 and the self spawn, the streaming world, nav with interiors, doors, booths and elevators, then 0c 01 and combat.
 * The Loading Area has no spawn: it shows the hardline picker instead.
 */
async function loadInto(w: LoadWorld) {
  if (!client || !store || !gfx) throw new Error('not connected');
  // a travel opens the loading screen here (a select opened it already)
  if (!splash?.shown) (await loadingSplash())?.show('loadingWorld');
  try { await loadIntoWorld(w); } finally { splash?.hide(); }
}
async function loadIntoWorld(w: LoadWorld) {
  if (!client || !store || !gfx) throw new Error('not connected');
  const c = client;
  splashAt('loadingWorld', 0);
  net.metr = w.metr; net.env = w.env; net.district = w.district;
  log(`server says load ${w.metr}${w.env ? ' (' + w.env + ')' : ''}, district ${w.district}`);
  if (w.loadingArea) return loadLoadingArea(w);
  net.sectors = await loadWorldIndex(store, w.metr);
  perfMark('worldIndex');
  splashAt('loadingWorld', 0.1);
  // Stage 1 streaming world: sectors load/unload around the camera in workers (src/world/world.ts). docs/PERF.md: it opens
  // (sky, silhouette index) while the server spawns us, and combat mounts alongside (its data was preloaded at install).
  streaming?.dispose(); streaming = undefined;
  const combatP = startCombat();
  const worldP = openWorld(w.metr, { env: w.env, quality: params.get('quality') ?? worldQuality(gfx.settings.settings), log, infos: net.sectors });
  const cmark = c.creations.length;
  c.rpc(RPC.spawnReady);
  log('sent 05 CLIENT_SPAWN_READY; waiting for the self spawn');
  const self = await c.waitFor(() => c.creations.slice(cmark).find((x) => x.src === 'self' && x.view === 2), 'the self-view creation', 30000)
    .catch((e) => { worldP.then((x) => x.dispose(), () => {}); throw e; });
  const spawn = parsePosition(self.attrs.Position);
  if (!spawn) throw new Error('self creation has no Position');
  perfMark('spawn');
  splashAt('loadingWorld', 0.3);
  net.spawn = spawn; net.feet = [...spawn]; net.inWorld = false; net.lastSent = [...spawn];
  cam.pos = [spawn[0], spawn[1] + EYE, spawn[2]];
  log(`spawned at ${fmt(spawn)} (server-given, view 2 creation, ${Object.keys(self.attrs).length} attributes)`);
  const rsi = self.attrs.RSIDescription ? unhex(self.attrs.RSIDescription) : null;
  avatars?.set(SELF_MARKER, { kind: 'self', rsi, name: net.handle });
  if (rsi) rememberLook(proxyUrl(), net.charId, rsi);

  const here = sectorAt(spawn) ?? net.sectors[0];
  const pick = nearestSectors(net.sectors, here, Number(dev?.count.value) || 49);
  log(`loading ${pick.length} sectors around ${here.name}…`);
  const t1 = performance.now();
  // docs/PERF.md: the elevators and the nav of the 4 sectors nearest the spawn load from here, alongside the world;
  // the rest of the ring follows in the background once the player has control.
  const st = store;
  const navP = (async () => {
    // Elevators: the world's cooked_cod (TransportSpace per floor), read once per world (src/formats/codf.ts).
    cooked = await st.readPath(w.metr.replace(/\.metr$/, '.cooked_cod')).then(cookedChunks, () => null);
    perfMark('cooked');
    const n = await loadNav(nearestSectors(net.sectors, here, Number(params.get('navFirst') ?? 4)));
    perfMark('nav');
    return n;
  })();
  streaming = await worldP;
  streaming.useBundles = params.get('rb') !== '0'; // docs/PERF.md: &rb=0 encodes the world's batches each frame (A/B)
  streaming.useRing = params.get('ring') !== '0'; // &ring=0: no near-ring cache file (A/B)
  streaming.occlusion = params.get('occlusion') !== '0'; // [lod] &occlusion=0: GPU culling by frustum only
  streaming.reuseInteriors = params.get('intreuse') !== '0'; // docs/PERF.md frame round 12: &intreuse=0 uploads every interior bundle that arrives (A/B)
  streaming.reuseDraw = params.get('drawmemo') !== '0'; // docs/PERF.md frame round 13: &drawmemo=0 walks the sectors every frame (A/B)
  streaming.mergeDraw = params.get('drawmerge') !== '0'; // docs/PERF.md frame round 14: &drawmerge=0 replays each sector's recording separately while still (A/B)
  streaming.reuseShadow = params.get('shadowmemo') !== '0'; // docs/PERF.md frame round 15: &shadowmemo=0 walks shownExt every cascade draw (A/B)
  streaming.perPlacementInteriors = params.get('intparts') !== '0'; // docs/PERF.md frame round 16: &intparts=0 uses legacy per-sector combined interior bundles (A/B)
  streaming.clusterCull = params.get('clustercull') !== '0'; // docs/PERF.md frame round 17: &clustercull=0 walks all sectors without cluster culling (A/B)
  streaming.reuseExteriors = params.get('extreuse') !== '0'; // docs/PERF.md frame round 18: &extreuse=0 disables identical-tier exterior reuse and exterior GPU LRU (A/B)
  streaming.reuseInteriorParts = params.get('intcache') !== '0'; // docs/PERF.md frame round 20: &intcache=0 disables the recently-unloaded interior-placement GPU LRU (A/B)
  // docs/PERF.md frame round 21: `&cachebudget=0` restores fixed 48+64 MiB caps; `&cachetier=<tier>` forces a hardware tier for A/B
  {
    const ct = params.get('cachetier');
    const mapped = ct === 'integrated4g' ? 'integrated-4g' : ct === 'lowmem' ? 'low-memory' : ct;
    if (params.get('cachebudget') === '0') streaming.setCacheTier('fixed');
    else if (mapped && mapped in WORLD_CACHE_TIERS) streaming.setCacheTier(mapped as WorldCacheTier);
  }
  perfMark('worldCreated');
  splashAt('loadingWorld', 0.5);
  // docs/PERF.md: controllable once the sectors within 1500 of the spawn show; the rest of the near ring streams in after.
  // docs/PERF.md "Laptop load": only the near ring's jobs start until it's shown (`&hold=0` lets everything run, as before)
  const wk = backend instanceof WorkerBackend ? backend : null; // docs/RENDER-WORKER.md: its asset workers stream the world
  const ex = params.get('hold') !== '0' && !wk ? await pool?.catch(() => null) : null;
  if (ex) ex.holdAbove = Number(params.get('urgent') ?? 1600);
  if (wk && params.get('hold') !== '0') wk.hold(Number(params.get('urgent') ?? 1600));
  const readyP = streaming.ready(spawn, 20000, Number(params.get('readyRadius') ?? 1500)).then(() => perfMark('worldReady'))
    .finally(() => { if (ex) ex.holdAbove = Infinity; if (wk && params.get('hold') !== '0') wk.hold(Infinity); });
  const t2 = performance.now();
  const navCount = await navP;
  splashAt('loadingWorld', 0.7);
  await readyP;
  splashAt('creatingRsi', 0);
  const g = { stats: { triangles: streaming.stats().triangles } };
  net.navRest = loadNavGradually(pick);
  net.loaded = { sector: here.name, sectors: pick.length, triangles: g.stats.triangles, ms: Math.round(t2 - t1), navSectors: navCount, navMs: Math.round(performance.now() - t2) };
  log(`loaded ${g.stats.triangles.toLocaleString()} tris in ${(t2 - t1).toFixed(0)} ms; nav for ${navCount} sectors in ${(performance.now() - t2).toFixed(0)} ms`);
  // Stand on the floor the server's position is above.
  const hit = nav.locate(spawn[0], spawn[1], spawn[2]);
  net.navHit = hit;
  log(hit ? `spawn on nav: sector ${hit.sector.info.index} region ${hit.region} polygon ${hit.polygon} floor ${hit.floorY.toFixed(1)} (position − 95 = ${(spawn[1] - POSITION_ABOVE_FLOOR).toFixed(1)})` : 'spawn is on no nav polygon');

  c.rpc(RPC.loadingComplete);
  splashAt('startingWorld', 0);
  await combatP;
  perfMark('combat');
  startSocial(); // [s8social]
  cam.pos = [spawn[0], spawn[1] + EYE, spawn[2]];
  net.inWorld = true; // only now does movement go to the server
  // The hardline is just a metre east. Keep it beside the follow camera on arrival.
  if (atUriahStart()) cam.yaw = thirdPerson ? Math.PI * .89 : -Math.PI / 2;
  perfMark('inWorld');
  cam.pitch = -0.08;
  if (dev) dev.ask.disabled = dev.save.disabled = false;
  memNote(`in ${w.metr.split('/').pop()}`);
  log('in world: walk with WASD on the nav mesh; your position goes to the server at 10 Hz');
}

/**
 * docs/PERF.md: the rest of the nav ring after entering a world, three sectors at a time with a task break between
 * (all 40 at once parsed in one 200 ms burst just as the player got control).
 */
async function loadNavGradually(sectors: SectorInfo[]) {
  let n = 0;
  const tok = session.token();
  for (let i = 0; i < sectors.length && !tok.stale(); i += 3) {
    n += await loadNav(sectors.slice(i, i + 3), 5000);
    await new Promise((r) => setTimeout(r, 16));
  }
  return n;
}

/** Sector indices whose nav is being read (the background ring and ensureNav can ask for the same one). */
const navInFlight = new Set<SectorInfo>();
async function loadNav(sectors: SectorInfo[], priority = -1) {
  let n = 0;
  // A load still reading when the world is left (ensureNav while walking, then a booth) must not add the old world's
  // nav, statics and elevators to the next one.
  const tok = session.token();
  await Promise.all(sectors.map(async (s) => {
    if (nav.has(s.index) || navInFlight.has(s) || !s.nav || !store!.has(s.nav)) return;
    navInFlight.add(s);
    try {
      // docs/PERF.md "Laptop load" + frame round 22: an asset worker reads and parses the sector's nav and statics
      // (or takes them from the derived cache, prebuilt on a host) and hands back flat typed arrays. By default
      // decodeSectorNavPack keeps those typed arrays compact on NavSector without expanding ~100+ MiB of NavPolygon/
      // NavEdge JS objects (`&compactnav=0` unpacks objects for A/B; `&navpack=0` parses on the main thread).
      const ex = pool && params.get('navpack') !== '0' ? await pool.catch(() => null) : null;
      const compactNav = params.get('compactnav') !== '0';
      let pack: SectorNavPack | null = null;
      let compactPack: DecodedSectorNavPack | null = null;
      if (ex) {
        try {
          const r = await ex.submit('navpack:' + s.index, { type: 'navpack', metr: net.metr, sector: s }, priority);
          if (r.type === 'blob' && r.bytes?.length) {
            if (compactNav) compactPack = decodeSectorNavPack(r.bytes);
            else pack = unpackSectorNav(r.bytes);
          }
        } catch (e) { if (!(e instanceof CancelledError)) log(`nav ${s.name}: worker: ${(e as Error).message}`); }
      }
      if (compactPack) {
        if (tok.stale()) return;
        nav.add(s, { regions: [], packed: compactPack.packed }, compactPack.outdoorRegions); n++;
        if (compactPack.statics) objects?.addSectorStatics(s, compactPack.statics); else await objects?.addSector(s);
      } else if (pack) {
        if (tok.stale()) return;
        // No region shift: the live server numbers interiors as the record walk does (docs/WORLDOBJ.md).
        nav.add(s, { regions: pack.regions }, pack.outdoorRegions); n++;
        if (pack.statics) objects?.addSectorStatics(s, pack.statics); else await objects?.addSector(s);
      } else {
        // the sector's .nav, .sidi, .sid and .sidgo asked for at once and each read once; the interiors the .sidi
        // places (INAV), and the sector's doors and other objects
        const src = sectorReads(store!, [s.nav, s.sidi, s.sid, s.sidg]);
        const l = await loadSectorNav(src, s, parseNav(await src.read(s.nav)).regions, inavCache, { serverShift: false });
        if (tok.stale()) return;
        nav.add(s, { regions: l.regions }, l.outdoorRegions); n++;
        await objects?.addSector(s, src.read);
      }
      if (tok.stale()) return;
      if (cooked?.[s.index]) { try { objects?.setTransportSpaces(s.index, transportSpaces(parseCodf(cooked[s.index]))); } catch { /* no elevators */ } }
    } catch (e) { log(`nav ${s.name}: ${(e as Error).message}`); } finally { navInFlight.delete(s); }
  }));
  return n;
}

/** These records read now and in parallel, each once; other rids go to the store as usual. */
function sectorReads(st: AssetStore, rids: number[]) {
  const reads = new Map<number, Promise<Uint8Array>>();
  for (const r of rids) if (r && st.has(r) && !reads.has(r)) { const p = st.read(r); p.catch(() => {}); reads.set(r, p); }
  return { has: (rid: number) => st.has(rid), read: (rid: number) => reads.get(rid) ?? st.read(rid) };
}

const inavCache = new Map<number, Promise<NavPolygon[] | null>>();
/** The current world's cooked_cod chunks (elevators), one per sector index. */
let cooked: Uint8Array[] | null = null;
let navCenter: SectorInfo | undefined;
/** A loaded floor can't be left until the adjacent one is loaded too. */
function ensureNav(p: V3) {
  if (!store) return;
  const s = sectorAt(p);
  if (!s || s === navCenter) return;
  navCenter = s;
  void loadNav(navNeighborhood(net.sectors, s));
}

/** docs/PERF.md frame round 2: the last hit is checked first (callers ask every frame, about the same spot). */
let sectorHit: { list: typeof net.sectors; s: (typeof net.sectors)[number] } | null = null;
function sectorAt(p: V3 | number[]) {
  const inside = (s: (typeof net.sectors)[number]) => p[0] >= s.min[0] && p[0] <= s.max[0] && p[2] >= s.min[2] && p[2] <= s.max[2];
  if (sectorHit && sectorHit.list === net.sectors && inside(sectorHit.s)) return sectorHit.s;
  const s = net.sectors.find(inside);
  sectorHit = s ? { list: net.sectors, s } : null;
  return s;
}

/** The server moving us (an own-view update with a position, e.g. a correction). */
let ownSeen = 0;
function onOwnCorrection() {
  const o = world.own;
  if (!o || o.at === ownSeen) return;
  ownSeen = o.at;
  const p = o.ev.state?.pos;
  // [world8 movement] own-view MovementScale (Hyper Speed) and the jump delta; the full-peak Hyper Jump's positional
  // self view is the takeoff point (AbilityPackets.SendHyperJumpWithOneStep), not a correction.
  // [world8 sky] the own view's sim time (ms) drives the game clock (src/world/game-clock.ts)
  if (o.ev.state?.time !== undefined && params.get('clock') !== 'wall') defaultGameClock().fromSimTime(o.ev.state.time);
  const jf = moves.controller.flight ?? moves.controller.pending;
  if (p && jf && Math.hypot(p[0] - jf.from[0], p[1] - jf.from[1], p[2] - jf.from[2]) < 5) return;
  if (p && net.inWorld && moves.controller.busy) moves.controller.abort('the server set our position');
  if (p && net.inWorld) {
    log(`server set our position to ${fmt(p)} (own view, flags ${o.ev.state!.flags.toString(16)})`);
    net.feet = [...p]; net.lastSent = [...p];
    elevatorRide.server(p[1]);
    // A teleport's (or the post-fight handoff's) heading turns the character and the camera (src/game/teleport-yaw.ts).
    const yaw = teleportYaw(o.ev.state, net.lastSentYaw, thirdPerson && atUriahStart() ? net.spawn : null);
    if (yaw !== null) {
      log(`server turned us to yaw ${o.ev.state!.yaw} (${Math.round((yaw * 180) / Math.PI)}°)`);
      cam.yaw = yaw; net.lastSentYaw = o.ev.state!.yaw! & 0xff;
    }
  }
}

// ---------------------------------------------------------------- position → server
function sendPosition(force = false) {
  if (!client || !net.feet || !net.inWorld) return;
  const now = performance.now();
  const moved = !net.lastSent || Math.hypot(net.feet[0] - net.lastSent[0], net.feet[1] - net.lastSent[1], net.feet[2] - net.lastSent[2]) > 1;
  if (!force && (!moved || now - net.lastSentAt < SEND_MS)) return;
  const yawByte = yawToByte(cam.yaw);
  client.view(selfMoveViewList(net.feet[0], net.feet[1], net.feet[2], yawByte));
  net.lastSentYaw = yawByte;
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
let againstJamb = false;
function stepFeet(to: V3, dt: number) {
  const r = nav.move(net.feet!, to, dt);
  net.feet = r.pos; net.navHit = r.hit; net.grounded = r.grounded;
  if (r.blocked) net.blockedMoves++;
  ensureNav(r.pos);
  return r;
}

/** Scripted walk: straight towards (x, z) at walking speed over the nav mesh, sending updates as the keyboard does. */
async function walkTo(x: number, z: number, speed = WALK, maxMs = Infinity) {
  if (!net.feet || !net.inWorld) throw new Error('not in world');
  cam.yaw = Math.atan2(x - net.feet[0], z - net.feet[2]);
  let last = performance.now(), stuck = 0;
  const until = last + maxMs; // a leg sliding along a wall never counts as stuck: callers that must go on cap it
  for (;;) {
    if (performance.now() > until) { log(`walk stopped after ${Math.round(maxMs / 1000)} s at ${fmt(net.feet!)}`); break; }
    await new Promise((r) => setTimeout(r, 25));
    const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    const f = net.feet!, d = Math.hypot(x - f[0], z - f[2]);
    if (d < 0.5) break;
    // Dead, the server puts back every position we send (hds ControlActions.CanMove): a walk would never arrive.
    if (gameHud?.state.self.isDead) { log(`walk stopped: we are dead at ${fmt(net.feet!)}`); break; }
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
  if (!client || !store || !gfx || !avatars || params.get('combat') === '0') return; // ?combat=0: without combat
  const w = wasm;
  try {
    combat = await mountCombat({
      client, store, scene: combatScene(), avatars, world, hud: gameHud, canvas, cssSize: () => cssSize, container: $('ui'), selfId: SELF_MARKER, input,
      selfPosition: () => net.feet, log, moveSelf: (p) => landSelf(p),
      onFight: (on) => {
        if (on) { thirdBeforeFight = thirdPerson; thirdPerson = true; }
        else if (thirdBeforeFight !== null) { thirdPerson = thirdBeforeFight; thirdBeforeFight = null; }
      },
    });
  } catch (e) { log(`combat unavailable: ${(e as Error).message}`); }
}

/**
 * A dive / running opener left us at `to` (src/combat/opener.ts): walk there over the nav mesh from where the server
 * has us (walls stop the dive), land on the floor, and report it as ordinary movement before the server re-sends our
 * pose (SneakOpenerRound: 0.7 s after the move).
 */
function landSelf(to: V3): V3 | null {
  if (!net.feet || !net.inWorld) return null;
  nav.current = null; nav.vy = 0;
  const from: V3 = [...net.feet];
  const n = Math.max(1, Math.ceil(Math.hypot(to[0] - from[0], to[2] - from[2]) / 40));
  for (let i = 1; i <= n; i++) stepFeet([from[0] + ((to[0] - from[0]) * i) / n, net.feet![1], from[2] + ((to[2] - from[2]) * i) / n], 0.02);
  const f = net.feet!;
  const hit = nav.locate(f[0], f[1], f[2]);
  if (hit) { net.feet = [f[0], hit.floorY + POSITION_ABOVE_FLOOR, f[2]]; net.navHit = hit; net.grounded = true; nav.vy = 0; }
  sendPosition(true);
  return [...net.feet!];
}

/** ?e2e=opener (src/combat/opener-e2e.ts): at-rest sneak openers on NPCs, no fight. */
function openers() {
  if (!combat || !gameHud || !client) throw new Error('not in world');
  return openerE2e({
    combat, world, watch, hud: gameHud, avatars: avatars!, nav, selfId: SELF_MARKER, feet: () => net.feet!, walkTo: (x, z) => walkTo(x, z), runTo: (x, z) => walkTo(x, z, RUN, 20000),
    face: (yaw) => { cam.yaw = yaw; sendPosition(true); }, chat: (t) => client!.chat(t), log,
    observerView: () => net.observerView, lastSentYaw: () => net.lastSentYaw, ownPositions: () => net.ownPositions, pose: drawnPose,
    only: params.get('openers') ?? undefined, serverLog,
  });
}

/** ?e2e=throws (src/combat/throws-e2e.ts): the at-rest special motions (PlayThrow) of 279, 280, 130 and 454. */
function throwsRun() {
  if (!combat || !gameHud || !client) throw new Error('not in world');
  return throwsE2e({
    combat, world, watch, hud: gameHud, client, selfId: SELF_MARKER, feet: () => net.feet!, walkTo: (x, z) => walkTo(x, z), runTo: (x, z) => walkTo(x, z, RUN, 20000),
    face: (yaw) => { cam.yaw = yaw; sendPosition(true); }, chat: (t) => client!.chat(t), log, observerView: () => net.observerView,
    only: params.get('throws') ?? undefined,
    home: [17320 - 300, 495, 2693], // beside the observer WebWatcher's seeded spot (proxy/DevServer.cs Seeds)
  });
}

/** The disposable server's log lines matching `q` (the proxy's dev-only /dev/debuglog). */
async function serverLog(q: string): Promise<string[]> {
  const r = await fetch(`${devBase()}/dev/debuglog?q=${encodeURIComponent(q)}&n=50`);
  return r.ok ? (await r.text()).split('\n').filter(Boolean) : [];
}

// ---------------------------------------------------------------- [s8social] economy and social (src/ui/s8social, docs/STAGE8-SOCIAL.md)
let social: SocialMount | undefined;
let parity: ParityMount | undefined; // [parity] docs/PARITY-GAPS.md
/** [parity] The Loading Area, or a hardline booth within 20 m: where the stock client lets mail carry items. */
function nearHardline() {
  const f = net.feet;
  return session.phase === 'loadingArea' || !!(f && objects?.usableNear(f[0], f[1] - POSITION_ABOVE_FLOOR, f[2], 2000, 600).some((u) => u.kind === 'booth'));
}
/** [parity] The arrival spot (a position) of this district's nearest hardline, as hardlineTrip stands there, for the e2e. */
async function nearestHardlineSpot(): Promise<[number, number, number] | null> {
  const f = net.feet, d = SN.districtOfMetr(net.metr ?? '');
  const h = f && d ? nearestHardline(await hardlinesOf(d.logical), f[0], f[2]) : null;
  return h ? [h.spot[0], h.spot[1], h.spot[2]] : null;
}
/** [parity] #26 /hardline: this district's named hardlines (the booths), for the Operator's nearest one. */
async function districtHardlines() {
  const d = SN.districtOfMetr(net.metr ?? '');
  if (!d) return [];
  const [list, names] = await Promise.all([hardlinesOf(d.logical), hardlineNames()]);
  return list.filter((h) => h.nameId && names.has(h.nameId)).map((h) => ({ name: names.get(h.nameId)!, pos: [h.pos[0], h.pos[1], h.pos[2]] as V3 }));
}
let socialHud: Hud | undefined;
/** [parity] #26 /face: turn toward a point (the yaw Follow steers by) and tell the server. */
function faceTo(p: readonly number[]) {
  const f = net.feet;
  if (!f || !net.inWorld || (p[0] === f[0] && p[2] === f[2])) return;
  cam.yaw = Math.atan2(p[0] - f[0], p[2] - f[2]);
  sendPosition(true);
}
function startSocial() {
  // The same character's social model carries on across world loads: it would replay the client's history, which keeps
  // only recent records (src/net/client.ts HISTORY_CAPS, docs/PERF.md frame round 25). A new HUD (select) starts afresh.
  const keep = social && socialHud === gameHud && client && gameHud ? social.model : undefined;
  social?.destroy(!!keep); social = undefined; socialHud = undefined;
  if (!client || !gameHud) return;
  socialHud = gameHud;
  social = mountSocial({
    model: keep,
    openMail: () => parity?.openMail(), // [parity]
    playerInfo: (c, a) => parity?.playerInfo(c, a), // [parity]
    support: (bug) => parity?.openSupport(bug), // [parity]
    hardline: () => { void parity?.nearestHardline(); }, // [parity] #26 /hardline
    // [parity] #26 /attack, /fire, /face, and the mission friends /targetenemy leaves out (src/ui/parity/combat-commands.ts)
    combatCommands: { engage: () => { combat?.act.engage(); }, fire: () => { combat?.act.fire(); }, face: faceTo, friendly: (v) => { const n = client ? missionsOf(client)?.npcs.get(v) : undefined; return !!n && !n.hostile; } },
    client, hud: gameHud, store, input, world, avatars: () => avatars, selfId: SELF_MARKER, position: () => net.feet,
    statics: () => objects?.statics ?? [], jackOut: () => { jackOut(); }, logout: () => { void logout(); }, log,
    screen: () => ({ viewProj: backend?.viewProj() ?? undefined, canvas }),
  });
  parity?.destroy(); parity = mountParity({ client, hud: gameHud, store, metr: () => net.metr, statics: () => objects?.statics ?? [], feet: () => net.feet, nearHardline, hardlines: districtHardlines, log }); // [parity]
}
const runSocialE2e = () => socialE2e({
  social: social!, hud: gameHud!, client: client!, watch, observerView: () => net.observerView, feet: () => net.feet!, walkTo: (x, z) => walkTo(x, z), log,
  props: () => (window as any).mxoPlay.props, snap: (n) => snap(n),
  peerUrl: `${location.pathname}?auto&char=WebScout&combat=0&proxy=${encodeURIComponent(proxyUrl())}`,
});

/** ?e2e=frontdoor (src/frontdoor/e2e.ts); `account` hears the new account's name and password (?e2e=firsthour). */
async function frontdoorRun(account?: (username: string, password: string) => void) {
  const { frontdoorE2e } = await import('./frontdoor/e2e');
  return frontdoorE2e({ mode, door, log, login, spawn: () => net.spawn, askSector, account,
    createCharacter: (c) => createCharacter(c),
    flyAfterToggle: () => { input.trigger('fly.toggle'); const f = fly; fly = false; return f; } });
}
/** ?e2e=firsthour (src/e2e/firsthour.ts): the page's own actions, as the other checks use them. */
function firstHourHooks(): import('./e2e/firsthour').FirstHourHooks {
  return {
    log, frontdoor: frontdoorRun, client: () => client, hud: () => gameHud, social: () => social, missions: () => missions,
    feet: () => net.feet, walkTo: (x, z) => walkTo(x, z), nav: () => nav, props: () => (window as any).mxoPlay.props,
    district: () => SN.districtOfMetr(net.metr ?? '')?.logical ?? null, travel: (to) => hardlineTrip(to),
    logout, login, enter: (charId, handle) => enterWorld(charId, handle), observer: () => client?.hello?.observer ?? null,
  };
}

/** What the checks in src/e2e/play/ read from this page (src/e2e/registry.ts); the same closures the inline dispatch used. */
function playHooks(): PlayHooks {
  return {
    runSocial: runSocialE2e,
    parity: () => ({ parity: () => parity, client: client!, feet: () => net.feet ?? null, district: () => SN.districtOfMetr(net.metr ?? '')?.logical ?? null, travel: (logical, hardline) => hardlineTrip({ logical, hardline }), nearHardline, nearestHardlineSpot, phase: () => session.phase, leaveLoadingArea: (to) => session.leaveLoadingArea(to), hardline: { ui: () => hardlineUi, useBooth: useNearestBooth, phase: () => session.phase, district: () => SN.districtOfMetr(net.metr ?? '')?.logical ?? null, feet: () => (net.feet ? [...net.feet] as V3 : null) }, teamFind: () => (social ? { team: social.team, teamFind: social.teamFind } : undefined), elevator: () => elevatorCheck({ viaWindow: true }) }),
    parityState: () => parity,
    skipTutorial: () => ({ missions: missionsOf(client!), parity: () => parity, phase: () => session.phase,
      district: () => (net.metr?.includes('tutorial') ? 0 : net.district),
      nudge: (d) => { if (!net.feet) return; net.feet = [net.feet[0] + d, net.feet[1], net.feet[2]]; nav.current = null; cam.yaw += 0.3; sendPosition(true); } }),
    social: () => social,
    client: () => client!,
    preview: { preview: () => (window as any).mxoPlay.preview?.info(), sample: (x, y) => (window as any).mxoPlay.preview?.samplePortrait(x, y) ?? Promise.resolve(null) },
    combatUi: () => combat?.ui,
    phase: () => session.phase,
    worldMenu: () => ({
      menu: worldMenu,
      canvas,
      feet: () => (net.feet ? [...net.feet] as V3 : null),
      moveTo: (pos) => {
        net.feet = [...pos];
        nav.current = null;
        nav.vy = 0;
        sendPosition(true);
        drawFrame(performance.now(), 0);
      },
      lookAt: (pos) => {
        if (!net.feet) return;
        const dx = pos[0] - net.feet[0], dz = pos[2] - net.feet[2];
        const dy = pos[1] - (net.feet[1] + EYE);
        const horiz = Math.hypot(dx, dz) || 1;
        cam.yaw = Math.atan2(dx, dz);
        cam.pitch = Math.max(-0.8, Math.min(0.8, Math.atan2(dy, horiz)));
        drawFrame(performance.now(), 0);
      },
      tick: (n = 2) => tick(n),
      withdraw: () => { combat?.act.withdraw(); },
    }),
  };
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
  // The server prints (int)floorY: 7199.996 here is its 7200 (the elevator's terrace floor), so compare within a unit.
  r.match = !!(r.server && r.client && r.server.region === NavWorld.serverRegion(ours!) && r.server.polygon === r.client.polygon &&
    Math.abs(r.server.floor - ours!.floorY) < 1 && Math.abs(r.feetAboveFloor! - POSITION_ABOVE_FLOOR) < 0.5);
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
    const packed = s.nav.packed;
    if (packed) {
      const { counts, polyStart, poly, edgeCounts, edgeStart, edgeF } = packed;
      for (let g = 0; g < counts.length; g++) {
        const base = polyStart[g], count = counts[g];
        for (let k = 0; k < count; k++) {
          const pi = base + k, o = pi * NAV_POLY_STRIDE;
          if (Math.min(poly[o + 6] - poly[o + 4], poly[o + 7] - poly[o + 5]) < 60) continue;
          const e0 = edgeStart[pi], ne = edgeCounts[pi];
          let sx = 0, sz = 0;
          for (let j = 0; j < ne; j++) { const ef = (e0 + j) * NAV_EDGE_F_STRIDE; sx += edgeF[ef + 2]; sz += edgeF[ef + 3]; }
          const lx = sx / ne, lz = sz / ne;
          const cx = lx + s.originX, cz = lz + s.originZ;
          if (Math.hypot(cx - f0[0], cz - f0[2]) > radius) continue;
          const a = poly[o], b = poly[o + 1], c = poly[o + 2], d = poly[o + 3];
          const floor = -(a * lx + c * lz + d) / b;
          // only points where this polygon is the one the server would pick at floor + 95
          const at = nav.locate(cx, floor + POSITION_ABOVE_FLOOR, cz);
          if (!at || at.sector !== s || at.region !== g || at.polygon !== k) continue;
          cands.push({ p: [cx, floor + POSITION_ABOVE_FLOOR, cz], floor, sloped: a !== 0 || c !== 0 });
        }
      }
      continue;
    }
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
    renderCpuMs: { mean: mean(cpu), p95: q(cpu, 0.95) }, gpuMs: backend?.lastGpuMs ?? null, avatars: avatars?.stats };
}

/**
 * E (the input agent's binding; action "use"): use the nearest door, hardline booth or elevator panel within 250.
 * Doors: the static interaction RPC, the server's door view drives it open. Booths: the booth menu (travel, jack out,
 * exit to the Loading Area, upload). Panels: 80 c8 <panel> 00 00, the server answers with the floor list (81 3f).
 */
function nearbyStatic(f: V3) {
  const options = objects?.usableNear(f[0], f[1] - POSITION_ABOVE_FLOOR, f[2], 250, 200);
  const first = options?.[0];
  if (first?.kind === 'door' && PASSABLE.has(objects?.doorState(first.o) ?? -1)) {
    const step = missions?.state.world?.guide?.();
    if (step) {
      // Walk through the open door. Do not prompt players to close it on themselves.
      return options?.find(u => u.kind === 'panel' && u.o.mxoId === step.panelId)
        ?? options?.find(u => u.kind !== 'door' || !PASSABLE.has(objects?.doorState(u.o) ?? -1));
    }
  }
  return first;
}
function nearbyAction(f: V3) {
  const world = missions?.state.world, step = world?.guide?.(), npc = step?.npc;
  if (npc?.hostile && !step?.via && npc.pos && world?.canReach?.(f, npc.pos) && gameHud && combat) {
    const entity = gameHud.state.entities.get(npc.view);
    if (entity && !entity.isDead && entity.health !== 0) {
      const selected = gameHud.state.target === npc.view;
      return { mission: null, label: (selected ? 'Engage ' : 'Target ') + npc.name, key: selected ? 'G' : 'Tab',
        combatAction: () => selected ? combat?.act.engage() : gameHud?.send.target(npc.view) };
    }
  }
  const mission = nearestUsable(f);
  const closest = nearbyStatic(f);
  const open = closest?.kind === 'door' && PASSABLE.has(objects?.doorState(closest.o) ?? -1);
  if (mission && (!closest || open || mission.d < closest.d || mission.priority)) {
    return { mission, label: (mission.verb ?? (mission.kind === 'mission-npc' ? 'Talk to' : 'Use')) + ' ' + (mission.label || 'object') };
  }
  const floor = closest?.o.mxoId === step?.panelId && step?.floor;
  return { mission: null, label: !closest ? '' : closest.kind === 'panel' ? (floor ? 'Choose floor ' + floor : 'Choose a floor') :
    closest.kind === 'booth' ? 'Use hardline' : open ? 'Close door' : 'Open door' };
}

function useNearby() {
  const action = net.inWorld && net.feet && nearbyAction(net.feet);
  if (action && action.combatAction) return;
  const u = action && action.mission;
  if (u) { log(`use ${u.kind} ${u.label ?? u.id}`); u.use(); }
  else useDoor();
}

const nearby = $('use-nearby');
nearby.onclick = () => {
  const action = net.feet && nearbyAction(net.feet);
  if (action?.combatAction) action.combatAction();
  else useNearby();
};
let nearbyAt = 0;
function updateNearby(now: number) {
  if (localPlay || now - nearbyAt < 180) return;
  nearbyAt = now;
  const f = net.feet;
  let label = '', key = 'E';
  if (net.inWorld && f && objects && !panel.showing && thirdBeforeFight === null) {
    const action = nearbyAction(f);
    label = action.label;
    key = action.key ?? 'E';
  }
  nearby.hidden = !label;
  const text = label && !touch?.visible ? key + ' · ' + label : label;
  if (nearby.textContent !== text) nearby.textContent = text;
}

function useDoor() {
  const f = net.feet;
  if (!client || !objects || !f || !net.inWorld) return null;
  const u = nearbyStatic(f);
  if (!u) { log('nothing to use within reach'); return null; }
  const d = u.o;
  if (u.kind === 'booth') { void openBooth(d); return d; }
  if (u.kind === 'panel') {
    elevatorAt = d;
    client.rpc(staticUseRecord(d.mxoId, SN.PANEL_USE));
    log(`use elevator panel 0x${d.mxoId.toString(16)} (sector ${d.sector})`);
    return d;
  }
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
async function prepareWalk(name: string, at: number[]) {
  if (!store || !gfx) throw new Error('open an install first');
  const metr = WORLDS[name] ?? name;
  net.sectors = await loadWorldIndex(store, metr);
  const spawn: V3 = at.length === 3 && at.every(Number.isFinite) ? [at[0], at[1], at[2]] : [17020, 495, 2693];
  streaming?.dispose();
  // the fixed-view shots (&shotview) follow the settings' draw distances, like play does; plain offline walks stay medium
  streaming = await openWorld(metr, { env: params.get('env') ?? '', quality: params.get('quality') ?? (params.has('shotview') ? worldQuality(gfx.settings.settings) : 'medium'), log });
  await streaming.ready(spawn);
  const here = sectorAt(spawn) ?? net.sectors[0];
  await loadNav(nearestSectors(net.sectors, here, 25));
  net.spawn = spawn; net.feet = [...spawn];
  return spawn;
}

// A private movement lesson in the install's training map. No world session or
// movement records until the player explicitly chooses to enter the city.
let trainingActive = false;
let trainingReady = false;
let trainingHasAvatar = false;
async function train(rsi: Uint8Array | null, mode: 'create' | 'practice' | 'enter') {
  const creating = mode === 'create';
  const overlay = $('training'), title = $('lesson-title'), lesson = $('lesson');
  const done = $<HTMLButtonElement>('finish-training');
  const previous = { screen: document.body.dataset.screen, thirdPerson, fly, yaw: cam.yaw, pitch: cam.pitch };
  trainingActive = true;
  fly = false;
  select?.hide();
  if (createPanel) createPanel.el.hidden = true;
  document.body.dataset.screen = 'training';
  overlay.hidden = false;
  canvas.style.visibility = 'hidden';
  title.textContent = 'Training construct';
  lesson.textContent = 'Loading the practice room…';
  done.hidden = true;
  try {
    const spawn = await prepareWalk('tutorial', [7600, 3995, -16150]);
    if (!nav.locate(...spawn)) throw new Error('training floor unavailable');
    if (rsi) avatars?.set(SELF_MARKER, { kind: 'self', rsi });
    trainingHasAvatar = !!rsi;
    thirdPerson = trainingHasAvatar && previous.thirdPerson;
    const startYaw = -0.74, startPitch = -0.16;
    cam.yaw = startYaw; cam.pitch = startPitch;
    placeCamera();
    drawFrame(performance.now(), 0);
    canvas.style.visibility = '';
    const startJumps = moves.controller.stats.jumps;
    trainingReady = true;
    done.hidden = false;
    done.textContent = creating ? 'Skip training & create' : mode === 'enter' ? 'Skip training' : 'Back to characters';
    await new Promise<void>((resolve) => {
      let timer = 0, moved = false, looked = false;
      const update = () => {
        const mobile = !!touch?.visible;
        moved ||= !!net.feet && dist(net.feet, spawn) >= 180;
        looked ||= Math.abs(cam.yaw - startYaw) > 0.2 || Math.abs(cam.pitch - startPitch) > 0.2;
        const jumped = moves.controller.stats.jumps > startJumps;
        const step = !moved ? 0 : !looked ? 1 : !jumped ? 2 : 3;
        const hints = [
          mobile ? 'Drag on the left to walk two meters.' : 'Walk two meters with W, A, S or D.',
          mobile ? 'Drag on the right to look around.' : 'Turn with ← or →, or click the room and move your mouse.',
          mobile ? 'Tap Jump to leave the ground.' : 'Press Space to jump.',
          mobile ? 'In the city, tap View to switch cameras or Hyper Jump to leap forward.' : 'In the city, press V to switch views, U for Status or Ctrl+Space for Hyper Jump.',
        ];
        const text = hints[step] + (document.pointerLockElement ? ' Press Esc to use the buttons.' : '');
        if (lesson.textContent !== text) {
          title.textContent = step === 3 ? 'Training complete' : `Training construct · ${step + 1} of 3`;
          lesson.textContent = text;
          if (step === 3 && mode !== 'practice') done.textContent = creating ? 'Create & enter Uriah' : 'Enter world';
        }
      };
      update();
      timer = window.setInterval(update, 150);
      done.onclick = () => { clearInterval(timer); resolve(); };
    });
  } catch (e) {
    log('Training: ' + (e as Error).message);
    lesson.textContent = 'The training room could not load. You can continue without it.';
    done.textContent = creating ? 'Create & enter world' : mode === 'enter' ? 'Enter world' : 'Back to characters';
    done.hidden = false;
    await new Promise<void>(resolve => { done.onclick = () => resolve(); });
  } finally {
    trainingReady = false;
    trainingHasAvatar = false;
    done.onclick = null;
    done.hidden = true;
    lesson.textContent = 'Leaving training…';
    document.exitPointerLock?.();
    await teardownWorld('training');
    trainingActive = false;
    canvas.style.visibility = '';
    if (!rsi) thirdPerson = previous.thirdPerson;
    fly = previous.fly;
    cam.yaw = previous.yaw; cam.pitch = previous.pitch;
    overlay.hidden = true;
    document.body.dataset.screen = previous.screen;
    if (createPanel) createPanel.el.hidden = false;
    if (creating && rsi) select?.show([{ charId: -1, handle: '', rsi, source: 'none' }]);
  }
}

async function walkOffline(name: string, at: number[]) {
  const spawn = await prepareWalk(name, at);
  net.inWorld = true;
  document.body.dataset.screen = 'game';
  cam.pos = [spawn[0], spawn[1] + EYE, spawn[2]];
  log(`offline walk in ${name} at ${fmt(spawn)}: ${objects?.stats.doors ?? 0} doors among ${objects?.stats.statics ?? 0} statics`);
  // [lod] &shotview=x,y,z,yaw,pitch: a fixed view for comparison screenshots without a server (tools/perf-run.mjs
  // --e2e none --shot); &clean=1 hides everything but the 3D view; finishes after &settle ms (default 30 s)
  const sv = (params.get('shotview') ?? '').split(',').map(Number);
  if (sv.length === 5 && sv.every(Number.isFinite)) {
    if (params.get('clean') === '1') for (const el of Array.from(document.body.children) as HTMLElement[]) if (el.id !== 'c') el.style.visibility = 'hidden';
    fly = true; cam.pos = [sv[0], sv[1], sv[2]]; cam.yaw = sv[3]; cam.pitch = sv[4];
    await new Promise((r) => setTimeout(r, Number(params.get('settle') ?? 30000)));
    const s = streaming?.stats();
    state.e2e = { finished: true, pass: true, shot: { view: sv, triangles: s?.triangles, drawCalls: s?.drawCalls, gpuMs: backend?.lastGpuMs ?? null, far: streaming?.far ? { ...streaming.far.stats, tiles: streaming.far.bakedTiles } : null, farOthers: streaming?.farOthers, landmarks: streaming ? { ...streaming.landmarks } : null } };
  }
}

// ---------------------------------------------------------------- session lifecycle (src/game/session.ts, docs/SESSION.md)
let select: SelectScreen | undefined;
/** The renderer's lighting before any sky changed it (restored when a world goes). */
let defaultLighting: Renderer['lighting'] | undefined;
const panel = new SessionPanel();
let panelRemove: (() => void) | null = null;
/** [parity] The booth menu, the hardline selection windows and the exit prompt in the stock layouts (the panel without them). */
let hardlineUi: HardlineWindows | undefined;
let elevatorUi: ElevatorWindow | undefined;
let worldMenu: WorldMenuController | undefined;
/** The booth used last (its hardline is the source of 81 8e) and the elevator panel used last. */
let boothAt: { logical: number; hardline: number; mxoId: number; name: string } | null = null;
let elevatorAt: StaticObject | null = null;
/** Elevator rides: the server's 81 3f region against ours, and the floor change applied on the ding. */
const elevatorLog: unknown[] = [];

const session = new GameSession({
  send: (b) => client?.rpc(b),
  log,
  unloadWorld: (why) => teardownWorld(why),
  loadWorld: (w) => loadInto(w),
  leaveWorld: (why) => leaveToSelect(why),
  exitPrompt: (p) => void exitPrompt(p),
  elevatorPanel: (p) => showFloors(p),
  elevatorDing: (d) => elevatorArrive(d),
  phaseChanged: (p) => {
    if (p === 'changing' || p === 'loading' || p === 'leaving' || p === 'jackingOut') hardlineUi?.closeAll(); // [parity] the session moved on
    if (p === 'jackingOut') panel.countdown(() => session.jackoutLeft());
    if (p === 'changing') panel.message('Hardline', 'Changing worlds…');
    if (p === 'world') panel.hide();
    $<HTMLButtonElement>('jackout').disabled = p !== 'world';
  },
});

function memNote(label: string) {
  const m = memorySnapshot(label);
  state.memory.push(m);
  if (state.memory.length > 200) state.memory.splice(0, 50);
  log(`memory ${label}: GPU ${m.gpu.totalMiB} MiB (${m.gpu.buffers} buffers ${m.gpu.bufferMiB} MiB, ${m.gpu.textures} textures ${m.gpu.textureMiB} MiB), JS heap ${m.jsHeapMiB ?? '?'} MiB`);
  return m;
}

/**
 * 81 07 (or leaving for character select): everything of the old world goes. The streaming world (GPU buffers,
 * workers, sky), nav and interiors, statics, doors, booths and elevators, the entity store and with it every avatar but
 * our own, combat, and the textures nothing references any more. The HUD stays (same connection).
 */
async function teardownWorld(why: string) {
  $('first-mission').hidden = true;
  setMenu(false);
  memNote(`before unload (${why})`);
  session.bumpGeneration(); // loads still running for this world drop their results
  net.inWorld = false;
  worldMenu?.close();
  moves.controller.abort(`world unload (${why})`);
  combat?.dispose(); combat = undefined;
  if (thirdBeforeFight !== null) { thirdPerson = thirdBeforeFight; thirdBeforeFight = null; }
  streaming?.dispose(); streaming = undefined;
  nav.clear(); inavCache.clear(); navCenter = undefined;
  cooked = null;
  objects?.reset();
  world.clear(); world.own = null; ownSeen = 0;
  // Our own avatar too: a death pose (or any one-shot clip) must not follow us into the next world.
  if (avatars) { avatars.remove(SELF_MARKER); avatars.set(SELF_MARKER, { kind: 'self' }); }
  // Release the 3D portrait/status preview's copy of the removed avatar now instead of waiting for its cadence timer.
  (window as any).mxoPlay?.preview?.release();
  const pruned = avatars?.prune();
  if (pruned) log(`unload: ${pruned.models} cached looks and ${pruned.textures} character textures released`);
  boothAt = null; elevatorAt = null; elevatorRide.cancel();
  net.feet = null; net.spawn = null; net.navHit = null; net.sectors = []; net.lastSent = null; net.lastSentYaw = null;
  framePlates = new Map();
  plates.layout(new Map(), new Float32Array(16), cam.pos, 1, 1);
  if (renderer) {
    renderer.textures.evict(0);
    // The sky set the clear colour, fog and sun for its world: back to the renderer's own (character select, LA).
    Object.assign(renderer.lighting, structuredClone(defaultLighting ?? renderer.lighting));
    await renderer.device.queue.onSubmittedWorkDone();
    await Promise.resolve(); // let retired PoseArena buffers queued on onSubmittedWorkDone() destroy before memNote
  } else if (backend) await backend.idle(); // the render worker released its world's textures and lighting itself
  memNote(`after unload (${why})`);
  if (params.has('trace')) { state.trace = leakTrace().slice(0, 12); state.traces.push({ why, phase: session.phase, sites: state.trace }); } // what the last unload left alive
}

/** The jack-out is over (80 fd, 80 fe 00): close the character's sessions and go back to character select. */
async function leaveToSelect(why: string) {
  await teardownWorld(why);
  avatars?.set(SELF_MARKER, { kind: 'self' });
  const t = performance.now();
  if (client?.open) await client.deselect().catch((e) => log('deselect: ' + (e as Error).message));
  log(`back at character select after ${why} (${Math.round(performance.now() - t)} ms)`);
  gameHud?.destroy(); gameHud = undefined; panelRemove = null; hardlineUi?.destroy(); hardlineUi = undefined; elevatorUi?.reset(); elevatorUi = undefined; worldMenu?.destroy(); worldMenu = undefined; // no HUD at character select
  if (dev) dev.ask.disabled = dev.save.disabled = true;
  $<HTMLButtonElement>('jackout').disabled = true;
  door.setInWorld(false);
  await showSelect();
  session.reset(); // idle once the select screen is up
}

/** Action "jackOut": the 30 s jack-out (80 fc 02), then back to character select. */
function jackOut() {
  if (!session.jackOut()) { log(`can't jack out now (${session.phase})`); return false; }
  log('jacking out: 30 s');
  return true;
}

/** Action "logout": jack out (if in a world), then close the connection: back to the login. */
async function logout() {
  if (trainingActive) return;
  if (session.phase === 'world') {
    jackOut();
    await client!.waitFor(() => (session.phase === 'idle' ? true : null), 'the jack-out', 60000);
  }
  select?.hide();
  if (net.inWorld || streaming) await teardownWorld('logout');
  client?.close();
  client = undefined;
  createPanel?.close();
  if (!localPlay) {
    $('panel').querySelector('h1')!.textContent = 'MxO playtest';
    $<HTMLInputElement>('pass').value = '';
  }
  $('chars').inert = false;
  $('character-status').textContent = '';
  document.body.dataset.screen = 'login';
  $('signup-status').textContent = '';
  gameHud?.destroy(); gameHud = undefined; panelRemove = null; hardlineUi?.destroy(); hardlineUi = undefined; elevatorUi?.reset(); elevatorUi = undefined;
  $('chars').innerHTML = '';
  $<HTMLButtonElement>('logout').disabled = true;
  door.setInWorld(false);
  door.status('Logged out.');
  log('logged out');
}

// ------------------------------------------------ hardlines: the client's .hdl networks and st_hardlinenames
let ltaHdl: Promise<Map<string, number>> | null = null;
let hlNames: Promise<Map<number, string>> | null = null;
const hdlCache = new Map<number, Promise<Hardline[]>>();
/** A district's hardlines (the .hdl next to its world; packed, found by path in rezmap.lta). */
function hardlinesOf(logical: number): Promise<Hardline[]> {
  let p = hdlCache.get(logical);
  if (!p) {
    p = (async () => {
      const d = SN.districtByLogical(logical);
      if (!d || !store) return [];
      ltaHdl ??= store.readPath('rezmap.lta').then((b) => {
        const m = new Map<string, number>();
        for (const x of new TextDecoder('latin1').decode(b).matchAll(/^([0-9A-Fa-f]{8}) [0-9A-Fa-f]{8} "([^"]+\.hdl)"/gm)) m.set(x[2].toLowerCase(), parseInt(x[1], 16) >>> 0);
        return m;
      });
      const rid = (await ltaHdl).get(d.hdl);
      return rid !== undefined && store.has(rid) ? parseHdl(await store.read(rid)).hardlines : [];
    })();
    hdlCache.set(logical, p);
  }
  return p;
}
function hardlineNames(): Promise<Map<number, string>> {
  hlNames ??= store ? loadSta(store, STA.hardlineNames).catch(() => new Map()) : Promise.resolve(new Map());
  return hlNames;
}
/** The picker's districts: the server's 6d list when it came, else the .hdl's named hardlines; names from the install. */
async function pickerDistricts(): Promise<PickerDistrict[]> {
  const names = await hardlineNames();
  const out: PickerDistrict[] = [];
  for (const d of SN.DISTRICTS.slice(0, 3)) {
    const all = await hardlinesOf(d.logical);
    const byId = new Map(all.map((h) => [h.id, h]));
    const ids = session.hardlines.get(d.logical) ?? all.filter((h) => h.nameId).map((h) => h.id);
    const entry = missions?.state.active?.briefings.at(-1)?.areaA;
    const near = entry && d.logical === (session.synced?.logical ?? 1)
      ? nearestHardline(all.filter(h => ids.includes(h.id)), entry[0], entry[2]) : undefined;
    const list = ids.map((id) => ({ id, name: names.get(byId.get(id)?.nameId ?? 0) ?? '', pos: byId.get(id)?.pos, mission: id === near?.id }))
      .sort((a, b) => Number(b.mission) - Number(a.mission) || a.name.localeCompare(b.name));
    out.push({ logical: d.logical, name: d.name, hardlines: list });
  }
  return out;
}
/** 6c for the three cities, then wait (briefly) for the 6d answers. */
async function askHardlines() {
  for (const d of SN.DISTRICTS.slice(0, 3)) session.requestHardlines(d.logical);
  const t = performance.now();
  while (performance.now() - t < 2000 && SN.DISTRICTS.slice(0, 3).some((d) => !session.hardlines.has(d.logical))) await new Promise((r) => setTimeout(r, 50));
}

/** A booth (E): which hardline it is (the nearest of the district's network, as the server picks it), and its menu. */
async function openBooth(o: StaticObject) {
  const d = SN.districtOfMetr(net.metr);
  if (!d) { log('no hardline network in this world'); return null; }
  const hl = nearestHardline(await hardlinesOf(d.logical), o.pos[0], o.pos[2]);
  if (!hl) { log('no hardline for this booth'); return null; }
  const name = (await hardlineNames()).get(hl.nameId) ?? `hardline ${hl.id}`;
  boothAt = { logical: d.logical, hardline: hl.id, mxoId: o.mxoId, name };
  log(`booth 0x${o.mxoId.toString(16)}: hardline ${hl.id} ${name}`);
  const acts = {
    travel: () => void openTravel(),
    jackOut: () => client?.rpc(staticUseRecord(o.mxoId, SN.BOOTH_USE.jackOut)),
    loadingArea: () => client?.rpc(staticUseRecord(o.mxoId, SN.BOOTH_USE.exitToLoadingArea)),
    upload: () => client?.rpc(staticUseRecord(o.mxoId, SN.BOOTH_USE.upload)),
    marketplace: () => parity?.openMarket(), // [parity]
  };
  // [parity] The stock PopupMenu.uia: Marketplace, Loading Area, Hardlines, Upload, Abilities, Exit (jack out here).
  const stock = await hardlineUi?.openBooth({ name, from: { logical: d.logical, hardline: hl.id }, act: (a) => {
    if (a === 'hardlines') acts.travel(); else if (a === 'exit') acts.jackOut(); else if (a === 'abilities') gameHud?.toggle('abilities', true); else acts[a]();
  } });
  if (!stock) panel.booth(name, acts);
  return boothAt;
}

/** Action "hardline.travel": the destination map of the nearest booth (within 400). */
async function travelFromNearestBooth() {
  const f = net.feet;
  if (!objects || !f || !net.inWorld) return;
  const b = objects.usableNear(f[0], f[1] - POSITION_ABOVE_FLOOR, f[2], 400, 300).find((u) => u.kind === 'booth');
  if (!b) { log('no hardline booth within reach'); return; }
  if (await openBooth(b.o)) await openTravel();
}

/** The hardline map from a booth: pick a destination, 81 8e from the booth's hardline. */
async function openTravel() {
  if (!boothAt) return;
  const from = boothAt;
  await askHardlines();
  const districts = await pickerDistricts();
  const travel = (logical: number, hardline: number) => session.travel({ logical: from.logical, hardline: from.hardline }, { logical, hardline });
  // [parity] InGame_HardlineSelection.uia: the tree, the district map, Teleport (81 8e) and Close.
  if (await hardlineUi?.openSelection({ districts, from: { logical: from.logical, hardline: from.hardline }, fromName: from.name, teleport: (to) => travel(to.logical, to.hardline) })) return;
  panel.picker(`Travel from ${from.name}`, districts, (logical, hardline) => { panel.hide(); travel(logical, hardline); }, { current: from.logical });
}

/** 80 fb: the server asks before jacking out or going to the Loading Area (the stock MessageBox, else the panel). */
async function exitPrompt(p: { hardline: number; toLoadingArea: boolean }) {
  if (await hardlineUi?.exitPrompt(p.toLoadingArea, () => session.confirmExit(), () => session.cancelExit())) return; // [parity]
  panel.prompt(p.toLoadingArea ? `Exit to the Loading Area from hardline ${p.hardline}?` : `Jack out at hardline ${p.hardline}?`,
    () => { panel.hide(); session.confirmExit(); }, () => session.cancelExit());
}

/**
 * The Loading Area (06 la.metr, after a respawn or "exit to the Loading Area"): no self spawn. Stream it, look at it
 * from the middle, ask for the hardline lists (6c) with the 05, and show the picker; 80 ff leaves.
 */
async function loadLoadingArea(w: LoadWorld) {
  if (!store || !gfx || !client) return;
  net.sectors = await loadWorldIndex(store, w.metr);
  const lo = [0, 1, 2].map((i) => Math.min(...net.sectors.map((s) => s.min[i])));
  const hi = [0, 1, 2].map((i) => Math.max(...net.sectors.map((s) => s.max[i])));
  const centre: V3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  streaming?.dispose();
  streaming = await openWorld(w.metr, { env: w.env, quality: params.get('quality') ?? worldQuality(gfx.settings.settings), log });
  await streaming.ready(centre);
  Object.assign(cam, { pos: [centre[0], centre[1] + 200, hi[2] + 600], yaw: Math.PI, pitch: -0.15 });
  for (const d of SN.DISTRICTS.slice(0, 3)) session.requestHardlines(d.logical);
  client.rpc(RPC.spawnReady);
  memNote('in the Loading Area');
  log(`Loading Area: ${net.sectors.length} sectors, ${streaming.stats().triangles.toLocaleString()} triangles; pick a hardline`);
  void (async () => {
    await askHardlines();
    if (session.phase !== 'loading' && session.phase !== 'loadingArea') return;
    const districts = await pickerDistricts();
    const leave = (logical: number, hardline: number) => session.leaveLoadingArea({ logical, hardline });
    // [parity] LoadingArea_HardlineSelection.uia with the Loading Area's tabs and "Jack into the Matrix" (80 ff). The
    // hardline the server last synchronized (80 fa) is selected: the one a respawn would return to.
    if (await hardlineUi?.openLoadingArea({ districts, current: session.synced, enter: (to) => leave(to.logical, to.hardline), marketplace: () => parity?.openMarket(), abilities: () => gameHud?.toggle('abilities', true) })) return;
    panel.picker('Loading Area: choose a hardline', districts, (logical, hardline) => {
      panel.hide();
      leave(logical, hardline);
    }, { closable: false, current: session.synced?.logical ?? 1, extra: [{ label: 'Marketplace', f: () => parity?.openMarket() }] }); // [parity] marketplace
  })();
}

/** 81 3f: the floors of the shaft of the panel we used (the cooked_cod's TransportSpaces). */
function showFloors(p: { sector: number; region: number }) {
  const at = elevatorAt;
  if (!at || !objects) return;
  const shaft = objects.elevatorShaft(at);
  const here = shaft.find((f) => f.panel.mxoId === at.mxoId);
  elevatorLog.push({ at: performance.now(), panel: '0x' + at.mxoId.toString(16), serverRegion: p.region, ourRegion: here?.region ?? null, floors: shaft.length, match: here?.region === p.region });
  log(`elevator: ${shaft.length} floors; the server's region ${p.region}, ours ${here?.region ?? '?'}`);
  const cancel = () => { elevatorRide.cancel(); session.closePanel(); };
  // [parity] PARITY-GAPS #15: the stock ElevatorPanel.uia; the HTML floor list without it
  const waypoints = [...missions?.state.active?.waypoints.values() ?? []];
  const guide = missions?.state.world?.guide?.();
  const requested = guide?.panelId === at.mxoId ? guide.floor : undefined;
  const list = () => panel.floors(shaft.map((f) => ({ button: f.button, label: `Floor ${f.button}`,
    mission: requested != null ? f.button === requested : waypoints.some(w => missionFloor(f.panel, w)), here: f.panel.mxoId === at.mxoId })),
    (b) => pickFloor(b), cancel);
  if (!elevatorUi || requested != null || waypoints.some(w => shaft.some(f => missionFloor(f.panel, w)))) { list(); return; }
  void elevatorUi.open({ last: Math.max(...shaft.map((f) => f.button)), here: here?.button ?? 1, pick: (b) => pickFloor(b), cancel }).then((ok) => { if (!ok) list(); });
}
let pendingFloor: number | null = null;
/** The ride under way (81 40 sent): the ding and the server's own-view teleport may come in either order. */
const elevatorRide = new ElevatorRide();
function pickFloor(b: number) {
  pendingFloor = b;
  if (net.feet) elevatorRide.begin(net.feet[1]);
  session.pickFloor(b);
}

/**
 * 81 42: the server moved us to the floor picked. The car stays where it is in x and z; y is the ride's start height
 * plus the floors' gap, or the server's own-view position when that already came (src/game/elevator-ride.ts).
 */
function elevatorArrive(d: { region: number; sector: number }) {
  const at = elevatorAt;
  panel.hide(); elevatorUi?.close();
  if (!at || !objects || !net.feet) { elevatorRide.cancel(); return; }
  const shaft = objects.elevatorShaft(at);
  const to = shaft.find((f) => f.region === d.region) ?? shaft.find((f) => f.button === pendingFloor);
  if (!to) { elevatorRide.cancel(); log(`elevator: no floor with region ${d.region}`); return; }
  const dy = to.panel.pos[1] - at.pos[1];
  const f = net.feet;
  const y = elevatorRide.arrive(f[1], dy);
  net.feet = [f[0], y.y, f[2]];
  nav.current = null; nav.vy = 0;
  elevatorAt = to.panel;
  pendingFloor = null;
  elevatorLog.push({ at: performance.now(), arrived: d.region, button: to.button, dy, by: y.source, feet: net.feet.map((v) => +v.toFixed(1)) });
  log(`elevator: floor ${to.button} (region ${d.region}), ${dy > 0 ? 'up' : 'down'} ${Math.abs(dy).toFixed(0)}${y.source === 'server' ? " (the server's position came first)" : ''}`);
  sendPosition(true);
}

// ------------------------------------------------ checks for the e2e
/** Character select: every character shown, as an avatar where its look is known. */
async function selectCheck() {
  if (!select || !avatars) return { pass: false, error: 'no select screen' };
  await Promise.race([avatars.settled(), new Promise((r) => setTimeout(r, 15000))]);
  const rows = select.info();
  if (params.has('snap')) { Object.assign(cam, select.camera()); await snap('01-character-select'); }
  return { rows: rows.map((r: any) => ({ handle: r.handle, source: r.source, avatar: r.avatar, model: r.model, failed: r.failed })),
    pass: rows.length > 0 && rows.every((r: any) => r.source === 'none' || r.avatar) };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const snapped = new Set<string>();
async function waitPhase(want: string[], ms: number) {
  const t = performance.now();
  while (!want.includes(session.phase) || (session.phase === 'world' && !net.inWorld)) {
    if (performance.now() - t > ms) throw new Error(`timed out waiting for ${want.join('/')} (phase ${session.phase})`);
    await sleep(100);
  }
  return Math.round(performance.now() - t);
}

/**
 * The base e2e's start (src/game/e2e-home.ts): WebRunner's seeded spot beside the dev observer, by a hardline trip from
 * another city and a move within Richland, so a database used before doesn't start the walk out of the observer's view.
 */
async function goHome() {
  const from = net.feet ? net.feet.map((v) => +v.toFixed(1)) : null;
  const plan = homePlan(SN.districtOfMetr(net.metr ?? '')?.logical, net.feet);
  if (plan.go === 'none' || plan.go === 'stay') return { from, plan: plan.go };
  if (plan.go === 'trip') await hardlineTrip({ logical: plan.logical, hardline: plan.hardline });
  // Right after entering the world the missions' teleport follow (src/game/mission-mount.ts, 150 ms after the spawn's
  // own view) can still put us back on the spawn: move, wait for the nav at home (it loads after the move, ensureNav;
  // the nav checks need it, src/game/e2e-home.ts), and move again if we are not there.
  let navMs: number | null = null, tries = 0;
  const atHome = () => !!net.feet && Math.hypot(net.feet[0] - E2E_HOME[0], net.feet[2] - E2E_HOME[2]) < 1;
  for (; tries < 3 && (tries === 0 || !atHome()); tries++) {
    net.feet = [...E2E_HOME]; nav.current = null; nav.vy = 0;
    sendPosition(true);
    navMs = await untilNavAt(() => !!nav.locate(E2E_HOME[0], E2E_HOME[1], E2E_HOME[2]), () => ensureNav(E2E_HOME));
    await sleep(400);
  }
  log(`e2e: home at ${fmt(net.feet as V3)} (from ${from ? fmt(from as V3) : '?'}, ${plan.go}; ${tries} move(s); nav there ${navMs === null ? 'not loaded' : `after ${navMs} ms`})`);
  return { from, plan: plan.go, at: net.feet!.map((v) => +v.toFixed(1)), navMs, moves: tries };
}

/** [parity] The hardline e2e: stand at this district's nearest hardline's spot and use its booth (E): its menu opens. */
async function useNearestBooth() {
  const d = SN.districtOfMetr(net.metr ?? ''), f = net.feet;
  const src = d && f ? nearestHardline(await hardlinesOf(d.logical), f[0], f[2]) : undefined;
  if (!src) return null;
  net.feet = [src.spot[0], src.spot[1], src.spot[2]]; nav.current = null;
  sendPosition(true);
  await sleep(400);
  const booth = objects?.usableNear(src.spot[0], src.spot[1] - POSITION_ABOVE_FLOOR, src.spot[2], 400, 300).find((u) => u.kind === 'booth');
  const b = booth ? await openBooth(booth.o) : null;
  return b ? { logical: b.logical, hardline: b.hardline, name: b.name } : null;
}

/** One hardline trip: to the booth of the nearest hardline, its menu, travel to `to`; then where the server put us. */
async function hardlineTrip(to: { logical: number; hardline: number }) {
  const d = SN.districtOfMetr(net.metr)!;
  const list = await hardlinesOf(d.logical);
  const f = net.feet!;
  const src = nearestHardline(list, f[0], f[2])!;
  // Stand at the booth's arrival spot (the server takes any position: STAGE2.md) and use the booth (E).
  net.feet = [src.spot[0], src.spot[1], src.spot[2]]; nav.current = null;
  sendPosition(true);
  await sleep(400);
  const booth = objects?.usableNear(src.spot[0], src.spot[1] - POSITION_ABOVE_FLOOR, src.spot[2], 400, 300).find((u) => u.kind === 'booth');
  const used = booth ? await openBooth(booth.o) : null;
  // The drawn booth (rAF may be throttled in a hidden tab: update the objects layer directly while its model loads).
  const boothDrawn = () => !!booth && (objects!.byId.get(booth.o.mxoId) ?? []).some((x) => objects!.info(x).drawn);
  for (let i = 0; i < 30 && booth && !boothDrawn(); i++) { objects!.update(0.1, net.feet); await sleep(100); }
  const boothSeen = { drawn: boothDrawn(), view: booth ? objects!.viewOf(booth.o)?.entity.view ?? null : null, model: booth ? (objects!.byId.get(booth.o.mxoId) ?? []).map((x) => objects!.info(x).model).find(Boolean) ?? null : null };
  if (booth && params.has('snap') && !snapped.has('booth')) {
    snapped.add('booth');
    const f1 = net.feet!;
    Object.assign(cam, { pos: [f1[0] + 150, f1[1] + 60, f1[2] + 150], yaw: Math.atan2(booth.o.pos[0] - f1[0] - 150, booth.o.pos[2] - f1[2] - 150), pitch: -0.15 });
    await snap(`02-booth-0x${booth.o.mxoId.toString(16)}-hardline-${src.id}`);
  }
  const dest = (await hardlinesOf(to.logical)).find((h) => h.id === to.hardline)!;
  const t0 = performance.now();
  const before = memNote(`before travel to ${to.logical}/${to.hardline}`);
  if (used) { await openTravel(); panel.hide(); hardlineUi?.closeAll(); }
  else boothAt = { logical: d.logical, hardline: src.id, mxoId: 0, name: '' };
  const loads0 = session.loads.length;
  if (!session.travel({ logical: d.logical, hardline: used?.hardline ?? src.id }, to)) throw new Error(`travel refused in phase ${session.phase}`);
  await client!.waitFor(() => (session.loads.length > loads0 ? true : null), 'the new world (06)', 15000);
  await waitPhase(['world'], 90000);
  const ms = Math.round(performance.now() - t0);
  await sleep(1500);
  const text = await askSector();
  const m = text && /^Sector (\d+)\/(\d+)/.exec(text);
  const hlm = text && /Hardline (\d+)/.exec(text);
  const nc = await navCheck();
  const after = memNote(`after travel to ${to.logical}/${to.hardline}`);
  if (params.has('snap') && !snapped.has('arrive' + to.logical)) { snapped.add('arrive' + to.logical); placeCamera(); await snap(`03-arrived-district-${to.logical}-hardline-${to.hardline}`); }
  const r = {
    from: { logical: d.logical, hardline: src.id, booth: booth ? '0x' + booth.o.mxoId.toString(16) : null, seen: boothSeen },
    to, ms, metr: net.metr, spawn: net.spawn?.map((v) => +v.toFixed(1)), spotDelta: +dist(net.spawn!, dest.spot).toFixed(2),
    sector: text, serverDistrict: m ? +m[1] : null, serverHardline: hlm ? +hlm[1] : null, nav: nc.match,
    entities: world.entities.size, avatars: avatars?.stats.avatars ?? 0, memory: { before, after },
    pass: false,
  };
  r.pass = !!m && +m[1] === SN.districtByLogical(to.logical)!.map && r.spotDelta < 2 && nc.match;
  log(`trip to ${to.logical}/${to.hardline}: ${r.pass ? 'pass' : 'FAIL'} in ${ms} ms, ?sector: ${text?.slice(0, 80)}`);
  return r;
}

/**
 * ?e2e=travel: hardline trips Slums -> Downtown -> Slums (twice: memory must come back to the same level), then a
 * respawn through the Loading Area (?die, 81 4c, the picker, 80 ff) and an elevator ride (?elevator=0 skips it).
 */
async function travelE2e() {
  const out: Record<string, any> = {};
  const trips: any[] = [];
  // Start in the Slums (a run cut short may have left the character in Downtown): travel home first.
  const home = SN.districtOfMetr(net.metr);
  if (!home) return { pass: false, error: `no hardline network in ${net.metr}` };
  if (home.logical !== 1) out.home = await hardlineTrip({ logical: 1, hardline: 152 });
  const rounds = Number(params.get('trips') ?? 2);
  if (params.has('trace')) startLeakTrace();
  for (let i = 0; i < rounds; i++) {
    trips.push(await hardlineTrip({ logical: 2, hardline: 7 }));   // Downtown.South Vauxton (Central)
    if (i === 0 && params.get('intl') !== '0') trips.push(await hardlineTrip({ logical: 3, hardline: 2 })); // International.Murasaki (Central)
    trips.push(await hardlineTrip({ logical: 1, hardline: 152 })); // Richland.Mara (Central)
  }
  out.trips = trips.map((t) => ({ ...t, memory: undefined }));
  const slums = trips.filter((t) => t.to.logical === 1).map((t) => t.memory.after);
  const dt = trips.filter((t) => t.to.logical === 2).map((t) => t.memory.after);
  out.memory = { slums, downtown: dt };
  // Leak check: with the old world unloaded, what is left (post-chain targets, avatar and object model caches) must not
  // grow from one world change to the next. In-world totals vary with how far streaming got when measured.
  // The first change fills the model caches (the second district's NPC and object looks): compare from the second on.
  const unloaded = state.memory.filter((m) => m.label.startsWith('after unload'));
  const steady = unloaded.slice(1);
  // Asset memory only: render targets resize with dynamic resolution and window size (counts below stay strict).
  const growth = steady.length > 1 ? +(steady.at(-1)!.gpu.assetMiB - steady[0].gpu.assetMiB).toFixed(2) : 0;
  out.leak = {
    gpuSlums: slums.map((m: MemorySnapshot) => m.gpu.totalMiB), gpuDowntown: dt.map((m: MemorySnapshot) => m.gpu.totalMiB),
    afterUnload: unloaded.map((m) => ({ gpuMiB: m.gpu.totalMiB, assetMiB: m.gpu.assetMiB, targetMiB: m.gpu.targetMiB, buffers: m.gpu.buffers, textures: m.gpu.textures, jsMiB: m.jsHeapMiB })),
    growthMiB: growth, pass: growth < 1 && steady.every((m) => m.gpu.textures === steady[0].gpu.textures && m.gpu.buffers === steady[0].gpu.buffers),
    // Self view lists the server sent between an 81 07 and its 06, dropped (src/game/session.ts acceptsViews).
    droppedViews: session.droppedViews,
  };
  if (params.get('respawn') !== '0') out.respawn = await respawnCheck();
  if (params.get('elevator') !== '0') out.elevator = await elevatorCheck();
  out.pass = trips.every((t) => t.pass) && out.leak.pass && (!out.respawn || out.respawn.pass) && (!out.elevator || out.elevator.pass);
  return out;
}

/** Die (?die), respawn (81 4c through the HUD's send), the Loading Area, then a hardline from its picker. */
async function respawnCheck() {
  const t0 = performance.now();
  client!.chat('?die');
  await sleep(1500);
  gameHud?.send.respawn();
  await waitPhase(['loadingArea'], 30000);
  const laMs = Math.round(performance.now() - t0);
  await sleep(1500);
  if (params.has('snap')) await snap('04-loading-area-picker');
  const la = { metr: net.metr, district: net.district, picker: hardlineUi?.showing.loadingArea ? 'picker' : panel.showing, hardlines: [...session.hardlines].map(([k, v]) => [k, v.length]), triangles: streaming?.stats().triangles ?? 0 };
  // Richland.Mara (Central), next to the dev observer, so the next run starts where it can see us.
  const back = { logical: 1, hardline: 152 };
  const t1 = performance.now();
  if (!session.leaveLoadingArea(back)) return { pass: false, error: 'leaving the Loading Area refused', la };
  await waitPhase(['world'], 60000);
  const outMs = Math.round(performance.now() - t1);
  await sleep(1500);
  const text = await askSector();
  const dest = (await hardlinesOf(1)).find((h) => h.id === back.hardline)!;
  const r = { laMs, la, outMs, spawn: net.spawn, spotDelta: +dist(net.spawn!, dest.spot).toFixed(2), sector: text, pass: false };
  r.pass = la.district === SN.LOADING_AREA && la.picker === 'picker' && /^Sector 1\//.test(text ?? '') && r.spotDelta < 2;
  return r;
}

/** An elevator ride: the nearest panel with more than one floor, up one floor (or down), against ?sector. */
/**
 * ?e2e=travel's elevator step; with `viaWindow` ([parity] ?e2e=parity&steps=elevator) the stock ElevatorPanel.uia is
 * used as a player would: Cancel first (81 41), then the panel again and the next floor's button (81 40).
 */
async function elevatorCheck(opts: { viaWindow?: boolean } = {}) {
  if (!objects || !net.feet) return { pass: false, error: 'not in world' };
  const f0: V3 = [...net.feet];
  const seen = new Set<number>();
  let best: { o: StaticObject; d: number; floors: number; stand: V3 } | null = null;
  for (const o of objects.statics) {
    if (o.goid !== SN.PANEL_GOID || seen.has(o.mxoId)) continue;
    seen.add(o.mxoId);
    const d = Math.hypot(o.pos[0] - f0[0], o.pos[2] - f0[2]);
    if (best && d >= best.d) continue;
    const sh = objects.elevatorShaft(o);
    if (sh.length < 2 || sh[0].region === null) continue;
    const stand = standNear(o);
    if (stand) best = { o, d, floors: sh.length, stand };
  }
  if (!best) return { pass: false, error: 'no elevator panel with floors near' };
  const p = best.o;
  // Stand by the panel (panels sit in the car's wall: the nearest floor within 120 units) and use it.
  net.feet = best.stand; nav.current = null;
  sendPosition(true);
  await sleep(400);
  const start = await navCheck();
  elevatorAt = p;
  const t0 = performance.now();
  client!.rpc(staticUseRecord(p.mxoId, SN.PANEL_USE));
  await client!.waitFor(() => (session.panel ? true : null), 'the elevator panel (81 3f)', 8000);
  const panelMs = Math.round(performance.now() - t0);
  const shaft = objects.elevatorShaft(p);
  const here = shaft.find((s) => s.panel.mxoId === p.mxoId)!;
  const target = shaft.find((s) => s.button === here.button + 1) ?? shaft.find((s) => s.button === here.button - 1)!;
  let window: Record<string, unknown> | null = null;
  if (opts.viaWindow) {
    // [parity] the stock panel: Cancel (81 41, the server's panel closed), then use it again.
    const ui = await client!.waitFor(() => (elevatorUi?.isOpen ? elevatorUi : null), 'ElevatorPanel.uia', 5000);
    const pg = ui.page!;
    const cell = (n: number) => ui.win!.view.el.querySelector<HTMLElement>(`[data-floor="${n}"]`);
    window = { cols: pg.cols, start: pg.start, cells: pg.cells.length, live: pg.cells.filter((c) => c.live).map((c) => c.floor), prev: pg.prev, next: pg.next, here: here.button,
      display: (ui.win!.view.node('Elevator_Floor_Ones')?.el.style.backgroundPosition ?? ''), targetCell: !!cell(target.button), noPanel: panel.showing };
    ui.win!.view.node('Elevator_Button_Cancel')!.el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    window.cancelled = !ui.isOpen && !session.panel;
    await sleep(300);
    client!.rpc(staticUseRecord(p.mxoId, SN.PANEL_USE));
    await client!.waitFor(() => (session.panel && elevatorUi?.isOpen ? true : null), 'the elevator panel again', 8000);
  }
  const t1 = performance.now();
  const before = net.feet![1];
  const log0 = elevatorLog.length;
  if (opts.viaWindow && target.button > 1) {
    const b = elevatorUi!.button(target.button);
    if (!b) return { pass: false, error: `no button for floor ${target.button} on the page`, window };
    b.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  } else if (opts.viaWindow) {
    elevatorUi!.win!.view.node('Elevator_Button_Lobby')!.el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  } else pickFloor(target.button);
  // The ding's entry (not just a height change: the server's own-view teleport can come first and move us already).
  await client!.waitFor(() => (elevatorLog.slice(log0).some((e) => (e as { arrived?: number }).arrived !== undefined) ? true : null), 'the elevator ding (81 42)', 8000);
  const rideMs = Math.round(performance.now() - t1);
  await sleep(500);
  const end = await navCheck();
  if (params.has('snap')) { placeCamera(); await snap(`05-elevator-floor-${target.button}-of-${shaft.length}`); }
  const r = { panel: '0x' + p.mxoId.toString(16), sector: p.sector, floors: shaft.length, from: here.button, to: target.button, panelMs, rideMs,
    serverRegion: (elevatorLog.at(-2) as any)?.serverRegion ?? null, ourRegion: here.region, dy: +(net.feet![1] - before).toFixed(1),
    floorStep: +(target.panel.pos[1] - here.panel.pos[1]).toFixed(1), serverFirst: (elevatorLog.at(-1) as any)?.by === 'server',
    startCheck: start.match, endCheck: end, log: elevatorLog.slice(-2), window, windowClosed: opts.viaWindow ? !elevatorUi?.isOpen : undefined, pass: false };
  // One floor's step, never two: the ding and the own-view teleport can come in either order (src/game/elevator-ride.ts).
  r.pass = (elevatorLog.at(-2) as any)?.match === true && end.match && Math.abs(r.dy - r.floorStep) < 2 && (!opts.viaWindow || (!!window?.cancelled && !!window?.targetCell && r.windowClosed === true));
  net.feet = f0; nav.current = null; sendPosition(true);
  return r;
}

/** A walkable spot next to a static on its own storey (within 120 units in x / z, floor within 200 of it). */
function standNear(o: StaticObject): V3 | null {
  for (const r of [0, 40, 80, 120]) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]]) {
    const x = o.pos[0] + dx * r, z = o.pos[2] + dz * r;
    const h = nav.locateFeet(x, o.pos[1] + 100, z, 200);
    if (h && NavWorld.indoors(h)) return [x, h.floorY + POSITION_ABOVE_FLOOR, z];
    if (r === 0) break;
  }
  return null;
}

/**
 * ?e2e=create: margin character creation in the throwaway DB (0a reserve, 0c create with a trait), straight into the
 * world on the same margin; then the server's view of the new character: ?sector, its RSI from the self-view creation
 * against the rsivalues row the creation wrote (packed as the server packs it), and the avatar drawn.
 */
async function createE2e() {
  const handle = 'Web' + Math.floor(Math.random() * 1e6).toString().padStart(6, '0');
  const t0 = performance.now();
  const created = await createCharacter({ handle, first: 'Browser', last: 'Made', background: 'Created by the mxo-web e2e', trait: 304 });
  const ms = Math.round(performance.now() - t0);
  const text = await askSector();
  const self = client!.creations.filter((c) => c.src === 'self' && c.view === 2).at(-1);
  const rsi = self?.attrs.RSIDescription ?? null;
  const rows = await selectEntries([{ charId: created.charId, handle }], { proxy: proxyUrl(), devBase: devBase(), user: net.user });
  const packed = rows[0].rsi ? Array.from(rows[0].rsi, (b) => b.toString(16).padStart(2, '0')).join('') : null;
  await sleep(1500);
  const av = (await avatarCheck()) as { self?: { ok: boolean } };
  const r = { handle, charId: created.charId, ms, spawn: net.spawn, sector: text, rsi, packedFromDb: packed, rsiMatches: !!rsi && rsi === packed, selfAvatar: av.self ?? null, pass: false };
  r.pass = !!net.spawn && /^Sector \d+\//.test(text ?? '') && r.rsiMatches && !!av.self?.ok;
  return r;
}

/** ?e2e=jackout: jack out (80 fc 02, 30 s), back to character select, enter again; times the server's release. */
async function jackoutE2e(ch: { charId: number; handle: string }) {
  const before: V3 = [...net.feet!];
  const t0 = performance.now();
  memNote('before jack-out');
  if (!jackOut()) return { pass: false, error: `jack-out refused (${session.phase})` };
  await sleep(1000);
  const counting = panel.showing;
  await waitPhase(['idle'], 50000);
  const jo = session.lastJackout;
  const selectAt = performance.now();
  const r: Record<string, any> = {
    countdownShown: counting === 'jackout', serverFinishMs: jo?.finishedAt ? Math.round(jo.finishedAt - jo.startedAt) : null,
    backAtSelectMs: Math.round(selectAt - t0), selectShown: !!select?.shown, select: await selectCheck(), memoryAtSelect: memNote('at character select'),
  };
  await enterWorld(ch.charId, ch.handle);
  r.release = { ...net.release, afterJackoutMs: Math.round(performance.now() - selectAt) };
  r.reenterSpawn = net.spawn;
  r.reenterDistance = +dist(net.spawn!, before).toFixed(3);
  await sleep(3000);
  r.avatars = await avatarCheck();
  r.memoryAfter = memNote('after re-entering');
  r.pass = r.countdownShown && r.serverFinishMs >= 29000 && r.selectShown && r.select.pass && r.reenterDistance < 1 && r.avatars.pass;
  return r;
}

/**
 * Evidence: draws a frame and posts the canvas as a JPEG to the dev server's /__evidence/ (vite.config.ts, MXO_EVIDENCE_DIR,
 * a notes folder outside the repo: screenshots show game textures). Without it the post fails and nothing is kept.
 */
async function snap(name: string): Promise<boolean | string> {
  try {
    await tick(12); // a few frames first: TAA history and streaming uploads settle
    drawFrame(performance.now(), 0);
    const b = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, 'image/jpeg', 0.88));
    if (!b) return 'no blob';
    const r = await fetch(`/__evidence/${encodeURIComponent(name.replace(/[^\w.-]/g, '_'))}.jpg`, { method: 'POST', body: b });
    return r.ok;
  } catch (e) { return (e as Error).message; }
}

/** ?e2e=perf (src/perf/perf-e2e.ts): load, standing and the fixed run, measured. */
function perfHost(ch: { charId: number; handle: string }): import('./perf/perf-e2e').PerfHost {
  return {
    params, log, runSpeed: RUN,
    enter: () => enterWorld(ch.charId, ch.handle),
    setWindow: (w) => { perfWindow = w; },
    worldStats: () => (streaming ? ({ ...streaming.stats(), readyTrace: streaming.readyTrace, shadowLayers: renderer?.host ? { ...renderer.host.features.shadows.stats } : null } as unknown as Record<string, any>) : null),
    memory: (label) => memNote(label),
    feet: () => net.feet,
    walkTo: (x, z, speed, maxMs) => walkTo(x, z, speed, maxMs),
    probe: (dx, dz, reach) => moves.probe(dx, dz, reach),
    chat: (t) => client!.chat(t),
    save: () => saveAndCheck(),
    cullCount: async () => (streaming?.culler ? streaming.culler.visibleCount() : null),
    // [lod] a raised view for horizon screenshots (fly mode: nothing is sent to the server)
    overlook: (yaw, pitch, up) => { fly = true; cam.yaw = yaw; cam.pitch = pitch; cam.pos = [cam.pos[0], cam.pos[1] + up, cam.pos[2]]; },
    scene: () => {
      const ents = [...world.entities.values()];
      const s = streaming?.stats();
      return { players: ents.filter((e) => e.kind === 'player').length, npcs: ents.filter((e) => e.kind === 'npc').length, objects: ents.filter((e) => e.kind === 'object').length,
        avatars: avatars ? { ...avatars.stats } : null, triangles: s?.triangles, drawCalls: s?.drawCalls, resident: s?.resident, canvas: [canvas.width, canvas.height], gpuMs: backend?.lastGpuMs ?? null,
        render: chainStats() ? { ...chainStats()!, passes: undefined, dpr: devicePixelRatio, preset: gfx!.settings.preset, backend: backend?.kind, pace: backend instanceof WorkerBackend ? backend.pace : undefined,
          latch: backend instanceof WorkerBackend ? { ms: backend.latch, ...backend.latchStats } : undefined } : null,
        gpuCull: streaming?.culler ? { ...streaming.culler.stats } : null, far: streaming?.far ? { ...streaming.far.stats, tiles: streaming.far.bakedTiles } : null };
    },
  };
}

// ---------------------------------------------------------------- end-to-end check (?e2e)
async function e2e() {
  const out: Record<string, unknown> = { started: new Date().toISOString() };
  state.e2e = out;
  try {
    if (params.get('e2e') === 'frontdoor') {
      // docs/HOSTING.md "Front door": sign up, change the password, log in through the card, create, reach the world
      out.frontdoor = await frontdoorRun();
      out.pass = (out.frontdoor as any).pass;
      throw Object.assign(new Error('done'), { done: true });
    }
    if (params.get('e2e') === 'firsthour') {
      // a new player's first hour from the front door, the existing checks chained (src/e2e/firsthour.ts)
      const { firstHourE2e } = await import('./e2e/firsthour');
      out.firsthour = await firstHourE2e(firstHourHooks());
      out.pass = (out.firsthour as any).pass;
      throw Object.assign(new Error('done'), { done: true });
    }
    const auth = await login();
    const ch = auth.characters.find((c) => c.handle === (params.get('char') ?? 'WebRunner')) ?? auth.characters[0];
    out.characters = auth.characters.map((c) => c.handle);
    out.select = await selectCheck();
    if (params.get('e2e') === 'create') {
      out.create = await createE2e();
      out.pass = (out.create as any).pass;
      throw Object.assign(new Error('done'), { done: true });
    }
    if (params.get('e2e') === 'items') {
      // [items] a fresh character (trait and attribute rows, as creation saves them), so every rule is the server's own
      const handle = 'Itm' + Math.floor(Math.random() * 1e6).toString().padStart(6, '0');
      await createCharacter({ handle, first: 'Item', last: 'Tester', background: 'Created by the mxo-web items e2e', trait: 304 });
      if (client!.hello!.observer) await client!.waitFor(() => net.observerView, 'the observer to see us', 15000).catch(() => null);
      out.items = await items.e2e({ short: params.get('short') === '1' });
      out.pass = (out.items as any).pass;
      throw Object.assign(new Error('done'), { done: true });
    }
    if (params.get('e2e') === 'perf') {
      out.perf = await perfE2e(perfHost(ch));
      out.pass = (out.perf as any).pass;
      throw Object.assign(new Error('done'), { done: true });
    }
    if (params.get('e2e') === 'world') {
      // [world8] female creation, props, music, jump / Hyper Jump, run lock, Hyper Speed, music after a hardline trip
      out.world = await runWorld8E2e();
      out.pass = (out.world as any).pass;
      throw Object.assign(new Error('done'), { done: true });
    }
    // pda crosses level 15 (?addexp -> 81 8c) and pvp runs /stuck (300 s server cooldown per character): a fresh
    // character keeps both repeatable back-to-back on one throwaway DB without mutating WebRunner.
    const e2eName = params.get('e2e');
    if ((e2eName === 'pda' || e2eName === 'pvp') && !params.has('char')) {
      const prefix = e2eName === 'pda' ? 'Pda' : 'Pvp';
      const handle = prefix + Math.floor(Math.random() * 1e6).toString().padStart(6, '0');
      await createCharacter({ handle, first: prefix, last: 'Tester', background: `Created by the mxo-web ${e2eName} e2e`, trait: 304 });
    } else {
      await enterWorld(ch.charId, ch.handle);
    }
    memNote('first world');
    out.metr = net.metr; out.spawn = net.spawn; out.loaded = net.loaded;
    out.home = await goHome(); // every run walks from the same spot beside the observer (src/game/e2e-home.ts)
    if (client!.hello!.observer) {
      await client!.waitFor(() => net.observerView, 'the observer to see us', 15000).catch(() => null);
      out.observerView = net.observerView;
    }
    const navChecks: unknown[] = [];
    navChecks.push(await navCheck());
    const [sx, , sz] = net.feet!;
    await walkTo(sx + 600, sz);
    await new Promise((r) => setTimeout(r, 400));
    navChecks.push(await navCheck());
    await walkTo(sx + 600, sz + 400);
    await new Promise((r) => setTimeout(r, 600));
    navChecks.push(await navCheck());
    const samples = await navSamples();
    out.nav = { checks: navChecks, samples, pass: navChecks.every((c: any) => c.match) && samples.pass, blockedMoves: net.blockedMoves };
    out.final = net.feet; out.movesSent = net.movesSent;
    // the observer's view of our last move can lag the walk under load: give it up to 3 s to arrive before comparing
    if (client!.hello!.observer) await client!.waitFor(() => (net.relayed.last && net.feet && dist(net.relayed.last, net.feet) < 1 ? true : undefined), 'the observer to relay our last position', 3000).catch(() => null);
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
    out.pass = !!(out.saved && (out.saved as any).distanceFromClient < 1 && relayOk && parseOk && (out.nav as any).pass && (out.avatars as any).pass && (!out.indoor || (out.indoor as any).pass) && (out.select as any).pass);
    if (params.get('e2e') === 'pad') {
      // [input] a session on the (shim) gamepad: walk, target, fight, use a door (src/input/e2e.ts)
      out.pad = await runPadE2e();
      out.pass = out.pass && (out.pad as any).pass;
    }
    if (params.get('e2e') === 'worker') {
      // docs/RENDER-WORKER.md "Checks": emote, Status / Inventory preview, props and a fight's clips, with this page's backend
      const { workerE2e } = await import('./render/worker-e2e');
      out.worker = await workerE2e({
        // through the HUD's chat line: it turns /clap into the emote request, as a player typing it
        backend: () => backend?.kind, log, sleep, chat: (t) => (gameHud ? gameHud.core.submitChat(t, 'area') : client!.chat(t)), emotes: () => social?.player.played,
        window: (w, open) => gameHud?.toggle(w, open), preview: () => (window as any).mxoPlay.preview?.info(),
        props: () => (window as any).mxoPlay.props, feet: () => net.feet, fight: () => (combat ? fight() : Promise.resolve({ pass: false, error: 'combat did not mount' })),
        plates: () => (occlusion ? { ...occlusion.last, shown: framePlates.size } : undefined), viewProj: () => backend?.viewProj() ?? null,
      }, { combat: params.get('combat') !== '0' });
      out.pass = out.pass && (out.worker as any).pass;
    }
    if (params.get('e2e') === 'mission') {
      // [missions] a real server mission to its reward (src/game/mission-e2e.ts)
      out.mission = await missions!.e2e({ mission: params.get('mission') ?? undefined });
      out.pass = out.pass && (out.mission as any).pass;
    }
    if (params.get('e2e') === 'fight') {
      if (!combat) throw new Error('combat did not mount');
      out.fight = await fight();
      out.pass = out.pass && (out.fight as any).pass;
    }
    if (params.get('e2e') === 'opener') {
      if (!combat) throw new Error('combat did not mount');
      out.opener = await openers();
      out.pass = out.pass && (out.opener as any).pass;
    }
    if (params.get('e2e') === 'throws') {
      if (!combat) throw new Error('combat did not mount');
      out.throws = await throwsRun();
      out.pass = out.pass && (out.throws as any).pass;
    }
    // the HUD and parity checks, one file each in src/e2e/play/ (src/e2e/registry.ts)
    const named = params.get('e2e');
    if (hasPlayE2e(named)) { out[named] = await runPlayE2e(named, { hud: gameHud!, log, play: playHooks() }); out.pass = out.pass && (out[named] as any).pass; }
    if (params.get('e2e') === 'travel') {
      out.travel = await travelE2e();
      out.pass = out.pass && (out.travel as any).pass;
    }
    if (params.get('e2e') === 'jackout') {
      out.jackout = await jackoutE2e(ch);
      out.pass = out.pass && (out.jackout as any).pass;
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
      const watcher = await ProxyClient.connect(proxyUrl());
      watcher.on((e) => {
        if (e.t === 'view' && e.src === 'observer') { const v = watcher.views.at(-1)!; watch.ingest(v.bytes, v.at); }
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
    if (!(e as any).done) { out.error = (e as Error).message; out.pass = false; }
  }
  // docs/PERF.md "Hosted load": a hosted file read from the raw install instead, or a file nobody had, fails the check
  // (an incomplete layout must not pass silently)
  if (assetHealth.fallbacks.length || assetHealth.failures.length) {
    out.assets = { fallbacks: assetHealth.fallbacks.length, failures: assetHealth.failures.length, files: [...assetHealth.failures, ...assetHealth.fallbacks].slice(0, 20) };
    out.pass = false;
    out.error ??= `asset problems: ${assetHealth.failures.length} failed, ${assetHealth.fallbacks.length} hosted fallbacks`;
  }
  out.memory = state.memory;
  out.finished = new Date().toISOString();
  log('e2e: ' + JSON.stringify(out));
  return out;
}

// ---------------------------------------------------------------- input (src/input, docs/INPUT.md) and frame loop
/** Bindings (saved per browser) and the action layer: every key, button, pad and touch input below is an action. */
const bindings = new BindingStore();
const input = new InputManager(bindings, { canvas, pointerLock: true });
// fly mode is a dev tool: the front door doesn't offer it (docs/HOSTING.md "Front door")
input.register('fly.toggle', () => { if (!mode.devControls || trainingActive) return; fly = !fly; log(fly ? 'fly (not sent)' : 'walk'); });
input.register('camera.mode', () => { if (!trainingActive || trainingHasAvatar) thirdPerson = !thirdPerson; });
input.register('use', useNearby);
// [session] Stage 7 actions (src/game/session.ts): E ('use') also uses hardline booths and elevator panels.
input.register('hardline.travel', () => { void travelFromNearestBooth(); });
input.register('session.jackOut', () => { jackOut(); });
input.register('session.logout', () => { void logout().catch((e) => log('logout: ' + (e as Error).message)); });
input.register('ui.graphics', () => gfxPanel?.toggle());
bindHudActions(input, () => gameHud, () => !worldMenu?.open && !items?.windows?.infoPanel?.isOpen && !items?.windows?.inventory?.split.menuOpen);
/** The key-binding window (F9), also offered inside the HUD's options window. */
const keyPanel = new InputPanel(input);
input.register('ui.keybindings', () => keyPanel.toggle());
/** Gamepad menu navigation over the HUD (Back): ability bar, target list, chat. */
const focusRing = new FocusRing(undefined, (on) => log(on ? 'menu navigation: d-pad moves, A uses, B closes' : 'menu navigation off'));
input.menu = focusRing;
input.register('ui.menu', () => focusRing.toggle());
/** Touch controls on touch screens (or ?touch=1), per the input settings. */
let touch: TouchControls | undefined;
let playingWithInput = false;
const syncTouch = () => {
  const enabled = params.get('touch') === '1' || (params.get('touch') !== '0' && (bindings.settings.touch === 'on' || (bindings.settings.touch === 'auto' && isTouchDevice())));
  const want = enabled && playingWithInput;
  if (want && !touch) touch = new TouchControls(input);
  if (touch) touch.visible = want;
};
syncTouch();
bindings.subscribe(syncTouch);
/** ?gamepad=shim: a scripted virtual pad (src/input/gamepad-shim.ts) in place of a physical one, driven from scripts. */
const pad = params.get('gamepad') === 'shim' ? new VirtualGamepad().install() : undefined;
offerKeyBindingsInOptions();
// [world8 movement] Jump (Space), Hyper Jump (CTRL+Space), Run Lock (CapsLock): src/input/world-moves.ts
const moves = mountMovement({
  input, log, nav, serverRegion: (h) => NavWorld.serverRegion(h as NavHit),
  send: (r) => { if (!trainingActive) client?.rpc(r); },
  feet: () => net.feet, inWorld: () => net.inWorld || trainingReady, flyMode: () => fly, inFight: () => !!combat?.inFight,
  canMove: () => canMoveSelf(gameHud?.state.self), // [parity] #37
  forward: () => { const { f } = cameraBasis(cam); const l = Math.hypot(f[0], f[2]) || 1; return [f[0] / l, f[2] / l]; },
  moveInput: () => {
    const mi = input.move(), { f, r } = cameraBasis(cam);
    const fw = norm([f[0], 0, f[2]]);
    return { dx: fw[0] * mi.forward + r[0] * mi.strafe, dz: fw[2] * mi.forward + r[2] * mi.strafe, run: mi.run };
  },
  innerStrength: () => gameHud?.state.self.isMax ? gameHud.state.self.is : null,
  hyperJumpLoaded: () => !trainingActive && (!gameHud?.state.margin || [...gameHud.state.loaded.values()].some(a => a.id === HYPER_JUMP_ABILITY || a.id === HYPER_JUMP_BETA)),
  notify: (message) => { gameHud?.state.sys(message); gameHud?.state.changed(); },
  selfClips: () => avatars?.character(SELF_MARKER)?.model?.clips ?? null,
  playSelf: (n, loop) => { void avatars?.character(SELF_MARKER)?.play(n, { loop }); },
  stopSelf: () => avatars?.character(SELF_MARKER)?.stopClip(),
});
Object.defineProperty((window as any).mxoPlay, 'moves', { get: () => moves });
// [parity] Hyper Jump click-aim (src/game/hyperjump-aim.ts): hotbar/Abilities click enters aiming mode; left-click launches 80 c2.
const hyperJumpAim = mountHyperJumpAim({
  insertAfter: $('plates'),
  nav,
  camera: () => cam,
  fovY: () => renderer?.fovY ?? 1.1,
  cssSize: () => cssSize,
  feet: () => net.feet,
  inWorld: () => net.inWorld,
  flyMode: () => fly,
  inFight: () => !!(combat?.inFight || combat?.ui.inCombat),
  isIndoors: () => !!net.navHit && NavWorld.indoors(net.navHit),
  busy: () => moves.controller.busy,
  hasAbility: () => !!(gameHud && [...gameHud.state.loaded.values()].some((a) => a.id === HYPER_JUMP_ABILITY || a.id === HYPER_JUMP_BETA)),
  innerStrength: () => gameHud?.state.self.is ?? null,
  str: (id) => gameHud?.data.str(id),
  sys: (t) => { gameHud?.state.sys(t); gameHud?.state.changed(); },
  log,
  face: (yaw) => { cam.yaw = yaw; },
  jumpTo: (dest, navPt, peak) => moves.jumpTo(dest, navPt, peak),
});
Object.defineProperty((window as any).mxoPlay, 'hyperJumpAim', { get: () => hyperJumpAim });
// [world8 music] ambient music by district / neighbourhood, day / night / indoors / combat (src/audio/music-host.ts)
const music = mountMusic({
  store: () => store, log, uiRoot: $('ui'),
  scene: () => session.phase === 'loadingArea' ? 'loadingArea' : net.inWorld ? 'world' : select?.shown ? 'character' : 'none',
  metr: () => (net.inWorld && net.metr ? net.metr : null),
  sector: () => (net.feet ? sectorAt(net.feet)?.index ?? null : null),
  indoors: () => !!net.navHit && NavWorld.indoors(net.navHit),
  night: () => !!streaming?.sky?.night,
  combat: () => !!combat?.inFight,
});
// (defineProperty: Object.assign would copy a getter's value once, not the getter)
Object.defineProperty((window as any).mxoPlay, 'music', { get: () => music });
Object.defineProperty((window as any).mxoPlay, 'sky', { get: () => streaming?.sky });

/** Input and movement for one step (the frame loop's; scripted runs pump it when rAF is throttled in a hidden tab). */
let lastInputAt = performance.now();
function inputStep(now: number) {
  const dt = Math.min(0.1, Math.max(0, (now - lastInputAt) / 1000));
  lastInputAt = now;
  input.poll(now);
  move(dt);
}

// [parity] PARITY-GAPS #36: Follow (src/ui/parity/follow.ts). /follow, the 3D menu's Follow and CanFollow's refusals; the
// frame loop below walks us toward the target while no movement key is down.
const follow = new FollowController({
  entity: (view) => { const e = gameHud?.state.entities.get(view); return e ? { view: e.view, kind: e.kind, name: e.name, pos: e.pos, dead: e.isDead, conditions: e.conditions } : undefined; },
  selfView: () => gameHud?.state.self.view ?? -1,
  selfName: () => gameHud?.state.self.name ?? '',
  feet: () => (net.inWorld ? net.feet : null),
  hostile: (t) => {
    const duel = social?.model.duelOpponent;
    return (!!gameHud?.state.self.pvp && ((t.conditions ?? 0) & PVP_FLAG) !== 0) || (duel != null && (duel & 0xffff) === t.view);
  },
  sys: (t) => { gameHud?.state.sys(t); gameHud?.state.changed(); },
  str: (id) => gameHud?.data.str(id),
});
following.current = follow;
Object.defineProperty((window as any).mxoPlay, 'follow', { get: () => follow });

function move(dt: number) {
  input.mode = fly ? 'fly' : null;
  // Mouse look (pointer locked), turn keys, right stick and touch drag, in radians.
  const look = input.takeLook(dt);
  cam.yaw += look.yaw;
  cam.pitch = Math.max(-1.5, Math.min(1.5, cam.pitch + look.pitch));
  const { f, r } = cameraBasis(cam);
  const m = input.move();
  // [world8 movement] run lock and the server's MovementScale (Hyper Speed) in the ground speed
  const v = (fly ? (m.run ? RUN : WALK) : moves.controller.speed(m.run, WALK, RUN)) * dt * (fly ? 4 : 1);
  const fw: V3 = fly ? f : norm([f[0], 0, f[2]]);
  let dx = fw[0] * m.forward + r[0] * m.strafe, dy = fw[1] * m.forward, dz = fw[2] * m.forward + r[2] * m.strafe;
  if (fly) dy += m.up;
  if (fly || !net.feet || !(net.inWorld || trainingReady)) {
    cam.pos = [cam.pos[0] + dx * v, cam.pos[1] + dy * v, cam.pos[2] + dz * v];
    return;
  }
  // [world8 movement] in a jump the flight places us: no walking, no position updates until we land
  const flight = moves.step();
  if (flight.pos) {
    net.feet = flight.pos; nav.current = null; nav.vy = 0;
    if (flight.landed) { const hit = nav.locate(flight.pos[0], flight.pos[1], flight.pos[2]); net.navHit = hit; net.grounded = true; ensureNav(flight.pos); sendPosition(true); }
    placeCamera();
    return;
  }
  // Walking: always step (gravity keeps acting when no key is down), then put the camera on the body.
  if (combat?.inFight || combat?.inOpener) { dx = 0; dz = 0; } // interlocked (or an opener's move): the round places us
  // [parity] #37 (src/game/dead-gate.ts): dead, the keys walk nothing until Reconstruct (client.dll 0x62224ab7)
  const dead = !canMoveSelf(gameHud?.state.self);
  if (dead) { dx = 0; dz = 0; }
  // [parity] #36 Follow: a movement key, a fight or a jump cancels it; otherwise it steers us toward the target
  let tilt = m.tilt;
  if (follow.active) {
    if (dead) follow.stop('dead');
    else if (Math.hypot(dx, dz) > 0 || combat?.inFight || combat?.inOpener) follow.stop('moved');
    else {
      const d = follow.step(performance.now() / 1000);
      if (d) { dx = d[0]; dz = d[1]; tilt = 1; cam.yaw = Math.atan2(d[0], d[1]); }
    }
  }
  const l = Math.hypot(dx, dz);
  const f0 = net.feet;
  // Keys walk at full speed in any direction; a stick or touch stick part-way over walks slower (tilt < 1).
  const step = v * Math.min(1, tilt);
  let to: V3 = l > 0 ? [f0[0] + (dx / l) * step, f0[1], f0[2] + (dz / l) * step] : [...f0];
  if (againstJamb && l && objects && net.grounded) {
    const door = objects.doorsNear(f0[0], f0[1] - POSITION_ABOVE_FLOOR, f0[2], 160, 120)[0];
    if (door) to = doorwayStep(f0, to, door, objects.doorState(door));
  }
  againstJamb = stepFeet(to, dt).blocked;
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

/** A 1024-wide evidence JPEG (the notes folder is short of disk): the frame scaled down, then posted as snap() does. */
async function snapSmall(name: string): Promise<boolean | string> {
  try {
    await tick(12);
    drawFrame(performance.now(), 0);
    const c = document.createElement('canvas');
    c.width = 1024; c.height = Math.round((1024 * canvas.height) / Math.max(1, canvas.width));
    c.getContext('2d')!.drawImage(canvas, 0, 0, c.width, c.height);
    const b = await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/jpeg', 0.8));
    if (!b) return 'no blob';
    return (await fetch(`/__evidence/${encodeURIComponent(name.replace(/[^\w.-]/g, '_'))}.jpg`, { method: 'POST', body: b })).ok;
  } catch (e) { return (e as Error).message; }
}

/** ?e2e=world (src/world/world8-e2e.ts). */
async function runWorld8E2e() {
  const { world8E2e } = await import('./world/world8-e2e');
  return world8E2e({
    log, sleep, createCharacter: (o) => scriptedCreate(o as any), avatarCheck, askSector, navCheck, saveAndCheck,
    feet: () => net.feet, hud: () => gameHud, moves, music: () => music.ready(), musicGroup: () => music.groupOf(),
    props: () => (window as any).mxoPlay.props,
    hold: (a, down) => input.trigger(a, 'script', down), press: (a) => input.trigger(a, 'script', true),
    pump: async (ms) => { const end = performance.now() + ms; while (performance.now() < end) { await sleep(16); inputStep(performance.now()); } },
    face: (y, pitch) => { cam.yaw = y; if (pitch !== undefined) cam.pitch = pitch; }, yaw: () => cam.yaw,
    skyBody: (b) => { const st = streaming?.sky?.state; return st ? { angles: st[b].angles, scale: st[b].scale, alpha: st[b].alpha, stars: st.stars.alpha } : null; },
    setThirdPerson: (v) => { thirdPerson = v; },
    hardlineTrip, snap: (n) => (params.has('snap') ? snapSmall(n) : Promise.resolve(false)),
    setHour: (hr) => { defaultGameClock().fixedHour = hr; streaming?.sky?.update(); },
    chat: (t) => client!.chat(t),
  });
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
  cameraClose = false;
  if (!thirdPerson) { cam.pos = [p[0], p[1] + EYE, p[2]]; return; }
  const { f } = cameraBasis(cam);
  const horizontal = Math.hypot(f[0], f[2]) || 1;
  const reach = 420, padding = 24;
  const probe = reach + padding / horizontal;
  const clear = nav.clearance(p, -f[0] * probe, -f[2] * probe);
  let back = Math.max(0, Math.min(reach, (clear - padding) / horizontal));
  // Keep the lens above the ground when looking up and below low ceilings when looking down.
  if (f[1] > 0) back = Math.min(back, 170 / f[1]);
  if (f[1] < 0 && net.navHit && NavWorld.indoors(net.navHit)) back = Math.min(back, 70 / -f[1]);
  cameraClose = back * horizontal < 72;
  cam.pos = [p[0] - f[0] * back, p[1] + EYE + 28 * Math.min(1, back / 180) - f[1] * back, p[2] - f[2] * back];
}

const norm = (a: V3): V3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const fmt = (p: number[]) => p.map((v) => v.toFixed(1)).join(', ');
const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const wrap = (t: string) => t.replace(/(.{1,64})(\s|$)/g, '$1\n    ').trimEnd();
const age = (t: number) => `${((performance.now() - t) / 1000).toFixed(1)} s ago`;

/** Where drawEntities puts an entity now (the interlock override, else its own pose): for checks while no frame runs. */
function drawnPose(id: number): { pos: V3; yaw: number } | null {
  const now = performance.now();
  if (id === SELF_MARKER) {
    if (!net.feet) return null;
    return combat?.placement(SELF_MARKER, now, { pos: net.feet, yaw: cam.yaw }) ?? { pos: [...net.feet], yaw: cam.yaw };
  }
  const e = world.entities.get(id);
  const s = e && world.sample(e, now);
  if (!s) return null;
  return combat?.placement(id, now, { pos: s.pos, yaw: byteToYaw(s.yaw) }) ?? { pos: s.pos, yaw: byteToYaw(s.yaw) };
}

/** Positions this frame: markers and nameplates for every entity with a position. */
function drawEntities(now: number, dt: number) {
  if (!avatars) return;
  const pl = platePool.plates;
  platePool.begin();
  const hudState = gameHud?.state;
  const opponent = combat?.controller.opponent(SELF_MARKER);
  for (const e of world.entities.values()) {
    const s = world.sample(e, now);
    if (!s) continue;
    // Interlock: fighters stand where the round entries put them (combat placement override).
    const cp = combat?.placement(e.view, now, { pos: s.pos, yaw: byteToYaw(s.yaw) });
    const pos = cp?.pos ?? s.pos;
    avatars.place(e.view, pos, cp?.yaw ?? byteToYaw(s.yaw), now);
    // Nameplates sit just above the head: Plate positions are lifted by plates.lift, so subtract it here.
    const top = avatars.headTop(e.view);
    if (e.kind !== 'object' || e.name) {
      const teamId = hudState?.self.teamId || hudState?.team?.teamId || 0;
      const crewId = hudState?.self.crewId || social?.model.crew?.crewId || 0;
      const factionId = hudState?.self.factionId || social?.model.faction?.factionId || 0;
      const remoteTeamId = attrUint(e.attrs.MissionTeamID) ?? 0;
      const remoteCrewId = attrUint(e.attrs.CrewID) ?? 0;
      const remoteFactionId = attrUint(e.attrs.FactionID) ?? 0;
      const mate = e.kind === 'player' && ((!!crewId && crewId === remoteCrewId)
        || (!!teamId && teamId === remoteTeamId)
        || (!!factionId && factionId === remoteFactionId));
      const relation = opponent === e.view || !!attrUint(e.attrs.IsEnemy) ? 'hostile'
        : mate || !!attrUint(e.attrs.IsFriendly) ? 'friendly' : 'neutral';
      const level = attrUint(e.attrs.Level);
      const tag = e.kind === 'player' && remoteFactionId ? social?.factionTag(remoteFactionId) : null;
      const p = platePool.take(e.view);
      p.text = tag ? `${label(e)} <${tag}>` : label(e); p.kind = e.kind; p.relation = relation;
      p.pos[0] = pos[0]; p.pos[1] = top !== null ? top + PLATE_GAP - plates.lift : pos[1]; p.pos[2] = pos[2];
      p.levelDifference = level !== undefined && hudState?.self.level ? level - hudState.self.level : undefined;
      p.health = attrUint(e.attrs.Health); p.maxHealth = attrUint(e.attrs.MaxHealth);
      p.occluded = occludePlates && !!occlusion?.occluded(e.view);
    }
  }
  // [s8social] vendor NPCs (statics, no server view): their GOB nameplate above the seated model.
  for (const v of social?.vendorPlates(cam.pos) ?? []) {
    const id = VENDOR_PLATE + (v.mxoId & 0xffffff);
    const p = platePool.take(id);
    p.text = v.text; p.kind = v.targeted ? 'vendor-target' : 'vendor';
    p.pos[0] = v.pos[0]; p.pos[1] = v.pos[1] + VENDOR_HEAD + PLATE_GAP - plates.lift; p.pos[2] = v.pos[2];
    p.occluded = occludePlates && !!occlusion?.occluded(id);
  }
  if (net.feet) {
    const cp = combat?.placement(SELF_MARKER, now, { pos: net.feet, yaw: cam.yaw });
    avatars.place(SELF_MARKER, cp?.pos ?? net.feet, cp?.yaw ?? cam.yaw, now);
  }
  avatars.setHidden(SELF_MARKER, !thirdPerson || cameraClose || !net.feet);
  const vp = backend?.viewProj();
  avatars.update(dt, cam.pos, vp);
  platePool.end();
  if (vp) plates.layout(pl, vp, cam.pos, cssSize.w, cssSize.h);
  framePlates = pl;
}
/** docs/PERF.md "HUD round 3": the frame's plates, reused frame to frame (no Map, Plate or position array per frame). */
const platePool = new PlatePool();
/** Gap between the top of the head and the bottom of the nameplate. */
const PLATE_GAP = 12;
/** [s8social] Nameplate ids of vendor NPCs (above any view id), and their head height above the static's floor (seated). */
const VENDOR_PLATE = 0x40000000, VENDOR_HEAD = 130;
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
/** docs/PERF.md: how long each part of the last drawFrame took (ms), for the perf run's slow-frame breakdown. */
const frameParts = { entities: 0, objects: 0, streaming: 0, combat: 0, render: 0, occlusion: 0 };
function drawFrame(now: number, dt: number) {
  const t = performance.now();
  drawEntities(now, dt);
  frameParts.entities = performance.now() - t;
  // docs/RENDER-WORKER.md: doors, streaming, combat (between streaming and the render, as before), the render and the
  // nameplate occlusion test, through the backend
  if (!backend) { objects?.update(dt, cam.pos); return; }
  backend.frame({
    cam, now, dt,
    beforeRender: () => combat?.frame(now, dt, cam.pos, cameraBasis(cam).f),
    plates: () => [...framePlates].map(([id, p]) => ({ id, pos: [p.pos[0], p.pos[1] + plates.lift, p.pos[2]] as V3 })),
  }, frameParts);
  lastRenderCpuMs = backend.lastRenderCpuMs;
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
    if (backend && i % 10 === 9) await backend.idle();
  }
  if (backend) await backend.idle();
  const mean = (a: number[]) => +(a.reduce((x, y) => x + y, 0) / Math.max(1, a.length)).toFixed(3);
  const p95 = (a: number[]) => +[...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(0.95 * a.length))].toFixed(3);
  return { frames: n, cpuFrameMs: { mean: mean(total), p95: p95(total) }, avatarUpdateMs: { mean: mean(upd), p95: p95(upd) }, renderCpuMs: { mean: mean(cpu), p95: p95(cpu) }, gpuMs: backend?.lastGpuMs ?? null, avatars: avatars?.stats };
}
/** ?e2e=perf: the frames being recorded (src/perf/perf.ts). */
let perfWindow: FrameWindow | null = null;
function frame(now: number) {
  const playable = trainingReady || (net.inWorld && (client ? client.open && session.phase === 'world' : params.has('walk')));
  if (playingWithInput !== playable) {
    playingWithInput = playable;
    syncTouch();
  }
  const fStart = performance.now();
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  // Character select: the camera looks at the row of characters (no world is loaded).
  if (select?.shown && !net.inWorld && !streaming) Object.assign(cam, select.camera());
  inputStep(now); // [input] gamepad poll (buttons to actions, sticks), then movement
  // docs/PERF.md "HUD round 8": while the character-select lineup is still loading, the select screen (a still row of
  // characters) is drawn SELECT_LOADING_FPS times a second, not every frame: on a laptop the main thread is the bound
  // there, and the lineup's loads were sharing it with ~18 full frames a second. Full rate once the lineup is in.
  if (selectLoadingFps > 0 && select?.shown && !net.inWorld && !streaming && (avatars?.stats.loading ?? 0) > 0 && now - selectDrawnAt < 1000 / selectLoadingFps) { requestAnimationFrame(frame); return; }
  selectDrawnAt = now;
  updateNearby(now);
  // The hosted login has a CSS background and a native video. Its WebGPU canvas is hidden.
  if (localPlay || net.inWorld || streaming || document.body.dataset.screen !== 'login') drawFrame(now, dt);
  if (hyperJumpAim.active) hyperJumpAim.frame();
  // docs/PERF.md: the debug readout is rebuilt 4 times a second, not every frame (its text change re-laid out the page).
  if (dev && now - hudAt >= 250) { hudAt = now; const t = hudText(); if (t !== dev.hud.textContent) dev.hud.textContent = t; }
  if (net.inWorld) perfMark('firstFrame');
  perfWindow?.frame(now, performance.now() - fStart, backend?.lastGpuMs ?? null, frameParts, backend?.lastParts, backend?.passes);
  if (backend?.kind === 'main') perfWindow?.presented(now, 0, lastRenderCpuMs);
  requestAnimationFrame(frame);
}
let hudAt = -Infinity;
/** The select screen's frame rate while its lineup loads (`&selectfps=`, 0: every frame). */
const selectLoadingFps = Number(params.get('selectfps') ?? 10);
let selectDrawnAt = -Infinity;
function hudText() {
  const f = net.feet, h = net.navHit, rel = net.relayed;
  const ents = [...world.entities.values()];
  const count = (k: string) => ents.filter((e) => e.kind === k).length;
  const near = f ? ents.filter((e) => e.pos && e.kind !== 'object').sort((a, b) => dist(a.pos!, f) - dist(b.pos!, f)).slice(0, 5) : [];
  return [
    client ? `proxy ${client.open ? 'open' : 'closed'}  session ${client.hello?.session ?? '?'}  rpcs in ${client.rpcs.length} (${client.rpcs.retained} kept)  views in ${client.views.length} (${client.views.retained} kept)` : 'not connected',
    net.handle ? `character ${net.handle} (${net.charId})` : '',
    `session        ${session.phase}${session.jackoutLeft() != null ? ` (jack-out in ${session.jackoutLeft()!.toFixed(0)} s)` : ''}${net.release?.tries ? `; last select waited ${(net.release.ms / 1000).toFixed(1)} s for the release` : ''}`,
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
}
requestAnimationFrame(frame);

// ---------------------------------------------------------------- wiring
const menu = $('game-menu');
function setMenu(open: boolean) {
  menu.setAttribute('aria-expanded', String(open));
  menu.textContent = open ? 'Close' : 'Menu';
}
if (!localPlay) {
  menu.hidden = $('game-tools').hidden = false;
  menu.onclick = () => setMenu(menu.getAttribute('aria-expanded') !== 'true');
  document.addEventListener('pointerdown', e => {
    if (menu.getAttribute('aria-expanded') === 'true' && !$('panel').contains(e.target as Node)) setMenu(false);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && menu.getAttribute('aria-expanded') === 'true') setMenu(false);
  });
  $('world-actions').addEventListener('click', () => setMenu(false));
  $('dismiss-mission').onclick = () => { $('first-mission').hidden = true; };
  $('open-contacts').onclick = () => { gameHud?.toggle('missions', true); $('first-mission').hidden = true; };
  $('menu-missions').onclick = () => gameHud?.toggle('missions');
  $('menu-map').onclick = () => gameHud?.toggle('map');
  $('menu-nearby').onclick = () => {
    const visible = document.body.classList.toggle('show-nearby');
    $('menu-nearby').setAttribute('aria-pressed', String(visible));
  };
  $('menu-layout').onclick = () => gameHud?.toggleLayout();
  $('menu-hotbars').onclick = () => document.querySelector<HTMLButtonElement>('.mxo-hotbar-launch')?.click();
  $('menu-reading').onclick = () => document.querySelector<HTMLButtonElement>('.mxo-readability-launch')?.click();
}
// [platform] the directory picker where the browser has one, else <input webkitdirectory> (?picker=input forces it)
if (dev) $('pick').addEventListener('click', async () => {
  try {
    const fs = await pickInstallFolder({ forceInput: params.get('picker') === 'input', directoryHandle: (d) => new DirectoryHandleFS(d) });
    if (fs) await useInstall(fs);
  } catch (e) { log('error: ' + (e as Error).message); }
});
$<HTMLFormElement>('account').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $<HTMLButtonElement>('login');
  if (button.disabled) return;
  const signup = $<HTMLButtonElement>('signup');
  const status = $('signup-status');
  const user = $<HTMLInputElement>('user');
  const pass = $<HTMLInputElement>('pass');
  button.disabled = signup.disabled = user.readOnly = pass.readOnly = true;
  let created = false;
  try {
    if (!localPlay) user.value = user.value.trim();
    if (event.submitter === signup && !localPlay) {
      status.textContent = 'Creating account…';
      try {
        const response = await fetch(apiBase(await webConfig) + '/signup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: user.value, password: pass.value }),
        });
        if (!response.ok) {
          status.textContent = (await response.json()).message ?? 'Unable to create account.';
          return;
        }
        created = true;
      } catch {
        status.textContent = 'Could not reach the account service. Try again.';
        return;
      }
    }
    status.textContent = created ? 'Account created. Logging in…' : 'Logging in…';
    await login(!localPlay);
    status.textContent = '';
  } catch (e) {
    if (document.body.dataset.screen === 'characters') {
      $('character-status').textContent = 'Logged in, but characters could not load. Log out and try again.';
    } else {
      status.textContent = created ? 'Account created. Select Log in to reconnect.'
        : loginErrorText((e as Error).message);
    }
    log('error: ' + (e as Error).message);
  } finally {
    button.disabled = signup.disabled = user.readOnly = pass.readOnly = false;
  }
});
dev?.ask.addEventListener('click', () => askServer());
$('jackout').addEventListener('click', () => jackOut());
$('logout').addEventListener('click', () => logout().catch((e) => log('logout: ' + (e as Error).message)));
dev?.save.addEventListener('click', () => saveAndCheck());

// [platform] no WebGPU: say so instead of a blank page; otherwise the title card (in place of the Bink splash videos)
const gpuCheck = checkWebGPU();
gpuCheck.then((g) => {
  if (!g.ok) { showFatal(webgpuMessage(g)); log(`WebGPU unavailable: ${g.detail}`); }
  else if (localPlay && splashEnabled(params)) void showSplash({ install: () => store?.fs });
});
// docs/PERF.md "Hosted load": ?assets=<url> reads the install from a hosted copy (a CDN; tools/cdn-serve.mjs locally)
// instead of the dev server's /install/ route. docs/HOSTING.md "Front door": mxo-config.json's "assets" sets the same three
// locations for a hosted site (URL parameters win in dev builds; production builds ignore them).
// a hosted file that had to come from the raw install, or a file nobody had: logged, and the second shown to the player
onAssetEvent((e) => {
  log(e.kind === 'fallback' ? `assets: hosted ${e.file} unavailable (${e.error}); read from the raw install` : `assets: could not load ${e.file} (${e.error})`);
  if (e.kind === 'failed') showAssetNotice();
});
// &hosted=<url>: the install's browser layout on that host (tools/host-install.ts): records and loose files whole and
// compressed, sizes from its manifest; byte ranges of the raw install at ?assets= for the rest (and as the fallback for
// a hosted file that's missing). The layout's manifest is the probe then: the raw install is optional.
if (door.active) { door.status('Checking your browser…'); $<HTMLButtonElement>('login').disabled = true; }
webConfig.then(async (config) => {
  sources = assetSources(params, config, mode.devParams);
  const installBase = sources.raw, hostedBase = sources.hosted;
  // the front door checks the browser before fetching any game data (the dev page probes at once, as before)
  if (door.active) {
    if (!(await gpuCheck).ok) { $('install').textContent = 'This browser requires WebGPU to play.'; door.status('This browser can\'t run the client.', 'err'); return; }
    door.status('Loading game data…');
  }
  const [fs, module] = await Promise.all([
    hostedBase ? HostedFS.open(installBase, hostedBase) : HttpRangeFS.hosted(installBase),
    MxoWasm.load(),
  ]);
  wasm ??= module;
  await useInstall(fs);
  if (door.active) {
    $<HTMLButtonElement>('login').disabled = false;
    $<HTMLButtonElement>('signup').disabled = false;
    $('install').textContent = '';
  }
  if (params.has('e2e')) await e2e();
  else if (params.has('walk')) await walkOffline(params.get('walk') || 'slums', (params.get('at') ?? '').split(',').map(Number));
  else if (params.has('auto')) {
    // ?auto&user=…&char=…: log in and enter the world (for two-tab runs).
    const auth = await login();
    const ch = auth.characters.find((c) => c.handle === params.get('char')) ?? auth.characters[0];
    await enterWorld(ch.charId, ch.handle);
  }
}).catch((e) => {
  if (!localPlay) $('install').textContent = 'Could not load game assets. Refresh to retry.';
  log('error: ' + (e as Error).message);
});
