/**
 * The 3D character in the Status and Inventory windows. The original draws your own character where Status_Base.uia
 * has `StatusBase_CharacterRenderPlaceholder` (192 x 258) and in Inventory.uia's paper doll
 * (`Inventory_PaperDoll_Background`, 107 x 179, behind the worn-slot buttons). This draws the Stage 3 character of your
 * own avatar there: the same CharacterModel the world draws (so its RSI and equipment follow the server's own-view
 * RSIDescription, src/ui/items/mount.ts), idling, in a small canvas per widget.
 *
 * Cheap by design:
 * - it renders only while one of those widgets is on screen (checked a few times a second otherwise);
 * - at the widget's CSS size (not device pixels), at most 30 frames a second, no MSAA and no post chain;
 * - it uses its own CharacterRenderer on the shared GPUDevice (textures are uploaded once, when the window first opens;
 *   they and the buffers are released after the windows have been closed for 10 s).
 *
 *   const preview = new CharacterPreview(device, { model: () => avatars.character(SELF)?.model, decodeBC });
 *   preview.dispose();
 */
import { Character } from '../character/character';
import type { CharacterModel } from '../character/library';
import { CharacterRenderer } from '../render/skinned';
import { mul4, perspectiveReversedLH, viewLH, type Camera } from '../render/math';

/** The layout widgets the original draws the character in. */
export const PREVIEW_WIDGETS = ['StatusBase_CharacterRenderPlaceholder', 'Inventory_PaperDoll_Background'] as const;
export const STATUS_PREVIEW_WIDGET = 'StatusBase_CharacterRenderPlaceholder';
/**
 * Status_Base.uia character render (`client.dll 0x620f234c..0x620f23b9`, `0x620f16c0`, `0x620f18b0`): starts turned
 * in side profile (`yaw = pi/2`, `0x3fc90fdb`) and slowly spins (`RSI_Idle_Spin`). Here the character stands facing
 * the camera for Portrait and Inventory, while Status orbits its camera around the full-body centre.
 */
export const STATUS_INITIAL_SPIN = Math.PI / 2;
export const STATUS_SPIN_SPEED = 0.45;

/**
 * The player window's portrait (Player.uia `Player_Image_Portrait`, 37 x 36, no image of its own). client.dll draws
 * your own character's face there, live: the player view (constructor 0x620ea340, portrait member +0xc0) loads the
 * character library (0x3a00020e, resource/characters/RSI/library.rsia) and the "base" animation, turns the character
 * to face the camera (yaw pi, 0x620e8ef4 `0x40490fdb`), and each frame 0x620e8f60 renders it into the widget's rect
 * (0x62008ca0, a 20 degree field of view, `push 0x41a00000`). The camera stands at the console variables
 * PlayerFaceCamY = 72 and PlayerFaceCamZ = -80 (static initialisers 0x627c903e / 0x627c906e) from the character's
 * origin, which is the server position: 95 above the floor (./avatars.ts POSITION_ABOVE_FLOOR). Here the character
 * stands on y = 0, so the camera is at (0, 95 + 72, -80), level, looking at the face: a 20 degree view 80 away is
 * 28 units tall, about a head.
 */
export const PORTRAIT_WIDGET = 'Player_Image_Portrait';
export const PORTRAIT = { camY: 72, camZ: -80, fovDeg: 20, originAboveFeet: 95 } as const;
/**
 * The portrait's frame (0x62008ca0 with its clear flag, which 0x620e8f60 passes as 1): the widget's rect is cleared to
 * the D3D colour 0x00305090 (bytes 90 50 30 00 at 0x62008d28..0x62008d33, Clear flags 0xf), RGB (48, 80, 144), and the
 * character is drawn in that rect inset by 2 on each side (0x62008d3d..0x62008d54: x + 2, y + 2, w - 4, h - 4).
 * Sizes are Player.uia's (the widget is 37 x 36); the inset scales with the drawn size.
 */
