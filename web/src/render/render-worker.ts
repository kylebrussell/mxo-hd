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
import type { CameraState, FromWorker, FrameReport, ToWorker } from './worker-protocol';

const post = (m: FromWorker) => (self as unknown as Worker).postMessage(m);
const log = (text: string) => post({ type: 'log', text });

let renderer: Renderer | undefined;
let canvas: OffscreenCanvas | undefined;
const settings = new SettingsStore(undefined);
let install: { fs: InstallFS; store: AssetStore; executor: Promise<Executor | undefined> } | undefined;
let world: { id: number; w: World } | undefined;
let defaultLighting: Renderer['lighting'] | undefined;
let reportWorldEvery = 0;
/**
 * docs/RENDER-WORKER.md "Measuring": the laptop model for this thread. CDP's CPU throttling reaches pages only ("only
 * supported for pages, not workers"), so `&workerslow=N` makes each frame take N times its CPU time here by waiting
 * out the rest, as an N-times slower core would.
 */
let slow = 1;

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
      settings.set(sanitize(m.settings), false);
      renderer = await Renderer.create(canvas, { settings, bc: m.bc, offscreenHost: true });
      (renderer.host!.sizer as FixedSizer).setSize(m.size[0], m.size[1]);
      renderer.device.lost.then((i) => post({ type: 'error', error: 'WebGPU device lost: ' + i.message, fatal: true }));
      defaultLighting = structuredClone(renderer.lighting);
      post({ type: 'ready', supportsBC: renderer.supportsBC, adapter: renderer.adapter });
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
    case 'frame': frame(m.seq, m.cam, m.sentAt); return;
    case 'idle': await renderer?.device.queue.onSubmittedWorkDone(); post({ type: 'idleDone', rid: m.rid }); return;
  }
}

function disposeWorld(): void {
  if (!world || !renderer) return;
  world.w.dispose();
  world = undefined;
  renderer.textures.evict(0);
  // the sky set the clear colour, fog and sun for its world: back to the renderer's own
  if (defaultLighting) Object.assign(renderer.lighting, structuredClone(defaultLighting));
}

function frame(seq: number, cam: CameraState, sentAt: number): void {
  if (!renderer || !canvas) return;
  const t0 = performance.now();
  world?.w.update(cam.pos);
  const t1 = performance.now();
  const st = renderer.render({ pos: [cam.pos[0], cam.pos[1], cam.pos[2]], yaw: cam.yaw, pitch: cam.pitch }, canvas);
  let t2 = performance.now();
  if (slow > 1) { const until = t2 + (t2 - t0) * (slow - 1); while (performance.now() < until) { /* the modelled slower core */ } t2 = performance.now(); }
  const chain = renderer.host!.chain;
  const report: FrameReport = {
    seq, cpuMs: t2 - t0, renderCpuMs: t2 - t1, updateMs: t1 - t0, lastGpuMs: renderer.lastGpuMs,
    parts: { ...renderer.lastParts, 'worker.update': t1 - t0, 'worker.frame': t2 - t0 }, passes: chain.stats.passes,
    chain: { ...chain.stats, passes: null }, sampleCount: chain.sampleCount, drawCalls: st.drawCalls, triangles: st.triangles,
    submittedAt: performance.timeOrigin + t2, sentAt,
  };
  // the world's numbers every 4th frame (stats() walks every sector)
  if (world && ++reportWorldEvery % 4 === 0) report.world = { id: world.id, stats: world.w.stats(), readyTrace: world.w.readyTrace, night: !!world.w.sky?.night };
  post({ type: 'frame', report });
}

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  // frames don't wait behind a slow message (a world opening); everything else keeps its order
  if (m.type === 'frame' && renderer) { try { frame(m.seq, m.cam, m.sentAt); } catch (err) { post({ type: 'error', error: (err as Error).message, fatal: false }); } return; }
  chain = chain.then(() => handle(m)).catch((err) => post({ type: 'error', error: `${m.type}: ${(err as Error).message}`, fatal: m.type === 'init' }));
};
