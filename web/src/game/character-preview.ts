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
/** The portrait camera, in the preview's frame (feet on y = 0, facing the camera). Pure, for tests. */
export function portraitCamera(): Camera {
  return { pos: [0, PORTRAIT.originAboveFeet + PORTRAIT.camY, PORTRAIT.camZ], yaw: 0, pitch: 0 };
}
const PORTRAIT_FOV = (PORTRAIT.fovDeg * Math.PI) / 180;
/** Frames a second while only the portrait shows (it is always on screen; the windows' preview keeps `fps`). */
export const PORTRAIT_FPS = 10;

export interface PreviewOptions {
  /** Your avatar's current model (undefined while it loads). */
  model(): CharacterModel | undefined;
  decodeBC?: (f: 1 | 2 | 3, d: Uint8Array, w: number, h: number) => Uint8Array;
  /** Where to look for the widgets (default: document). */
  root?: ParentNode;
  /** Largest canvas side in pixels (default 256). */
  maxSide?: number;
  fps?: number;
}

interface Target { widget: HTMLElement; canvas: HTMLCanvasElement; ctx: GPUCanvasContext; depth: GPUTexture | null; frames: number }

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

export class CharacterPreview {
  readonly stats = { frames: 0, canvases: 0, model: null as string | null, rendering: false, lastMs: 0, released: 0 };
  private renderer: CharacterRenderer;
  private character: Character | null = null;
  private model: CharacterModel | null = null;
  private targets = new Map<HTMLElement, Target>();
  private format: GPUTextureFormat;
  private raf = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private last = 0;
  private hiddenSince = 0;
  private disposed = false;

  constructor(readonly device: GPUDevice, private o: PreviewOptions) {
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.renderer = new CharacterRenderer(device, this.format, { depthFormat: 'depth32float', depthCompare: 'greater', decodeBC: o.decodeBC, cullBackFaces: true, sampleCount: 1 });
    this.renderer.sun = [0.3, 0.6, -0.75];
    this.schedule(0);
  }

  private schedule(ms: number) {
    if (this.disposed) return;
    if (ms <= 0 && typeof requestAnimationFrame !== 'undefined') this.raf = requestAnimationFrame((t) => this.tick(t));
    else this.timer = setTimeout(() => this.tick(performance.now()), ms);
  }

  /** The widgets on screen now. */
  private visibleWidgets(): HTMLElement[] {
    const root = this.o.root ?? document;
    const out: HTMLElement[] = [];
    for (const name of [...PREVIEW_WIDGETS, PORTRAIT_WIDGET]) {
      for (const el of root.querySelectorAll<HTMLElement>(`[data-name="${name}"]`)) {
        if (!el.isConnected || !el.getClientRects().length) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 8 || r.height < 8) continue;
        // A hidden window (display: none, visibility: hidden) or one scrolled off screen.
        if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ checkVisibilityCSS: true } as any)) continue;
        out.push(el);
      }
    }
    return out;
  }

  private tick(now: number) {
    this.raf = 0; this.timer = null;
    if (this.disposed) return;
    const widgets = this.visibleWidgets();
    for (const [w, t] of this.targets) if (!widgets.includes(w) || !w.isConnected) { t.canvas.remove(); t.depth?.destroy(); this.targets.delete(w); }
    this.stats.canvases = this.targets.size;
    if (!widgets.length) {
      this.stats.rendering = false;
      if (!this.hiddenSince) this.hiddenSince = now;
      if (this.character && now - this.hiddenSince > 10000) this.release();
      this.schedule(300);
      return;
    }
    this.hiddenSince = 0;
    const fps = widgets.every((w) => w.dataset.name === PORTRAIT_WIDGET) ? Math.min(PORTRAIT_FPS, this.o.fps ?? 30) : this.o.fps ?? 30;
    if (now - this.last < 1000 / fps - 2) { this.schedule(0); return; }
    const dt = this.last ? Math.min(0.1, (now - this.last) / 1000) : 0;
    this.last = now;
    try { this.render(widgets, dt); } catch (e) { this.stats.rendering = false; console.warn('character preview:', e); }
    this.schedule(0);
  }

  /** Drop the character, its buffers and textures (the windows are closed). */
  private release() {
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
    ctx.configure({ device: this.device, format: this.format, alphaMode: 'premultiplied' });
    t = { widget, canvas, ctx, depth: null, frames: 0 };
    this.targets.set(widget, t);
    return t;
  }

  private render(widgets: HTMLElement[], dt: number) {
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
    const t0 = performance.now();
    const max = this.o.maxSide ?? 256;
    const enc = this.device.createCommandEncoder();
    for (const w of widgets) {
      const t = this.target(w);
      const r = w.getBoundingClientRect();
      // Low resolution: the widget's CSS size (zoomed HUDs report their scaled size), capped.
      const k = Math.min(1, max / Math.max(r.width, r.height));
      const cw = Math.max(1, Math.round(r.width * k)), ch = Math.max(1, Math.round(r.height * k));
      if (t.canvas.width !== cw || t.canvas.height !== ch) { t.canvas.width = cw; t.canvas.height = ch; }
      if (!t.depth || t.depth.width !== cw || t.depth.height !== ch) {
        t.depth?.destroy();
        t.depth = this.device.createTexture({ size: [cw, ch], format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT });
      }
      const pass = enc.beginRenderPass({
        colorAttachments: [{ view: t.ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }],
        depthStencilAttachment: { view: t.depth.createView(), depthLoadOp: 'clear', depthClearValue: 0, depthStoreOp: 'discard' },
      });
      if (this.model && this.character) {
        const portrait = w.dataset.name === PORTRAIT_WIDGET;
        const cam = portrait ? portraitCamera() : frameModel(this.model.min, this.model.max, cw / ch);
        this.renderer.draw(pass, mul4(perspectiveReversedLH(portrait ? PORTRAIT_FOV : 0.5, cw / ch, 5), viewLH(cam)), cam.pos);
      }
      pass.end();
      t.frames++;
    }
    this.device.queue.submit([enc.finish()]);
    this.stats.frames++; this.stats.rendering = true; this.stats.canvases = this.targets.size;
    this.stats.lastMs = +(performance.now() - t0).toFixed(2);
  }

  /** For checks: each canvas and what it shows. */
  info() {
    return { ...this.stats, targets: [...this.targets.values()].map((t) => ({ widget: t.widget.dataset.name, width: t.canvas.width, height: t.canvas.height, frames: t.frames, camera: t.widget.dataset.name === PORTRAIT_WIDGET ? 'portrait' : 'body' })) };
  }

  dispose() {
    this.disposed = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    if (this.timer) clearTimeout(this.timer);
    for (const t of this.targets.values()) { t.canvas.remove(); t.depth?.destroy(); }
    this.targets.clear();
    this.release();
  }
}
