/**
 * docs/RENDER-WORKER.md, step 2: the page's side of the render worker. `WorkerBackend` hands the canvas to the worker
 * (render-worker.ts), sends it one frame message per page frame (the newest replaces one the worker hasn't taken yet,
 * so at most one is in flight), mirrors the settings and the output size, and keeps the worker's last frame report
 * for the perf numbers. `WorldProxy` stands in for the World the page used to hold: the world lives in the worker.
 */
import type { BackendFrameInput, BackendFrameParts, RenderBackend } from './backend';
import type { SettingsStore } from './settings';
import { CanvasSizer } from './post/view';
import { cameraMatrices } from './post/frame';
import type { ChainStats } from './post/chain';
import type { AdapterFacts } from './gpu-class';
import type { InstallSource } from '../workers/protocol';
import type { Quality } from '../world/quality';
import type { WorldStats } from '../world/world';
import type { FramePace, FrameReport, FromWorker, ToWorker, WorldOpen } from './worker-protocol';
import type { AssetStore } from '../assets';
import { AvatarsRemote } from '../game/avatars-remote';
import { ObjectsRemote, PropsRemote } from '../world/objects-remote';
import { FxRemote } from './fx-remote';
import type { PlateOcclusionApi } from '../game/occlusion';

/** Step 3c: the nameplate occlusion answers the worker sends (its depth test of the anchors each frame carries). */
export class OcclusionRemote implements PlateOcclusionApi {
  last = { tested: 0, occluded: 0, at: 0, ms: 0 };
  private hidden = new Set<number>();
  occluded(id: number): boolean { return this.hidden.has(id); }
  /** @internal the worker's report */
  apply(r: { occluded: number[]; last: OcclusionRemote['last'] }): void { this.hidden = new Set(r.occluded); this.last = { ...r.last, at: performance.now() }; }
}

const EMPTY_STATS: WorldStats = {
  sectors: 0, resident: { ext: [0, 0, 0], int: 0, slod: 0 }, pending: 1, queued: 0, running: 0, triangles: 0, drawCalls: 0,
  gpuBytes: 0, bufferBytes: 0, textureBytes: 0, textures: 0, built: 0, cached: 0, buildMsAvg: 0,
  latency: { p50: 0, p95: 0, max: 0, n: 0 }, uploadMsLastFrame: 0, updateMs: 0, nearMissing: 0,
};

/** The page's handle on a world in the render worker: what play.ts and the perf harness use of World. */
export class WorldProxy {
  private _stats: WorldStats = { ...EMPTY_STATS };
  readyTrace: unknown = null;
  /** The sky's state the page reads (night for the HUD); the sky itself is in the worker. */
  readonly sky = { night: false, state: null as null, update(): void {} };
  readonly far = null;
  readonly culler = null;
  readonly landmarks = {};
  private flags: { useBundles?: boolean; useRing?: boolean; occlusion?: boolean } = {};
  disposed = false;

  constructor(readonly id: number, private b: WorkerBackend) {}

  get useBundles() { return this.flags.useBundles ?? true; }
  set useBundles(v: boolean) { this.flags.useBundles = v; this.b.post({ type: 'worldFlags', id: this.id, useBundles: v }); }
  get useRing() { return this.flags.useRing ?? true; }
  set useRing(v: boolean) { this.flags.useRing = v; this.b.post({ type: 'worldFlags', id: this.id, useRing: v }); }
  get occlusion() { return this.flags.occlusion ?? true; }
  set occlusion(v: boolean) { this.flags.occlusion = v; this.b.post({ type: 'worldFlags', id: this.id, occlusion: v }); }

  /** The worker streams with the camera of every frame message: nothing to do here. */
  update(_pos?: ArrayLike<number>): void {}
  stats(): WorldStats { return this._stats; }
  setQuality(q: string | Partial<Quality>): void { this.b.post({ type: 'setQuality', id: this.id, quality: q }); }
  ready(pos: ArrayLike<number>, timeoutMs = 20000, radius = Infinity): Promise<boolean> {
    return this.b.call<{ ok: boolean; readyTrace: unknown }>((rid) => ({ type: 'ready', id: this.id, rid, pos: [pos[0], pos[1], pos[2]], timeoutMs, radius }))
      .then((r) => { this.readyTrace = r.readyTrace; return r.ok; });
  }
  dispose(): void { if (this.disposed) return; this.disposed = true; this.b.post({ type: 'disposeWorld', id: this.id }); }
  /** @internal the worker's report */
  apply(w: NonNullable<FrameReport['world']>): void { this._stats = w.stats; this.readyTrace ??= w.readyTrace; this.sky.night = w.night; }
}

