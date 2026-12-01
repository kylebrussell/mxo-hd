/**
 * docs/RENDER-WORKER.md, step 2: the render worker. It owns the canvas (an OffscreenCanvas transferred by the page),
 * the GPU device, the renderer with its post chain, and the streaming world with its sky, its asset workers and its
 * own install reader. The page sends a frame message per frame (camera, time) and gets a report back after the
 * submit. Characters, doors, props, markers and FX still live on the page in this step (not drawn in worker mode).
 */
import { Renderer } from './renderer';
import { SettingsStore, sanitize } from './settings';
import { DirectoryHandleFS, HostedFS, HttpRangeFS, type InstallFS } from '../vfs';
import { FileListFS } from '../platform/filelist-fs';
import { AssetStore } from '../assets';
import { World, openExecutor } from '../world/world';
import type { Executor } from '../workers/pool';
import type { InstallSource } from '../workers/protocol';
import { FixedSizer } from './post/view';
import { FrameLatch } from './frame-latch';
import { cameraMatrices } from './post/frame';
import { MarkerRenderer } from './markers';
import { Avatars } from '../game/avatars';
import { applyAvatarOps, type AvatarBatch } from '../game/avatars-remote';
import { WorldObjects } from '../world/objects';
import { WorldProps } from '../world/props';
import { applyObjectOps, type ObjectOp } from '../world/objects-remote';
import type { Entity } from '../game/entities';
import { FxRenderer } from './fx';
import { FxLibrary } from '../combat/fxlib';
import { applyFxOps, fxDone, type FxOp, type FxTarget } from './fx-remote';
import { PlateOcclusion } from '../game/occlusion';
import { MxoWasm } from '../wasm';
import type { CameraState, FromWorker, FrameReport, ToWorker } from './worker-protocol';

const post = (m: FromWorker) => (self as unknown as Worker).postMessage(m);
const log = (text: string) => post({ type: 'log', text });

let renderer: Renderer | undefined;
let canvas: OffscreenCanvas | undefined;
const settings = new SettingsStore(undefined);
let install: { fs: InstallFS; store: AssetStore; executor: Promise<Executor | undefined> } | undefined;
let world: { id: number; w: World } | undefined;
let defaultLighting: Renderer['lighting'] | undefined;
let reportEvery = 0;
/** Step 3a: the avatars and their fallback markers, drawn here; batches that came before them wait. */
let av: { a: Avatars; m: MarkerRenderer; lastAt: number } | undefined;
let avMarkers: MarkerRenderer | undefined;
const avPending: AvatarBatch[] = [];
let wasm: Promise<MxoWasm | null> | undefined;
/** Step 3b: doors and booths (WorldObjects) and props (WorldProps), fed by the page's index; batches before them wait. */
let ob: { objects: WorldObjects; props: WorldProps; entities: Map<number, Entity>; failures: number; propsVersion: number } | undefined;
const obPending: ObjectOp[][] = [];
/** The last frame's start (the frame time the avatars and doors animate by). */
let lastFrameAt = 0;
/** Step 3c: the combat FX layer (one per page FxRemote); batches before it wait. */
let fx: (FxTarget & { renderer: FxRenderer }) | undefined;
const fxPending: FxOp[][] = [];
/** Step 3c: the nameplate occlusion test, against this thread's depth buffer. */
let plates: { occ: PlateOcclusion; version: number } | undefined;
const decoder = async () => (renderer!.supportsBC ? null : await (wasm ??= MxoWasm.load().catch(() => null)));
/**
 * docs/RENDER-WORKER.md "Measuring": the laptop model for this thread. CDP's CPU throttling reaches pages only ("only
 * supported for pages, not workers"), so `&workerslow=N` makes each frame take N times its CPU time here by waiting
 * out the rest, as an N-times slower core would.
 */
let slow = 1;
/**
 * docs/RENDER-WORKER.md "Frame pacing": with 'raf' the worker draws on its own requestAnimationFrame (the display's
 * clock), the newest camera the page sent; a frame message only replaces that camera. 'message' draws on each frame
 * message (one in flight), the steps 2–4 behaviour, and the fallback where a worker has no requestAnimationFrame.
 */
