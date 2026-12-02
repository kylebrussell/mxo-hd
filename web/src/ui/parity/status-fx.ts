/**
 * UI CUIFX renderer for Status_Base.uia (PARITY-GAPS #21).
 *
 * client.dll evidence (7.6005):
 * - Status_Base.uia (rid 0xb2001649) declares 8 CUIFX widgets (class 18): CUIFX-0 (brain), CUIFX-3 (counters),
 *   CUIFX-4 (DNA codons), CUIFX-2 (concentric target rings), CUIFX-5/6/7 (construct button outlines), and CUIFX-8
 *   (construct circle). client.dll does not bind them by name in the Status view; CUIFX reads each widget's `fxRid`
 *   (+0x98) and `fxScale` (+0x9c) directly from the .uia record and plays the matching effect from `fx_packed.fxb`
 *   (rid 0x22000026).
 * - CUIFX::Render (0x62441120) centres the effect on the widget rect `(x + w/2, y + h/2)` at camera depth
 *   `vpH * fxScale / 600.0` (constant 600.0f at 0x628706b0). In 800x600 UIA design pixels with `2 * tan(fovY/2) = 1`,
 *   a sprite of world size `(sw, sh)` projects to `(sw * 600 / fxScale, sh * 600 / fxScale)`.
 * - All 8 Status_Base effects consist solely of 2D `Sprite` (type 2) and `Anim_Sprite` (type 11) keys:
 *   - 0x2200006a (.rsa blend 9 = additive): CUIFX-0 brain (15 frames, 2 fps), CUIFX-3 counters & CUIFX-4 DNA (1 frame
 *     with linear V-scroll in Anim_Sprite prop 11).
 *   - 0x2200014a (.rsa blend 3 = alpha): CUIFX-2 rings (3 keys, rotating + fading black tint), CUIFX-5/6/7 buttons
 *     (grey tint fading), CUIFX-8 circle (black tint rotating + fading).
 */
import type { AssetStore } from '../../assets';
import { FX_PACKED_RID, fxRecordBytes, parseFxPack, parseFxRecord, type FxEffect, type FxPack } from '../../formats/fxb';
import { parseTxa } from '../../formats/txa';
import type { UiaWidget } from '../../formats/uia';
import { blendFromRenderStyle, buildPlan, evalVec, keyTime, propVec, type FxBlend, type FxPlan, type VecTrack } from '../../render/fx';
import { txaToRgba } from '../install/pixels';
import type { UiaView } from '../uia/render';

/** client.dll 0x62441120 constant at 0x628706b0 (800x600 design height). */
export const CUIFX_DESIGN_HEIGHT = 600;
const TARGET_FPS = 20;

const DEFAULT_BLEND: Record<number, FxBlend> = { 0x2200001d: 'add', 0x2200001e: 'alpha', 0x2200014a: 'alpha', 0x2200006a: 'add' };

/** Projected design-pixel size of a CUIFX sprite at the widget's `fxScale` (0x62441120). Pure, for tests. */
export function cuifxDesignSize(worldW: number, worldH: number, fxScale: number): { w: number; h: number } {
  const s = fxScale > 0 ? CUIFX_DESIGN_HEIGHT / fxScale : 1;
  return { w: worldW * s, h: worldH * s };
}

/**
 * Canvas box relative to the widget's top-left in design pixels, centred on `(widget.w/2, widget.h/2)`.
 * Effects whose projected sprite is larger than the 64x64 placeholder (such as CUIFX-2's 240px target rings and
 * CUIFX-8's 120px circle) overflow their widget box in the stock client; padding rotated sprites by `hypot` avoids
 * corner clipping. Pure, for tests.
 */