export class WorkerBackend implements RenderBackend {
  readonly kind = 'worker' as const;
  lastGpuMs: number | null = null;
  lastParts: Record<string, number> = {};
  passes: Record<string, number> | null = null;
  lastRenderCpuMs = 0;
  /** The worker's last frame report (perf harness, HUD readout). */
  report: FrameReport | null = null;
  /** For the settings panel's overlay (the post chain is in the worker). */
  readonly chain: { stats: ChainStats; sampleCount: number } = {
    stats: { renderWidth: 0, renderHeight: 0, outputWidth: 0, outputHeight: 0, scale: 1, gpuMs: null, passes: null, aa: 'off', sampleCount: 1 }, sampleCount: 1,
  };
  supportsBC = false;
  adapter: AdapterFacts | null = null;
  /** Called with each frame the worker submitted (the perf window's presented frames). */
  onPresented?: (r: FrameReport) => void;
  /** Errors and log lines from the worker. */
  onLog: (s: string) => void = () => {};
  private seq = 0;
  /** What drives the worker's frames (its answer to init: 'raf' unless asked otherwise or unavailable). */
  pace: FramePace = 'message';
  /** The late latch in ms ('raf' pacing; 0: off), and the worker's last count of how it went. */
  latch = 0;
  latchStats: FrameReport['latch'] | null = null;
  private inFlight = false;
  private pending: Extract<ToWorker, { type: 'frame' }> | null = null;
  private rid = 0;
  private calls = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>();
  /** Set when the worker crashes or loses its device, so a later call rejects at once. */
  private dead: Error | null = null;
  private worldId = 0;
  private worlds = new Map<number, { proxy: WorldProxy; opened: (ok: boolean, err?: string) => void }>();
  private vp: Float32Array | null = null;
  private size: [number, number] = [0, 0];
  private readyP: Promise<void>;
  /** Step 3a: the page's handle on the avatars the worker draws. */
  private remote: AvatarsRemote | null = null;
  /** Step 3b: the page's index of the doors, booths and props the worker draws. */
  private objectsRemote: ObjectsRemote | null = null;
  /** Step 3c: the combat FX the worker draws, and its nameplate occlusion answers. */
  private fxRemote: FxRemote | null = null;
  readonly occlusion = new OcclusionRemote();
  /** Whether the nameplate anchors go with each frame for the worker's depth test (play.ts: &plates=all turns it off). */
  occlude: () => boolean = () => true;

  /** @internal (tests): a backend over any worker-like port and size source */
  static attach(worker: Pick<Worker, 'postMessage' | 'onmessage' | 'onerror'>, sizer: Pick<CanvasSizer, 'peek' | 'maxPixels'>, settings: SettingsStore): WorkerBackend {
    return new WorkerBackend(worker as Worker, sizer, settings);
  }

  private constructor(private worker: Worker, private sizer: Pick<CanvasSizer, 'peek' | 'maxPixels'>, readonly settings: SettingsStore) {
    let ready!: () => void, fail!: (e: Error) => void;
    this.readyP = new Promise<void>((ok, no) => { ready = ok; fail = no; });
    const die = (message?: string) => { const err = new Error('render worker failed: ' + (message || 'error')); fail(err); this.failAll(err); this.onLog('render worker error: ' + message); };
    worker.onmessage = (e: MessageEvent<FromWorker>) => this.receive(e.data, ready, fail);
    worker.onerror = (e) => die(e.message);
    worker.onmessageerror = () => die('error');
    settings.subscribe((s) => this.post({ type: 'settings', settings: s }));
  }

