/**
 * The render backend (docs/RENDER-WORKER.md, step 1): everything the game page asks of the GPU side each frame goes
 * through this seam, so the same page can run the renderer on the main thread (`LocalBackend`, today's objects) or,
 * from step 2, in a dedicated worker with an OffscreenCanvas. Step 1 changes nothing: `LocalBackend` makes the same
 * calls in the same order the page made directly.
 */
import type { Camera } from './math';
import type { Renderer } from './renderer';
import type { SettingsStore } from './settings';
import type { World } from '../world/world';
import type { WorldObjectsApi } from '../world/objects';
import type { PlateOcclusion } from '../game/occlusion';

/** CPU ms of each part of the last frame (the perf run's frameParts). */
export interface BackendFrameParts { objects: number; streaming: number; combat: number; render: number; occlusion: number }

export interface BackendFrameInput {
  cam: Camera;
  now: number;
  dt: number;
  /** Game-side work that runs between the world's streaming and the render (combat: FX anchors, placements). */
  beforeRender?: () => void;
  /** Nameplate anchors to depth-test against this frame (null: none this frame). */
  plates?: () => { id: number; pos: [number, number, number] }[] | null;
}

export interface RenderBackend {
  readonly kind: 'main' | 'worker';
  readonly settings: SettingsStore;
  /** The unjittered view-projection the nameplates, picking and combat UI project with. */
  viewProj(): Float32Array | null;
  /** One frame: doors and booths, world streaming, `beforeRender`, the render, the nameplate occlusion test. */
  frame(input: BackendFrameInput, parts: BackendFrameParts): void;
  /** The last frame's GPU ms (timestamp queries), CPU ms per drawable, per-pass GPU ms (perf harness). */
  readonly lastGpuMs: number | null;
  readonly lastParts: Record<string, number>;
  readonly passes: Record<string, number> | null;
  /** CPU ms of the last `render` call. */
  readonly lastRenderCpuMs: number;
  /** Resolves when the GPU has finished the frames submitted so far. */
  idle(): Promise<void>;
}

/** The page's current world-side objects (they come and go with worlds; the backend reads them each frame). */
export interface LocalScene {
  world(): World | undefined;
  objects(): WorldObjectsApi | undefined;
  occlusion(): PlateOcclusion | undefined;
  /** Nameplate occlusion on (the page's setPlateOcclusion). */
  occlude(): boolean;
}

/** Today's path: the renderer and the world's objects on the main thread. */
export class LocalBackend implements RenderBackend {
  readonly kind = 'main' as const;
  lastRenderCpuMs = 0;

  constructor(readonly renderer: Renderer, private canvas: HTMLCanvasElement, private scene: LocalScene) {}

  get settings(): SettingsStore { return this.renderer.settings; }
  get lastGpuMs(): number | null { return this.renderer.lastGpuMs; }
  get lastParts(): Record<string, number> { return this.renderer.lastParts; }
  get passes(): Record<string, number> | null { return this.renderer.host?.chain.stats.passes ?? null; }

  viewProj(): Float32Array | null { return this.renderer.lastViewProj ?? null; }

  frame(i: BackendFrameInput, parts: BackendFrameParts): void {
    let t = performance.now(), u: number;
    this.scene.objects()?.update(i.dt, i.cam.pos);
    u = performance.now(); parts.objects = u - t; t = u;
    this.scene.world()?.update(i.cam.pos);
    u = performance.now(); parts.streaming = u - t; t = u;
    i.beforeRender?.();
    u = performance.now(); parts.combat = u - t; t = u;
    this.lastRenderCpuMs = this.renderer.render(i.cam, this.canvas).cpuMs;
    u = performance.now(); parts.render = u - t; t = u;
    // Depth-test the nameplate anchors against what was just drawn; the answer is used a frame or two later.
    const occ = this.scene.occlusion();
    const plates = occ && this.scene.occlude() ? i.plates?.() : null;
    if (occ && plates) occ.test(this.renderer.depthTexture, this.renderer.lastViewProj, plates);
    parts.occlusion = performance.now() - t;
  }

  idle(): Promise<void> { return this.renderer.device.queue.onSubmittedWorkDone(); }
}

/**
 * Can this browser run the renderer in a worker? `transferControlToOffscreen` on the page, and a probe worker that
 * gets a WebGPU device and configures an OffscreenCanvas's `webgpu` context (docs/RENDER-WORKER.md, "Browser
 * support"). Resolves with the reason when it can't. Safe to call anywhere; the probe worker is closed after.
 */
export async function renderWorkerSupport(timeoutMs = 5000): Promise<{ ok: boolean; reason: string }> {
  if (typeof HTMLCanvasElement === 'undefined' || !('transferControlToOffscreen' in HTMLCanvasElement.prototype)) return { ok: false, reason: 'no transferControlToOffscreen' };
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return { ok: false, reason: 'no Worker / OffscreenCanvas' };
  const src = `onmessage = async () => {
    try {
      if (!self.navigator.gpu) return postMessage({ ok: false, reason: 'no navigator.gpu in workers' });
      const a = await self.navigator.gpu.requestAdapter();
      if (!a) return postMessage({ ok: false, reason: 'no adapter in a worker' });
      const d = await a.requestDevice();
      const c = new OffscreenCanvas(4, 4).getContext('webgpu');
      if (!c) return postMessage({ ok: false, reason: "no OffscreenCanvas 'webgpu' context" });
      c.configure({ device: d, format: self.navigator.gpu.getPreferredCanvasFormat(), alphaMode: 'opaque' });
      d.destroy();
      postMessage({ ok: true, reason: 'ok' });
    } catch (e) { postMessage({ ok: false, reason: String(e && e.message || e) }); }
  };`;
  const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
  const w = new Worker(url);
  try {
    return await new Promise((ok) => {
      const timer = setTimeout(() => ok({ ok: false, reason: 'probe timed out' }), timeoutMs);
      w.onmessage = (e) => { clearTimeout(timer); ok(e.data); };
      w.onerror = (e) => { clearTimeout(timer); ok({ ok: false, reason: 'probe worker failed: ' + (e.message || 'error') }); };
      w.postMessage(0);
    });
  } finally { w.terminate(); URL.revokeObjectURL(url); }
}