export function cuifxCanvasBox(widget: Pick<UiaWidget, 'w' | 'h'>, maxW: number, maxH: number, rotates: boolean): { left: number; top: number; width: number; height: number } {
  const spanW = rotates ? Math.ceil(Math.hypot(maxW, maxH)) : Math.ceil(maxW);
  const spanH = rotates ? Math.ceil(Math.hypot(maxW, maxH)) : Math.ceil(maxH);
  const width = Math.max(1, Math.max(widget.w, spanW));
  const height = Math.max(1, Math.max(widget.h, spanH));
  return {
    left: Math.round((widget.w - width) / 2),
    top: Math.round((widget.h - height) / 2),
    width,
    height,
  };
}

export interface CuifxLayer {
  tex: number;
  w: number;
  h: number;
  rotation: number;
  /** Linear RGBA [0..1]. */
  color: [number, number, number, number];
  /** Vertical UV scroll offset in texture heights (Anim_Sprite prop 11). */
  vScroll: number;
  blend: FxBlend;
}

interface ParsedUiFx {
  fx: FxEffect;
  plan: FxPlan;
  /** Per-Anim_Sprite V-scroll track (prop 11), parallel to `plan.anims`. */
  animVScroll: (VecTrack | undefined)[];
  maxW: number;
  maxH: number;
  rotates: boolean;
  blend: FxBlend;
}

function trackMax(tr: VecTrack | undefined, def: number): number {
  if (!tr || !tr.keys.length) return def;
  let m = 0;
  for (const k of tr.keys) { const v = Math.abs(k.v[0] ?? 0); if (v > m) m = v; }
  return m || def;
}

function trackNonZero(tr: VecTrack | undefined): boolean {
  if (!tr) return false;
  return tr.keys.some((k) => Math.abs(k.v[0] ?? 0) > 1e-4);
}

/** Builds a parsed UI FX descriptor with Anim_Sprite V-scroll tracks and max projected bounds. Pure, for tests. */
export function prepareUiFx(fx: FxEffect, fxScale: number, blendOf: (rsa: number) => FxBlend = (r) => DEFAULT_BLEND[r] ?? 'add'): ParsedUiFx {
  const plan = buildPlan(fx);
  const animVScroll = plan.anims.map((a) => propVec(a.key.props[11]));
  let maxW = 0, maxH = 0, rotates = false;
  let firstBlend: FxBlend | undefined;
  for (const s of [...plan.sprites, ...plan.anims]) {
    const ww = trackMax(s.w, 50), wh = trackMax(s.h, ww);
    const sz = cuifxDesignSize(ww, wh, fxScale);
    if (sz.w > maxW) maxW = sz.w;
    if (sz.h > maxH) maxH = sz.h;
    if (trackNonZero(s.rot)) rotates = true;
    firstBlend ??= blendOf(s.rsa);
  }
  return { fx, plan, animVScroll, maxW, maxH, rotates, blend: firstBlend ?? 'alpha' };
}

function evalArgb(tr: VecTrack | undefined, u: number): [number, number, number, number] {
  if (!tr || tr.width < 4) return [1, 1, 1, 1];
  const v = evalVec(tr, u);
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  return [clamp(v[1]), clamp(v[2]), clamp(v[3]), clamp(v[0])];
}

function evalScalar(tr: VecTrack | undefined, u: number, def: number): number {
  return tr ? (evalVec(tr, u)[0] ?? def) : def;
}

/**
 * Evaluates all live 2D sprite layers of `parsed` at continuous `elapsed` seconds (looping over `plan.duration`).
 * Multi-frame `Anim_Sprite` effects (such as `CUIFX-0` brain: 15 frames at 2 fps with a 1 s duration) advance their
 * frame index with `elapsed * fps` so all frames play cleanly rather than resetting at 1 s. Pure, for tests.
 */