let pace: import('./worker-protocol').FramePace = 'message';
let latest: { seq: number; cam: CameraState; sentAt: number; plates?: number[]; drawn: boolean } | undefined;

/**
 * docs/RENDER-WORKER.md "Late latch": when a vblank's rAF finds no camera newer than the one last drawn (the page's
 * frame for this vblank hasn't arrived yet), wait up to `latchMs` for it, and draw as soon as it comes (or with the
 * last one when the wait runs out). 0: draw at once, the camera of the previous vblank.
 */
const latch = new FrameLatch({
  hasFresh: () => !!latest && !latest.drawn,
  draw: drawLatest,
  setTimer: (f, ms) => setTimeout(f, ms),
  clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
}, 0);

function drawLatest(): void {
  const l = latest;
  if (!l || !renderer) return;
  const fresh = !l.drawn;
  l.drawn = true;
  // the plate anchors go with the camera they were placed for: tested once, after its first frame
  try { frame(l.seq, l.cam, l.sentAt, fresh ? l.plates : undefined, fresh); } catch (err) { post({ type: 'error', error: (err as Error).message, fatal: false }); }
}

function startFrameLoop(): void {
  const raf = (self as unknown as { requestAnimationFrame(cb: (t: number) => void): number }).requestAnimationFrame.bind(self);
  const tick = () => {
    raf(tick);
    if (latest && renderer) latch.vblank();
  };
  raf(tick);
}

function fsFrom(src: InstallSource): Promise<InstallFS> | InstallFS {
  if (src.kind === 'http') return src.hosted ? HostedFS.open(src.base, src.hosted) : new HttpRangeFS(src.base);
  if (src.kind === 'files') return new FileListFS(src.entries);
  return new DirectoryHandleFS(src.handle);
}

/** Messages that arrive before init / install finished wait for them (the page doesn't await each one). */
let chain: Promise<unknown> = Promise.resolve();