  /**
   * Transfers the canvas to a new render worker and waits for its device. After this the page can't draw into the
   * canvas or resize it any more (the backing size goes to the worker); a failure leaves the canvas transferred, so the
   * caller reloads with the main-thread path.
   */
  static async start(canvas: HTMLCanvasElement, settings: SettingsStore, o: { bc: boolean; log: (s: string) => void; timeoutMs?: number; slow?: number; pace?: FramePace; latch?: number }): Promise<WorkerBackend> {
    const sizer = new CanvasSizer(canvas);
    sizer.maxPixels = settings.settings.maxPixels;
    const size = sizer.peek();
    const off = canvas.transferControlToOffscreen();
    const worker = new Worker(new URL('./render-worker.ts', import.meta.url), { type: 'module', name: 'mxo-render' });
    const b = new WorkerBackend(worker, sizer, settings);
    b.onLog = o.log;
    b.size = size;
    worker.postMessage({ type: 'init', canvas: off, settings: settings.settings, bc: o.bc, size, slow: o.slow, pace: o.pace, latch: o.latch } satisfies ToWorker, [off]);
    let timer = 0;
    await Promise.race([b.readyP, new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('render worker: no device in time')), o.timeoutMs ?? 15000) as unknown as number; })])
      .finally(() => clearTimeout(timer));
    return b;
  }

  post(m: ToWorker): void { this.worker.postMessage(m); }

  /** @internal a request with an answer */
  call<T>(make: (rid: number) => ToWorker): Promise<T> {
    if (this.dead) return Promise.reject(this.dead);
    const rid = ++this.rid;
    return new Promise<T>((ok, no) => { this.calls.set(rid, { ok, no }); this.post(make(rid)); });
  }

  /** Reject every unanswered call and any world still opening. Later calls reject with the same error. */
  private failAll(err: Error): void {
    this.dead = err;
    for (const c of this.calls.values()) c.no(err);
    this.calls.clear();
    for (const w of this.worlds.values()) w.opened(false, err.message);
  }

  private receive(m: FromWorker, ready: () => void, fail: (e: Error) => void): void {
    switch (m.type) {
      case 'ready': this.supportsBC = m.supportsBC; this.adapter = m.adapter; this.pace = m.pace; this.latch = m.latch; ready(); return;
      case 'installed': return;
      case 'worldOpened': this.worlds.get(m.id)?.opened(true); return;
      case 'worldFailed': this.worlds.get(m.id)?.opened(false, m.error); return;
      case 'readyDone': { const f = this.calls.get(m.rid); this.calls.delete(m.rid); f?.ok({ ok: m.ok, readyTrace: m.readyTrace }); return; }
      case 'idleDone': case 'reply': { const f = this.calls.get(m.rid); this.calls.delete(m.rid); f?.ok(undefined); return; }
      case 'avatarFacts': case 'avatarPlayed': case 'avatarEvent': case 'avatarClipEnd': this.remote?.receive(m); return;
      case 'log': this.onLog(m.text); return;
      case 'error': this.onLog(`render worker: ${m.error}`); if (m.fatal) { const err = new Error(m.error); fail(err); this.failAll(err); } return;
      case 'frame': {
        const r = m.report;
        this.report = r;
        this.lastGpuMs = r.lastGpuMs; this.lastParts = r.parts; this.passes = r.passes; this.lastRenderCpuMs = r.cpuMs;
        this.chain.stats = { ...r.chain, passes: r.passes }; this.chain.sampleCount = r.sampleCount;
        if (r.world) this.worlds.get(r.world.id)?.proxy.apply(r.world);
        if (r.avatars) this.remote?.report(r.avatars);
        if (r.objects) this.objectsRemote?.report(r.objects);
        if (r.fx) this.fxRemote?.report(r.fx);
        if (r.latch) this.latchStats = r.latch;
        if (r.plates) this.occlusion.apply(r.plates);
        this.onPresented?.(r);
        if (this.pace === 'message') {
          this.inFlight = false;
          if (this.pending) { const p = this.pending; this.pending = null; this.inFlight = true; this.post(p); }
        }
        return;
      }
    }
  }

  /** The install the worker reads (its own reader and asset workers, opened with the same functions as the page's). */
  setInstall(source: InstallSource, o: { workers?: number; derived?: string; urgentBelow?: number } = {}): void {
    this.post({ type: 'install', source, ...o });
  }

  /** Opens a world in the worker; resolves when it's created there (as World.create did). */
  openWorld(world: WorldOpen): Promise<WorldProxy> {
    const id = ++this.worldId;
    const proxy = new WorldProxy(id, this);
    return new Promise<WorldProxy>((ok, no) => {
      this.worlds.set(id, { proxy, opened: (good, err) => (good ? ok(proxy) : no(new Error(err ?? 'world failed'))) });
      this.post({ type: 'openWorld', id, world });
    });
  }

  /**
   * Step 3a: the avatars, drawn in the worker (after setInstall: the worker loads the models from its own install).
   * A new call replaces the previous set, as a new `Avatars` did on the page.
   */
  avatars(store: AssetStore): AvatarsRemote {
    this.post({ type: 'avatarsInit' });
    const r = new AvatarsRemote(store,
      (b) => this.worker.postMessage({ type: 'avatars', ...b } satisfies ToWorker, [b.places.buffer]),
      () => this.call<void>((rid) => ({ type: 'avatarsSettled', rid })));
    this.remote = r;
    return r;
  }

  /**
   * Step 3b: doors, booths and props, drawn in the worker; the page keeps the index (statics, views, door states, the
   * nav gate) and the props' picks and use handlers. A new call replaces the previous layers.
   */
  objects(store: AssetStore): { objects: ObjectsRemote; props: PropsRemote } {
    this.post({ type: 'objectsInit' });
    const objects = new ObjectsRemote(store, (ops) => this.post({ type: 'objects', ops }));
    const props = new PropsRemote(objects);
    this.objectsRemote = objects;
    return { objects, props };
  }

  /** Step 3c: combat FX, drawn in the worker (combat calls these as it called FxRenderer). A new call replaces the last. */
  fx(): FxRemote {
    this.post({ type: 'fxInit' });
    const r = new FxRemote((ops) => this.post({ type: 'fx', ops }));
    this.fxRemote = r;
    return r;
  }

  /** The asset workers' hold (docs/PERF.md "Laptop load"): only jobs below this priority start. */
  hold(above: number): void { this.post({ type: 'hold', above }); }

  viewProj(): Float32Array | null { return this.vp; }

  frame(i: BackendFrameInput, parts: BackendFrameParts): void {
    parts.objects = 0; parts.streaming = 0; parts.occlusion = 0;
    let t = performance.now();
    i.beforeRender?.();
    let u = performance.now(); parts.combat = u - t; t = u;
    // the output size, measured here (the page's ResizeObserver) and sent when it changes
    this.sizer.maxPixels = this.settings.settings.maxPixels;
    const size = this.sizer.peek();
    if (size[0] !== this.size[0] || size[1] !== this.size[1]) { this.size = size; this.post({ type: 'size', size }); }
    // the matrices the worker renders with, for the nameplates and picking on this side (no round trip)
    this.vp = cameraMatrices(i.cam, size[0], size[1], this.settings.settings.fovDeg, 10).viewProj;
    const msg: Extract<ToWorker, { type: 'frame' }> = {
      type: 'frame', seq: ++this.seq, cam: { pos: [i.cam.pos[0], i.cam.pos[1], i.cam.pos[2]], yaw: i.cam.yaw, pitch: i.cam.pitch },
      sentAt: performance.timeOrigin + performance.now(),
    };
    // step 3c: this frame's nameplate anchors, for the worker's depth test after it draws
    const pl = this.occlude() ? i.plates?.() : null;
    if (pl?.length) { const a: number[] = []; for (const p of pl) a.push(p.id, p.pos[0], p.pos[1], p.pos[2]); msg.plates = a; }
    // 'raf': the worker draws on its own clock with the newest camera it has; every frame's camera goes at once
    if (this.pace === 'raf') this.post(msg);
    else if (this.inFlight) this.pending = msg; // the worker is behind: draw the newest camera next, not every one
    else { this.inFlight = true; this.post(msg); }
    u = performance.now(); parts.render = u - t;
  }

  idle(): Promise<void> { return this.call<void>((rid) => ({ type: 'idle', rid })); }
}