export const PORTRAIT_FRAME = { background: [0x30, 0x50, 0x90] as const, inset: 2, width: 37 } as const;
/** The portrait's inner viewport in a canvas of `cw` x `ch` pixels. Pure, for tests. */
export function portraitViewport(cw: number, ch: number): { x: number; y: number; w: number; h: number } {
  const i = Math.max(1, Math.round((PORTRAIT_FRAME.inset * cw) / PORTRAIT_FRAME.width));
  return { x: i, y: i, w: Math.max(1, cw - 2 * i), h: Math.max(1, ch - 2 * i) };
}
const PORTRAIT_CLEAR = [...PORTRAIT_FRAME.background.map((v) => v / 255), 1];
/** The portrait camera, in the preview's frame (feet on y = 0, facing the camera). Pure, for tests. */
export function portraitCamera(): Camera {
  return { pos: [0, PORTRAIT.originAboveFeet + PORTRAIT.camY, PORTRAIT.camZ], yaw: 0, pitch: 0 };
}
const PORTRAIT_FOV = (PORTRAIT.fovDeg * Math.PI) / 180;
/** Frames a second while only the portrait shows (it is always on screen; the windows' preview keeps `fps`). */
export const PORTRAIT_FPS = 10;

const ALL_WIDGETS: readonly string[] = [...PREVIEW_WIDGETS, PORTRAIT_WIDGET];
const WIDGET_NAME_SET = new Set<string>(ALL_WIDGETS);
const WIDGET_SELECTOR = ALL_WIDGETS.map((n) => `[data-name="${n}"]`).join(',');

/**
 * Next sleep duration (ms) for a preview cadence: > 0 sleeps with `setTimeout` instead of polling at 60 Hz on
 * `requestAnimationFrame`, 0 schedules the next animation frame (when the target cadence is >= 50 fps or overdue).
 * Pure, for tests.
 */
export function previewNextWaitMs(fps: number, elapsedMs: number): number {
  const wait = 1000 / Math.max(1, fps) - elapsedMs;
  return wait > 20 ? Math.max(1, Math.round(wait)) : 0;
}

/**
 * True when any MutationRecord adds a preview widget element (or a subtree containing one), ignoring the
 * `canvas.mxo-char-preview` elements this class inserts itself. Pure, for tests.
 */
export function mutationAddsPreviewWidget(records: readonly { addedNodes: ArrayLike<Node> }[]): boolean {
  for (let i = 0; i < records.length; i++) {
    const added = records[i].addedNodes;
    for (let j = 0; j < added.length; j++) {
      const n = added[j];
      if (n.nodeType !== 1) continue;
      const el = n as HTMLElement;
      if (el.classList?.contains('mxo-char-preview')) continue;
      if (el.dataset?.name && WIDGET_NAME_SET.has(el.dataset.name)) return true;
      if (el.childElementCount > 0 && el.querySelector?.(WIDGET_SELECTOR)) return true;
    }
  }
  return false;
}

export interface PreviewOptions {
  /** Your avatar's current model (undefined while it loads). */
  model(): CharacterModel | undefined;
  decodeBC?: (f: 1 | 2 | 3, d: Uint8Array, w: number, h: number) => Uint8Array;
  /** Where to look for the widgets (default: document). */
  root?: ParentNode;
  /** Largest canvas side in pixels (default 256). */
  maxSide?: number;
  fps?: number;
  /** Cache DOM lookups via MutationObserver and sleep between cadence frames (docs/PERF.md round 19; `&previewpoll=0` disables). */
  fastPoll?: boolean;
}

interface Target { widget: HTMLElement; canvas: HTMLCanvasElement; ctx: GPUCanvasContext; depth: GPUTexture | null; frames: number }
interface VisibleWidget { el: HTMLElement; width: number; height: number }

/**
 * Camera framing for a model standing on the origin and facing the camera: the whole body with a small margin, for a
 * canvas of the given aspect (width / height). Pure, for tests.
 */
export function frameModel(min: readonly number[], max: readonly number[], aspect: number, fovY = 0.5, margin = 1.08): Camera {
  const h = Math.max(1, max[1] - min[1]);
  const w = Math.max(1, max[0] - min[0], max[2] - min[2]);
  const t = Math.tan(fovY / 2);
  const d = Math.max((h / 2) * margin / t, (w / 2) * margin / (t * aspect)) + w / 2;
  return { pos: [0, h / 2, -d], yaw: 0, pitch: 0 };
}

/**
 * Full-body camera for StatusBase_CharacterRenderPlaceholder: same distance and centre height as `frameModel`,
 * orbiting by `spin` radians around `(0, h/2, 0)` so the character turns smoothly like stock `RSI_Idle_Spin`
 * (`client.dll 0x620f234c`, initial `yaw = pi/2`) without disturbing Portrait or Inventory. Pure, for tests.
 */
export function statusCamera(min: readonly number[], max: readonly number[], aspect: number, spin = STATUS_INITIAL_SPIN, fovY = 0.5, margin = 1.08): Camera {
  const base = frameModel(min, max, aspect, fovY, margin);
  const d = -base.pos[2];
  return { pos: [Math.sin(spin) * d, base.pos[1], -Math.cos(spin) * d], yaw: -spin, pitch: 0 };
}