async function handle(m: ToWorker): Promise<void> {
  switch (m.type) {
    case 'init': {
      canvas = m.canvas;
      slow = Math.max(1, m.slow ?? 1);
      // docs/RENDER-WORKER.md "Late latch": opt-in (measured: it rarely caught the page's camera in time)
      latch.latchMs = Math.max(0, Math.min(12, m.latch ?? 0));
      settings.set(sanitize(m.settings), false);
      renderer = await Renderer.create(canvas, { settings, bc: m.bc, offscreenHost: true });
      (renderer.host!.sizer as FixedSizer).setSize(m.size[0], m.size[1]);
      renderer.device.lost.then((i) => post({ type: 'error', error: 'WebGPU device lost: ' + i.message, fatal: true }));
      defaultLighting = structuredClone(renderer.lighting);
      const hasRaf = typeof (self as unknown as { requestAnimationFrame?: unknown }).requestAnimationFrame === 'function';
      pace = (m.pace ?? 'raf') === 'raf' && hasRaf ? 'raf' : 'message';
      post({ type: 'ready', supportsBC: renderer.supportsBC, adapter: renderer.adapter, pace, latch: pace === 'raf' ? latch.latchMs : 0 });
      if (pace === 'raf') startFrameLoop();
      return;
    }
    case 'install': {
      if (!renderer) throw new Error('install before init');
      const fs = await fsFrom(m.source);
      const old = install;
      install = {
        fs, store: await AssetStore.open(fs),
        executor: openExecutor(fs, renderer.supportsBC, { ...(m.workers ? { workers: m.workers } : {}), derived: m.derived }).then((ex) => {
          if (m.urgentBelow !== undefined) ex.urgentBelow = m.urgentBelow > 0 ? m.urgentBelow : Infinity;
          return ex;
        }, (e) => { log('render worker: asset workers failed: ' + (e as Error).message); return undefined; }),
      };
      old?.executor.then((ex) => ex?.dispose(), () => {});
      post({ type: 'installed' });
      return;
    }
    case 'settings': settings.set(sanitize(m.settings), false); return;
    case 'size': (renderer?.host?.sizer as FixedSizer | undefined)?.setSize(m.size[0], m.size[1]); return;
    case 'openWorld': {
      if (!renderer || !install) throw new Error('openWorld before init / install');
      disposeWorld();
      try {
        const w = await World.create(renderer, install.fs, m.world.metr, {
          env: m.world.env, quality: m.world.quality, infos: m.world.infos, log, store: install.store, executor: await install.executor,
        });
        if (m.world.useBundles !== undefined) w.useBundles = m.world.useBundles;
        if (m.world.useRing !== undefined) w.useRing = m.world.useRing;
        if (m.world.occlusion !== undefined) w.occlusion = m.world.occlusion;
        world = { id: m.id, w };
        post({ type: 'worldOpened', id: m.id });
      } catch (e) { post({ type: 'worldFailed', id: m.id, error: (e as Error).message }); }
      return;
    }
    case 'worldFlags': {
      if (world?.id !== m.id) return;
      if (m.useBundles !== undefined) world.w.useBundles = m.useBundles;
      if (m.useRing !== undefined) world.w.useRing = m.useRing;
      if (m.occlusion !== undefined) world.w.occlusion = m.occlusion;
      return;
    }
    case 'setQuality': if (world?.id === m.id) world.w.setQuality(m.quality); return;
    case 'ready': {
      const w = world?.id === m.id ? world.w : undefined;
      if (!w) { post({ type: 'readyDone', rid: m.rid, ok: false, readyTrace: null }); return; }
      // not awaited in the chain: frames keep coming (and stream the world in) while it waits
      void w.ready(m.pos, m.timeoutMs, m.radius).then((ok) => post({ type: 'readyDone', rid: m.rid, ok, readyTrace: w.readyTrace }),
        () => post({ type: 'readyDone', rid: m.rid, ok: false, readyTrace: w.readyTrace }));
      return;
    }
    case 'hold': { const ex = await install?.executor; if (ex) ex.holdAbove = m.above; return; }
    case 'disposeWorld': if (world?.id === m.id) disposeWorld(); return;
    case 'frame': onFrame(m); return;
    case 'idle': await renderer?.device.queue.onSubmittedWorkDone(); post({ type: 'idleDone', rid: m.rid }); return;
    case 'avatarsInit': {
      if (!renderer || !install) throw new Error('avatarsInit before init / install');
      if (av) { renderer.drawables.delete(av.a); av.a.clear(); }
      if (!avMarkers) { avMarkers = new MarkerRenderer(renderer.device, renderer.colorFormat); renderer.drawables.add(avMarkers); }
      const w = await decoder();
      const a = new Avatars(renderer.device, renderer.colorFormat, install.store, avMarkers, {
        decodeBC: w ? (f, d, x, y) => w.decodeBC(f, d, x, y) : undefined, impostors: () => settings.settings.impostors,
      });
      a.log = log;
      a.onLoaded = (id, facts) => post({ type: 'avatarFacts', id, facts });
      renderer.drawables.add(a);
      av = { a, m: avMarkers, lastAt: 0 };
      // in the same task as creating them, so later batches can't overtake these
      for (const b of avPending.splice(0)) applyAvatars(b);
      return;
    }
    case 'avatars': if (av) applyAvatars(m); else avPending.push(m); return;
    case 'avatarsSettled': await av?.a.settled(); post({ type: 'reply', rid: m.rid }); return;
    case 'objectsInit': {
      if (!renderer || !install) throw new Error('objectsInit before init / install');
      if (ob) { renderer.drawables.delete(ob.objects); renderer.removeDrawable(ob.props); ob.props.dispose(); ob.objects.clear(); }
      const w = await decoder();
      const decodeBC = w ? (f: 1 | 2 | 3, d: Uint8Array, x: number, y: number) => w.decodeBC(f, d, x, y) : undefined;
      const objects = new WorldObjects(renderer.device, renderer.colorFormat, install.store, { decodeBC });
      // the page's index logs the views' states; here only what goes wrong with drawing
      objects.log = (s) => { if (/fail|no gameobjects|unreadable/.test(s)) log(s); };
      const props = new WorldProps(renderer.device, renderer.colorFormat, install.store, objects, { settings, decodeBC });
      props.log = log;
      renderer.drawables.add(objects);
      renderer.addDrawable(props);
      ob = { objects, props, entities: new Map(), failures: 0, propsVersion: -1 };
      for (const ops of obPending.splice(0)) applyObjectOps(ob, ops);
      return;
    }
    case 'objects': if (ob) applyObjectOps(ob, m.ops); else obPending.push(m.ops); return;
    case 'fxInit': {
      if (!renderer || !install) throw new Error('fxInit before init / install');
      if (fx) { renderer.removeDrawable(fx.renderer); fx.renderer.dispose(); }
      const lib = await FxLibrary.load(install.store);
      const w = await decoder();
      const r = new FxRenderer(renderer.device, renderer.colorFormat, install.store, lib, {
        decodeBC: w ? (f, d, x, y) => w.decodeBC(f, d, x, y) : undefined, supportsBC: renderer.supportsBC,
      });
      renderer.addDrawable(r);
      fx = { renderer: r, fx: r, playing: new Map(), failedId: (id) => lib.failures.has(id) };
      for (const ops of fxPending.splice(0)) applyFxOps(fx, ops);
      return;
    }
    case 'fx': if (fx) applyFxOps(fx, m.ops); else fxPending.push(m.ops); return;
  }
}