export function evalCuifxLayers(
  parsed: ParsedUiFx,
  fxScale: number,
  elapsed: number,
  blendOf: (rsa: number) => FxBlend = (r) => DEFAULT_BLEND[r] ?? 'add',
): CuifxLayer[] {
  const dur = parsed.plan.duration > 0 ? parsed.plan.duration : 1;
  const t = ((elapsed % dur) + dur) % dur;
  const out: CuifxLayer[] = [];
  for (const s of parsed.plan.sprites) {
    const u = keyTime(s.key, t);
    if (u === undefined) continue;
    const color = evalArgb(s.color, u);
    if (color[3] <= 0.002) continue;
    const ww = evalScalar(s.w, u, 50), wh = evalScalar(s.h, u, ww);
    const sz = cuifxDesignSize(ww, wh, fxScale);
    if (sz.w <= 0 || sz.h <= 0) continue;
    out.push({ tex: s.tex, w: sz.w, h: sz.h, rotation: evalScalar(s.rot, u, 0), color, vScroll: 0, blend: blendOf(s.rsa) });
  }
  for (let i = 0; i < parsed.plan.anims.length; i++) {
    const a = parsed.plan.anims[i];
    const u = keyTime(a.key, t);
    if (u === undefined) continue;
    const color = evalArgb(a.color, u);
    if (color[3] <= 0.002) continue;
    const ww = evalScalar(a.w, u, 50), wh = evalScalar(a.h, u, ww);
    const sz = cuifxDesignSize(ww, wh, fxScale);
    if (sz.w <= 0 || sz.h <= 0) continue;
    const frameIdx = a.frames.length > 1
      ? Math.floor(Math.max(0, elapsed) * (a.fps || 1)) % a.frames.length
      : 0;
    const vScroll = evalScalar(parsed.animVScroll[i], u, 0);
    out.push({
      tex: a.frames[frameIdx].tex, w: sz.w, h: sz.h, rotation: evalScalar(a.rot, u, 0),
      color, vScroll, blend: blendOf(a.rsa),
    });
  }
  return out;
}

// ================================================================ install cache & DOM controller

interface CachedPack {
  bytes: Uint8Array;
  pack: FxPack;
  blends: Map<number, FxBlend>;
  textures: Map<number, { rgba: Uint8ClampedArray; w: number; h: number }>;
  tinted: Map<string, HTMLCanvasElement>;
}

const packCache = new WeakMap<AssetStore, Promise<CachedPack | null>>();

function getPack(store: AssetStore): Promise<CachedPack | null> {
  let p = packCache.get(store);
  if (!p) {
    p = (async () => {
      if (!store.has(FX_PACKED_RID)) return null;
      const bytes = await store.read(FX_PACKED_RID);
      return { bytes, pack: parseFxPack(bytes), blends: new Map(), textures: new Map(), tinted: new Map() };
    })().catch(() => null);
    packCache.set(store, p);
  }
  return p;
}

function tintedCanvas(cache: CachedPack, texRid: number, r: number, g: number, b: number): HTMLCanvasElement | undefined {
  const src = cache.textures.get(texRid);
  if (!src) return undefined;
  const r8 = Math.round(r * 255), g8 = Math.round(g * 255), b8 = Math.round(b * 255);
  const key = `${texRid}:${r8},${g8},${b8}`;
  let c = cache.tinted.get(key);
  if (c) return c;
  c = document.createElement('canvas');
  c.width = src.w;
  c.height = src.h;
  const ctx = c.getContext('2d');
  if (!ctx) return undefined;
  const img = ctx.createImageData(src.w, src.h);
  const dst = img.data, raw = src.rgba;
  if (r8 === 255 && g8 === 255 && b8 === 255) {
    dst.set(raw);
  } else {
    for (let i = 0; i < raw.length; i += 4) {
      dst[i] = (raw[i] * r8) >> 8;
      dst[i + 1] = (raw[i + 1] * g8) >> 8;
      dst[i + 2] = (raw[i + 2] * b8) >> 8;
      dst[i + 3] = raw[i + 3];
    }
  }
  ctx.putImageData(img, 0, 0);
  cache.tinted.set(key, c);
  return c;
}

interface MountedFx {
  widget: UiaWidget;
  el: HTMLElement;
  parsed: ParsedUiFx;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  draws: number;
}

export interface StatusFxWidgetInfo {
  name: string;
  fxRid: number;
  fxName: string;
  scale: number;
  blend: FxBlend;
  canvasW: number;
  canvasH: number;
  draws: number;
  nonZeroPixels: number;
}