export class CharacterPreview {
  readonly stats = { frames: 0, canvases: 0, model: null as string | null, rendering: false, lastMs: 0, released: 0, ticks: 0, scans: 0 };
  private renderer: CharacterRenderer;
  private character: Character | null = null;
  private model: CharacterModel | null = null;
  private targets = new Map<HTMLElement, Target>();
  private format: GPUTextureFormat;
  private raf = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private last = 0;
  private hiddenSince = 0;
  private statusSpin = STATUS_INITIAL_SPIN;
  private disposed = false;
  /** Cached preview widget elements; invalidated on relevant DOM childList mutations or detachment (docs/PERF.md round 19). */
  private _fastPoll: boolean;
  private candidates: HTMLElement[] | null = null;
  private candidatesDirty = true;
  private observer: MutationObserver | null = null;
  /** A pending read of one pixel of a preview canvas (for checks: samplePortrait / sampleTarget). */
  private probe: { widget: string; x: number; y: number; resolve: (v: number[] | null) => void } | null = null;

  constructor(readonly device: GPUDevice, private o: PreviewOptions) {
    this._fastPoll = o.fastPoll ?? true;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.renderer = new CharacterRenderer(device, this.format, { depthFormat: 'depth32float', depthCompare: 'greater', decodeBC: o.decodeBC, cullBackFaces: true, sampleCount: 1 });
    this.renderer.sun = [0.3, 0.6, -0.75];
    this.ensureObserver();
    this.schedule(0);
  }

  /** Enable/disable cached widget discovery and cadence-aware timers (`&previewpoll=0` A/B). */
  get fastPoll(): boolean { return this._fastPoll; }
  set fastPoll(v: boolean) {
    if (this._fastPoll === v) return;
    this._fastPoll = v;
    this.candidatesDirty = true;
    if (v) this.ensureObserver();
    else { this.observer?.disconnect(); this.observer = null; this.candidates = null; }
  }

  private ensureObserver() {
    if (this.observer || !this._fastPoll || typeof MutationObserver === 'undefined') return;
    const root = this.o.root ?? (typeof document !== 'undefined' ? document : null);
    if (!root || typeof (root as Node).nodeType !== 'number') return;
    this.observer = new MutationObserver((records) => {
      if (!this.candidatesDirty && mutationAddsPreviewWidget(records)) {
        this.candidatesDirty = true;
        // If we were sleeping for 300 ms waiting for any widget to mount, wake promptly.
        if (this.hiddenSince && this.timer) {
          clearTimeout(this.timer);
          this.timer = null;
          this.schedule(0);
        }
      }
    });
    this.observer.observe(root as Node, { childList: true, subtree: true });
  }

  private schedule(ms: number) {
    if (this.disposed) return;
    if (ms <= 0 && typeof requestAnimationFrame !== 'undefined') this.raf = requestAnimationFrame((t) => this.tick(t));
    else this.timer = setTimeout(() => this.tick(performance.now()), ms);
  }

  /** Cached candidate elements for `fastPoll` (one combined selector scan, refreshed only on mount/detachment). */
  private cachedCandidates(): HTMLElement[] {
    if (this.candidates && !this.candidatesDirty && this.observer) {
      let allConnected = true;
      for (let i = 0; i < this.candidates.length; i++) {
        if (!this.candidates[i].isConnected) { allConnected = false; break; }
      }
      if (allConnected) return this.candidates;
    }
    const root = this.o.root ?? document;
    this.stats.scans++;
    const found = Array.from(root.querySelectorAll<HTMLElement>(WIDGET_SELECTOR));
    this.candidates = found;
    this.candidatesDirty = false;
    return found;
  }