function applyAvatars(b: AvatarBatch): void {
  applyAvatarOps(av!.a, b, post, log);
}

function disposeWorld(): void {
  if (!world || !renderer) return;
  world.w.dispose();
  world = undefined;
  renderer.textures.evict(0);
  // the sky set the clear colour, fog and sun for its world: back to the renderer's own
  if (defaultLighting) Object.assign(renderer.lighting, structuredClone(defaultLighting));
}

/** A frame message: with 'raf' pacing the newest camera for the next vblank, else drawn now. */
function onFrame(m: Extract<ToWorker, { type: 'frame' }>): void {
  if (pace === 'raf') {
    latest = { seq: m.seq, cam: m.cam, sentAt: m.sentAt, plates: m.plates, drawn: false };
    // the late latch was waiting for this camera: draw now
    latch.camera();
    return;
  }
  frame(m.seq, m.cam, m.sentAt, m.plates, true);
}

function frame(seq: number, cam: CameraState, sentAt: number, plateAnchors: number[] | undefined, fresh: boolean): void {
  if (!renderer || !canvas) return;
  const t0 = performance.now();
  world?.w.update(cam.pos);
  const ta = performance.now();
  const dt = lastFrameAt ? Math.min(0.25, (t0 - lastFrameAt) / 1000) : 0;
  lastFrameAt = t0;
  // step 3b: which doors and booths are drawn, their clips from the views' states
  ob?.objects.update(dt, cam.pos);
  // step 3a: the avatars' speeds, animation LOD and poses for this frame (the page placed them); with the doors and FX
  // these are the `worker.entities` part
  if (av) av.a.update(dt, cam.pos, cameraMatrices(cam, canvas.width, canvas.height, settings.settings.fovDeg, 10).viewProj);
  // step 3c: the combat effects advance (their anchors came with this frame's batch)
  fx?.renderer.update(dt);
  const t1 = performance.now();
  const st = renderer.render({ pos: [cam.pos[0], cam.pos[1], cam.pos[2]], yaw: cam.yaw, pitch: cam.pitch }, canvas);
  // step 3c: depth-test the page's nameplate anchors against what was just drawn (answered a frame or two later)
  if (plateAnchors?.length) {
    plates ??= { occ: new PlateOcclusion(renderer.device), version: 0 };
    const anchors: { id: number; pos: [number, number, number] }[] = [];
    for (let i = 0; i + 4 <= plateAnchors.length; i += 4) anchors.push({ id: plateAnchors[i], pos: [plateAnchors[i + 1], plateAnchors[i + 2], plateAnchors[i + 3]] });
    plates.occ.test(renderer.depthTexture, renderer.lastViewProj, anchors);
  }
  let t2 = performance.now();
  if (slow > 1) { const until = t2 + (t2 - t0) * (slow - 1); while (performance.now() < until) { /* the modelled slower core */ } t2 = performance.now(); }
  const chain = renderer.host!.chain;
  const report: FrameReport = {
    seq, cpuMs: t2 - t0, renderCpuMs: t2 - t1, updateMs: t1 - t0, lastGpuMs: renderer.lastGpuMs,
    parts: { ...renderer.lastParts, 'worker.update': ta - t0, 'worker.entities': t1 - ta, 'worker.frame': t2 - t0 }, passes: chain.stats.passes,
    chain: { ...chain.stats, passes: null }, sampleCount: chain.sampleCount, drawCalls: st.drawCalls, triangles: st.triangles,
    submittedAt: performance.timeOrigin + t2, sentAt, fresh,
  };
  // the world's and the avatars' numbers every 4th frame (stats() walks every sector)
  if (++reportEvery % 4 === 0) {
    if (world) report.world = { id: world.id, stats: world.w.stats(), readyTrace: world.w.readyTrace, night: !!world.w.sky?.night };
    if (av) report.avatars = { stats: av.a.stats, live: av.a.live() };
  }
  // what the doors and props layers drew, every 8th frame (the page's index answers info(), the props' checks)
  if (ob && reportEvery % 8 === 0) {
    const o = ob.objects, p = ob.props;
    report.objects = {
      drawn: o.stats.drawn, shown: o.drawnStates(),
      ...(o.failures.size !== ob.failures ? { failures: [...o.failures] } : {}),
      props: { stats: p.stats(), ...(p.version !== ob.propsVersion ? { shown: p.shownStates() } : {}) },
    };
    ob.failures = o.failures.size; ob.propsVersion = p.version;
  }
  // the combat effects' numbers, and the ones that finished (the page drops their anchors), every 8th frame
  if (fx && reportEvery % 8 === 0) report.fx = { stats: { ...fx.renderer.stats }, ...fxDone(fx) };
  if (pace === 'raf' && reportEvery % 8 === 0) report.latch = { ...latch.stats };
  // a new occlusion answer: the plates it hid
  if (plates && plates.occ.version !== plates.version) {
    plates.version = plates.occ.version;
    report.plates = { occluded: plates.occ.occludedIds(), last: { ...plates.occ.last } };
  }
  post({ type: 'frame', report });
}

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  // frames don't wait behind a slow message (a world opening); everything else keeps its order
  if (m.type === 'frame' && renderer) { try { onFrame(m); } catch (err) { post({ type: 'error', error: (err as Error).message, fatal: false }); } return; }
  // the avatars' calls and placements apply on arrival too (in order; before the avatars exist they wait for them)
  if (m.type === 'fx') { try { if (fx) applyFxOps(fx, m.ops); else fxPending.push(m.ops); } catch (err) { post({ type: 'error', error: 'fx: ' + (err as Error).message, fatal: false }); } return; }
  if (m.type === 'objects') { try { if (ob) applyObjectOps(ob, m.ops); else obPending.push(m.ops); } catch (err) { post({ type: 'error', error: 'objects: ' + (err as Error).message, fatal: false }); } return; }
  if (m.type === 'avatars') { try { if (av) applyAvatars(m); else avPending.push(m); } catch (err) { post({ type: 'error', error: 'avatars: ' + (err as Error).message, fatal: false }); } return; }
  chain = chain.then(() => handle(m)).catch((err) => post({ type: 'error', error: `${m.type}: ${(err as Error).message}`, fatal: m.type === 'init' }));
};