export interface StatusFxInfo {
  loaded: boolean;
  running: boolean;
  frames: number;
  widgets: StatusFxWidgetInfo[];
}

/**
 * Drives the CUIFX widgets of a mounted UiaView (Status_Base.uia). Lazy-loads fx_packed.fxb and its textures on first
 * show and stops its animation loop whenever hidden, so closed windows cost nothing.
 */
export class StatusFxController {
  private mounted: MountedFx[] = [];
  private cache: CachedPack | null = null;
  private loading: Promise<void> | null = null;
  private loaded = false;
  private visible = false;
  private disposed = false;
  private raf = 0;
  private lastDraw = 0;
  private startAt = 0;
  private frames = 0;

  constructor(private view: UiaView, private store: AssetStore) {}

  setVisible(on: boolean): void {
    if (this.disposed) return;
    this.visible = on;
    if (!on) {
      if (this.raf) { cancelAnimationFrame(this.raf); this.raf = 0; }
      return;
    }
    if (!this.loading) this.loading = this.load();
    if (this.loaded && !this.raf) this.schedule();
  }

  private async load(): Promise<void> {
    const cache = await getPack(this.store);
    if (!cache || this.disposed) return;
    this.cache = cache;
    const fxNodes = [...this.view.nodes.values()].filter((n) => n.w.classId === 18 && n.w.fxRid > 0);
    const parsedList: { w: UiaWidget; el: HTMLElement; fx: FxEffect; rsas: number[]; texs: number[] }[] = [];
    const rsas = new Set<number>();
    const texs = new Set<number>();
    for (const n of fxNodes) {
      const rec = fxRecordBytes(cache.pack, cache.bytes, n.w.fxRid);
      if (!rec) continue;
      const fx = parseFxRecord(rec, n.w.fxRid, cache.pack.names.get(n.w.fxRid));
      const plan = buildPlan(fx);
      for (const r of plan.renderStyles) if (!cache.blends.has(r)) rsas.add(r);
      for (const t of plan.textures) if (!cache.textures.has(t)) texs.add(t);
      parsedList.push({ w: n.w, el: n.el, fx, rsas: plan.renderStyles, texs: plan.textures });
    }
    await Promise.all([
      ...[...rsas].map(async (rid) => {
        if (!this.store.has(rid)) return;
        const b = blendFromRenderStyle(await this.store.read(rid));
        if (b) cache.blends.set(rid, b);
      }),
      ...[...texs].map(async (rid) => {
        if (!this.store.has(rid)) return;
        const txa = parseTxa(await this.store.read(rid));
        const dec = txaToRgba(txa);
        cache.textures.set(rid, { rgba: dec.rgba, w: dec.width, h: dec.height });
      }),
    ]);
    if (this.disposed) return;
    const blendOf = (r: number) => cache.blends.get(r) ?? DEFAULT_BLEND[r] ?? 'add';
    for (const item of parsedList) {
      const parsed = prepareUiFx(item.fx, item.w.fxScale, blendOf);
      const box = cuifxCanvasBox(item.w, parsed.maxW, parsed.maxH, parsed.rotates);
      const canvas = document.createElement('canvas');
      canvas.className = 'uia-cuifx';
      canvas.width = box.width;
      canvas.height = box.height;
      Object.assign(canvas.style, {
        position: 'absolute',
        left: `${box.left}px`,
        top: `${box.top}px`,
        width: `${box.width}px`,
        height: `${box.height}px`,
        pointerEvents: 'none',
      });
      if (parsed.blend === 'add') item.el.style.mixBlendMode = 'plus-lighter';
      item.el.append(canvas);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) continue;
      this.mounted.push({ widget: item.w, el: item.el, parsed, canvas, ctx, draws: 0 });
    }
    this.loaded = true;
    this.startAt = performance.now();
    if (this.visible) {
      this.drawFrame(this.startAt);
      this.schedule();
    }
  }

  private schedule(): void {
    if (this.disposed || !this.visible || this.raf) return;
    this.raf = requestAnimationFrame((now) => {
      this.raf = 0;
      if (this.disposed || !this.visible) return;
      if (now - this.lastDraw >= 1000 / TARGET_FPS - 2) this.drawFrame(now);
      this.schedule();
    });
  }

  private drawFrame(now: number): void {
    if (!this.cache) return;
    this.lastDraw = now;
    const elapsed = Math.max(0, (now - this.startAt) / 1000);
    const blendOf = (r: number) => this.cache!.blends.get(r) ?? DEFAULT_BLEND[r] ?? 'add';
    for (const m of this.mounted) {
      const { ctx, canvas } = m;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const layers = evalCuifxLayers(m.parsed, m.widget.fxScale, elapsed, blendOf);
      const cx = canvas.width / 2, cy = canvas.height / 2;
      for (const layer of layers) {
        const img = tintedCanvas(this.cache, layer.tex, layer.color[0], layer.color[1], layer.color[2]);
        if (!img) continue;
        ctx.save();
        ctx.globalAlpha = layer.color[3];
        ctx.translate(cx, cy);
        if (layer.rotation) ctx.rotate(layer.rotation);
        const x = -layer.w / 2, y = -layer.h / 2;
        if (Math.abs(layer.vScroll) > 1e-4) {
          ctx.beginPath();
          ctx.rect(x, y, layer.w, layer.h);
          ctx.clip();
          const frac = ((layer.vScroll % 1) + 1) % 1;
          const dy = frac * layer.h;
          ctx.drawImage(img, x, y - dy, layer.w, layer.h);
          ctx.drawImage(img, x, y - dy + layer.h, layer.w, layer.h);
        } else {
          ctx.drawImage(img, x, y, layer.w, layer.h);
        }
        ctx.restore();
      }
      if (layers.length) m.draws++;
    }
    this.frames++;
  }

  /** Diagnostic snapshot for e2e checks (counts non-zero alpha pixels on each CUIFX canvas). */
  info(): StatusFxInfo {
    const widgets: StatusFxWidgetInfo[] = this.mounted.map((m) => {
      const data = m.ctx.getImageData(0, 0, m.canvas.width, m.canvas.height).data;
      let nonZeroPixels = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] > 0) nonZeroPixels++;
      return {
        name: m.widget.name,
        fxRid: m.widget.fxRid,
        fxName: m.parsed.fx.name ?? '',
        scale: m.widget.fxScale,
        blend: m.parsed.blend,
        canvasW: m.canvas.width,
        canvasH: m.canvas.height,
        draws: m.draws,
        nonZeroPixels,
      };
    });
    return { loaded: this.loaded, running: this.visible && this.raf !== 0, frames: this.frames, widgets };
  }

  /** Lightweight checksum of a widget's canvas bytes to verify live animation between frames. */
  checksum(name: string): number | null {
    const m = this.mounted.find((x) => x.widget.name === name);
    if (!m) return null;
    const data = m.ctx.getImageData(0, 0, m.canvas.width, m.canvas.height).data;
    let h = 2166136261 >>> 0;
    for (let i = 0; i < data.length; i += 4) {
      h = Math.imul(h ^ data[i] ^ (data[i + 1] << 8) ^ (data[i + 2] << 16) ^ (data[i + 3] << 24), 16777619) >>> 0;
    }
    return h;
  }

  dispose(): void {
    this.disposed = true;
    this.visible = false;
    if (this.raf) { cancelAnimationFrame(this.raf); this.raf = 0; }
    for (const m of this.mounted) {
      m.canvas.remove();
      m.el.style.mixBlendMode = '';
    }
    this.mounted = [];
  }
}

export const STATUS_BASE_FX_WIDGETS = [
  'CUIFX-0', 'CUIFX-2', 'CUIFX-3', 'CUIFX-4', 'CUIFX-5', 'CUIFX-6', 'CUIFX-7', 'CUIFX-8',
] as const;