  /** The widgets on screen now (legacy 60 Hz 3-query path when `fastPoll === false`, cached single-read path otherwise). */
  private visibleWidgets(): VisibleWidget[] {
    const out: VisibleWidget[] = [];
    if (!this._fastPoll) {
      const root = this.o.root ?? document;
      for (const name of ALL_WIDGETS) {
        this.stats.scans++;
        for (const el of root.querySelectorAll<HTMLElement>(`[data-name="${name}"]`)) {
          if (!el.isConnected || !el.getClientRects().length) continue;
          const r = el.getBoundingClientRect();
          if (r.width < 8 || r.height < 8) continue;
          // A hidden window (display: none, visibility: hidden) or one scrolled off screen.
          if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ checkVisibilityCSS: true } as any)) continue;
          out.push({ el, width: r.width, height: r.height });
        }
      }
      return out;
    }
    const list = this.cachedCandidates();
    for (let i = 0; i < list.length; i++) {
      const el = list[i];
      if (!el.isConnected || !el.getClientRects().length) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8) continue;
      if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ checkVisibilityCSS: true } as any)) continue;
      out.push({ el, width: r.width, height: r.height });
    }
    return out;
  }

  private tick(now: number) {
    this.raf = 0; this.timer = null;
    if (this.disposed) return;
    this.stats.ticks++;
    const widgets = this.visibleWidgets();
    for (const [w, t] of this.targets) {
      if (!widgets.some((v) => v.el === w) || !w.isConnected) { t.canvas.remove(); t.depth?.destroy(); this.targets.delete(w); }
    }
    this.stats.canvases = this.targets.size;
    if (!widgets.length) {
      this.stats.rendering = false;
      if (!this.hiddenSince) this.hiddenSince = now;
      if (this.character && now - this.hiddenSince > 10000) this.release();
      this.schedule(300);
      return;
    }
    this.hiddenSince = 0;
    const fps = widgets.every((w) => w.el.dataset.name === PORTRAIT_WIDGET) ? Math.min(PORTRAIT_FPS, this.o.fps ?? 30) : this.o.fps ?? 30;
    const interval = 1000 / fps;
    const since = now - this.last;
    if (this.last && since < interval - 2) {
      this.schedule(this._fastPoll ? previewNextWaitMs(fps, since) : 0);
      return;
    }
    const dt = this.last ? Math.min(0.1, since / 1000) : 0;
    this.last = now;
    try { this.render(widgets, dt); } catch (e) { this.stats.rendering = false; console.warn('character preview:', e); }
    this.schedule(this._fastPoll ? previewNextWaitMs(fps, performance.now() - now) : 0);
  }

  /** Drop the character, its buffers and textures (the windows are closed or the world is unloading). */
  release() {
    if (this.character) this.renderer.remove(this.character);
    this.character = null; this.model = null;
    this.renderer.pruneTextures();
    this.stats.released++; this.stats.model = null;
  }

  private target(widget: HTMLElement): Target {
    let t = this.targets.get(widget);
    if (t) return t;
    const canvas = document.createElement('canvas');
    canvas.className = 'mxo-char-preview';
    Object.assign(canvas.style, { position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', pointerEvents: 'none', zIndex: '0' });
    if (getComputedStyle(widget).position === 'static') widget.style.position = 'relative';
    widget.prepend(canvas); // before the slot buttons, so they draw on top
    const ctx = canvas.getContext('webgpu') as GPUCanvasContext;
    ctx.configure({ device: this.device, format: this.format, alphaMode: 'premultiplied', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    t = { widget, canvas, ctx, depth: null, frames: 0 };
    this.targets.set(widget, t);
    return t;
  }

  private render(widgets: readonly VisibleWidget[], dt: number) {
    const model = this.o.model();
    if (model !== this.model) {
      if (this.character) this.renderer.remove(this.character);
      this.character = null; this.model = model ?? null;
      if (model) {
        const c = new Character(model, { position: [0, 0, 0], yaw: Math.PI });
        c.setSpeed(0);
        this.character = this.renderer.add(c);
      }
      this.stats.model = model?.name ?? null;
    }
    this.renderer.update(dt);
    if (widgets.some((w) => w.el.dataset.name === STATUS_PREVIEW_WIDGET)) {
      this.statusSpin = (this.statusSpin + dt * STATUS_SPIN_SPEED) % (Math.PI * 2);
    }
    const t0 = performance.now();
    const max = this.o.maxSide ?? 256;
    for (const vw of widgets) {
      const w = vw.el;
      const t = this.target(w);
      // Low resolution: the widget's CSS size (zoomed HUDs report their scaled size), capped.
      const r = this._fastPoll ? vw : w.getBoundingClientRect();
      const k = Math.min(1, max / Math.max(r.width, r.height));
      const cw = Math.max(1, Math.round(r.width * k)), ch = Math.max(1, Math.round(r.height * k));
      if (t.canvas.width !== cw || t.canvas.height !== ch) { t.canvas.width = cw; t.canvas.height = ch; }
      if (!t.depth || t.depth.width !== cw || t.depth.height !== ch) {
        t.depth?.destroy();
        t.depth = this.device.createTexture({ size: [cw, ch], format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT });
      }
      const portrait = w.dataset.name === PORTRAIT_WIDGET;
      const isStatus = w.dataset.name === STATUS_PREVIEW_WIDGET;
      // Submit each widget in its own command buffer: CharacterRenderer.draw() writes a single shared frame uniform
      // buffer via queue.writeBuffer, so batching multiple passes into one submit caused the last widget (the portrait)
      // to overwrite the camera matrix of StatusBase_CharacterRenderPlaceholder and Inventory_PaperDoll_Background.
      const enc = this.device.createCommandEncoder();
      const pass = enc.beginRenderPass({
        colorAttachments: [{ view: t.ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: portrait ? PORTRAIT_CLEAR : [0, 0, 0, 0] }],
        depthStencilAttachment: { view: t.depth.createView(), depthLoadOp: 'clear', depthClearValue: 0, depthStoreOp: 'discard' },
      });
      if (this.model && this.character) {
        let aspect = cw / ch;
        if (portrait) { const v = portraitViewport(cw, ch); pass.setViewport(v.x, v.y, v.w, v.h, 0, 1); aspect = v.w / v.h; }
        const cam = portrait ? portraitCamera()
          : isStatus ? statusCamera(this.model.min, this.model.max, aspect, this.statusSpin)
            : frameModel(this.model.min, this.model.max, aspect);
        this.renderer.draw(pass, mul4(perspectiveReversedLH(portrait ? PORTRAIT_FOV : 0.5, aspect, 5), viewLH(cam)), cam.pos);
      }
      pass.end();
      if (this.probe && w.dataset.name === this.probe.widget) this.readPixel(enc, t, this.probe), this.probe = null;
      this.device.queue.submit([enc.finish()]);
      t.frames++;
    }
    this.stats.frames++; this.stats.rendering = true; this.stats.canvases = this.targets.size;
    this.stats.lastMs = +(performance.now() - t0).toFixed(2);
  }

  /** For checks: the RGBA of one pixel of the named preview widget as the next frame draws it (null if not drawn). */
  sampleTarget(widget: string, x = 0, y = 0, ms = 3000): Promise<number[] | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => { if (this.probe?.resolve === done) this.probe = null; resolve(null); }, ms);
      const done = (v: number[] | null) => { clearTimeout(timer); resolve(v); };
      this.probe = { widget, x, y, resolve: done };
    });
  }

  /** For checks: the RGBA of one pixel of the portrait as the next frame draws it (null if it is not drawn). */
  samplePortrait(x = 0, y = 0, ms = 3000): Promise<number[] | null> {
    return this.sampleTarget(PORTRAIT_WIDGET, x, y, ms);
  }
  private readPixel(enc: GPUCommandEncoder, t: Target, p: { x: number; y: number; resolve: (v: number[] | null) => void }) {
    const buf = this.device.createBuffer({ size: 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    enc.copyTextureToBuffer({ texture: t.ctx.getCurrentTexture(), origin: [Math.min(p.x, t.canvas.width - 1), Math.min(p.y, t.canvas.height - 1)] }, { buffer: buf, bytesPerRow: 256 }, [1, 1]);
    const bgra = this.format === 'bgra8unorm';
    queueMicrotask(() => {
      this.device.queue.onSubmittedWorkDone().then(() => buf.mapAsync(GPUMapMode.READ)).then(() => {
        const b = new Uint8Array(buf.getMappedRange().slice(0, 4));
        buf.unmap(); buf.destroy();
        p.resolve(bgra ? [b[2], b[1], b[0], b[3]] : [b[0], b[1], b[2], b[3]]);
      }, () => { buf.destroy(); p.resolve(null); });
    });
  }

  /** For checks: each canvas and what it shows. */
  info() {
    return { ...this.stats, targets: [...this.targets.values()].map((t) => ({ widget: t.widget.dataset.name, width: t.canvas.width, height: t.canvas.height, frames: t.frames, camera: t.widget.dataset.name === PORTRAIT_WIDGET ? 'portrait' : 'body', ...(t.widget.dataset.name === PORTRAIT_WIDGET ? { background: [...PORTRAIT_FRAME.background], viewport: portraitViewport(t.canvas.width, t.canvas.height) } : {}) })) };
  }

  dispose() {
    this.disposed = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    if (this.timer) clearTimeout(this.timer);
    this.observer?.disconnect();
    this.observer = null;
    this.candidates = null;
    for (const t of this.targets.values()) { t.canvas.remove(); t.depth?.destroy(); }
    this.targets.clear();
    this.release();
  }
}
