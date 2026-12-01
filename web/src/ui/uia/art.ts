/**
 * The client's UI art, decoded from the user's install at runtime: a .uia image block names a texture rid
 * (resource/interface/GUI/textures/*.txa, A8R8G8B8 or BC1/2/3) and a source rect in it. Each texture is decoded once
 * on the CPU into a canvas and handed to the DOM as a blob: URL.
 *
 * Decoding the HUD's textures takes ~1.75 s, so the decoded result is kept in this browser's local derived-data cache
 * (src/cache/opfs.ts: the Origin Private File System, keyed by a fingerprint of the install's rezmap.ltb, never
 * uploaded) as a PNG per texture. A later load reads the PNG and lets the browser decode it natively.
 */
import type { AssetStore } from '../../assets';
import { parseTxa } from '../../formats/txa';
import { txaToRgba } from '../install/pixels';
import { DerivedCache, fingerprint } from '../../cache/opfs';

/** Bump when the decoded output changes (part of every cache key). */
export const UI_ART_CACHE_VERSION = 1;
const cacheKey = (rid: number) => `uiart${UI_ART_CACHE_VERSION}-${(rid >>> 0).toString(16).padStart(8, '0')}`;
/** The derived-cache key of a decoded UI texture (a PNG), shared with the asset workers (src/workers/handler.ts). */
export const uiArtCacheKey = cacheKey;

/**
 * docs/PERF.md "HUD round 7": decodes a UI texture somewhere else (an asset worker: TXA -> RGBA -> PNG, written to
 * the cache there) and gives the PNG's bytes, or null to decode it here. play.ts sets it when the asset workers open;
 * `?uiartworker=0` leaves it unset.
 */
let pngProvider: ((rid: number) => Promise<Uint8Array | null>) | null = null;
export function setUiArtDecoder(p: ((rid: number) => Promise<Uint8Array | null>) | null): void { pngProvider = p; }

/** The derived-data cache for this install (null where OPFS is unavailable, or with ?nocache). */
export async function openUiArtCache(store: AssetStore): Promise<DerivedCache | null> {
  try {
    if (typeof location !== 'undefined' && new URLSearchParams(location.search).has('nocache')) return null;
    const src = await store.fs.open('rezmap.ltb');
    const head = await src.read(0, Math.min(src.size, 1 << 16));
    return await DerivedCache.open(fingerprint(head) + '-' + src.size.toString(16));
  } catch { return null; }
}

/** A decoded UI texture: a blob: URL for CSS backgrounds and a drawable image (canvas, or the cache's ImageBitmap). */
export interface UiTexture { rid: number; url: string; width: number; height: number; canvas: HTMLCanvasElement | ImageBitmap }

export class UiArt {
  private cache = new Map<number, Promise<UiTexture | undefined>>();
  private done = new Map<number, UiTexture | undefined>();
  private urls: string[] = [];
  readonly failed = new Set<number>();
  decodeMs = 0;
  /** Textures read from the local cache / decoded from the install (and written to the cache). */
  cacheHits = 0;
  cacheMisses = 0;
  /** Of the misses, decoded in an asset worker (the rest on this thread). */
  workerDecodes = 0;

  constructor(private store: AssetStore | undefined, private disk: DerivedCache | null = null) {}

  /** The texture if it is already decoded (sync), else undefined. */
  get(rid: number): UiTexture | undefined { return this.done.get(rid >>> 0); }

  load(rid: number): Promise<UiTexture | undefined> {
    rid >>>= 0;
    let p = this.cache.get(rid);
    if (!p) {
      p = this.decode(rid).then((t) => { this.done.set(rid, t); if (!t) this.failed.add(rid); return t; });
      this.cache.set(rid, p);
    }
    return p;
  }

  private tints = new Map<string, string>();
  /** The texture multiplied by an RGB tint (the image block's colour), as a data URL; alpha is left to the caller. */
  tinted(tex: UiTexture, rgb: number): string {
    rgb &= 0xffffff;
    if (rgb === 0xffffff) return tex.url;
    const key = tex.rid + ':' + rgb;
    let u = this.tints.get(key);
    if (!u) {
      u = this.tintCanvas(tex, rgb).toDataURL();
      this.tints.set(key, u);
    }
    return u;
  }

  private tintCanvases = new Map<string, HTMLCanvasElement>();
  /** The texture multiplied by an RGB tint, as a canvas to draw from (canvas flip-books, render.ts). */
  tintedCanvas(tex: UiTexture, rgb: number): HTMLCanvasElement {
    const key = tex.rid + ':' + (rgb & 0xffffff);
    let c = this.tintCanvases.get(key);
    if (!c) { c = this.tintCanvas(tex, rgb & 0xffffff); this.tintCanvases.set(key, c); }
    return c;
  }

  /**
   * docs/PERF.md: makes the tinted copies ahead of the HUD's first paint, encoded with toBlob (off the main thread);
   * tinted() then finds them. Its synchronous PNG encodes were most of a 0.37 s freeze when the HUD first mounted.
   */
  async pretint(pairs: [number, number][]): Promise<void> {
    if (typeof document === 'undefined') return;
    await Promise.all(pairs.map(async ([rid, rgb]) => {
      const tex = this.done.get(rid >>> 0);
      rgb &= 0xffffff;
      const key = (rid >>> 0) + ':' + rgb;
      if (!tex || rgb === 0xffffff || this.tints.has(key)) return;
      const c = this.tintCanvas(tex, rgb);
      const blob = await new Promise<Blob | null>((res) => c.toBlob(res));
      if (!blob || this.tints.has(key)) return;
      const url = URL.createObjectURL(blob);
      this.urls.push(url);
      this.tints.set(key, url);
    }));
  }

  private tintCanvas(tex: UiTexture, rgb: number): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.width = tex.width; c.height = tex.height;
    const g = c.getContext('2d')!;
    g.drawImage(tex.canvas, 0, 0);
    g.globalCompositeOperation = 'multiply';
    g.fillStyle = '#' + rgb.toString(16).padStart(6, '0');
    g.fillRect(0, 0, c.width, c.height);
    g.globalCompositeOperation = 'destination-in';
    g.drawImage(tex.canvas, 0, 0);
    return c;
  }

  async preload(rids: Iterable<number>): Promise<void> { await Promise.all([...new Set(rids)].map((r) => this.load(r))); }

  private async decode(rid: number): Promise<UiTexture | undefined> {
    const store = this.store;
    if (!store?.has(rid) || typeof document === 'undefined') return undefined;
    const t0 = performance.now();
    const cached = await this.fromCache(rid);
    if (cached) { this.cacheHits++; this.decodeMs += performance.now() - t0; return cached; }
    if (pngProvider && typeof createImageBitmap === 'function') {
      try {
        const png = await pngProvider(rid);
        const t = png?.length ? await this.fromPng(rid, png) : undefined;
        if (t) { this.workerDecodes++; this.cacheMisses++; this.decodeMs += performance.now() - t0; return t; }
      } catch { /* decode it here */ }
    }
    try {
      const px = txaToRgba(parseTxa(await store.read(rid)));
      const c = document.createElement('canvas');
      c.width = px.width; c.height = px.height;
      c.getContext('2d')!.putImageData(new ImageData(px.rgba, px.width, px.height), 0, 0);
      const blob = await new Promise<Blob | null>((res) => c.toBlob(res));
      const url = blob ? URL.createObjectURL(blob) : c.toDataURL();
      if (blob) {
        this.urls.push(url);
        if (this.disk) { this.cacheMisses++; blob.arrayBuffer().then((b) => this.disk!.put(cacheKey(rid), new Uint8Array(b))); }
      }
      this.decodeMs += performance.now() - t0;
      return { rid, url, width: px.width, height: px.height, canvas: c };
    } catch {
      return undefined;
    }
  }

  private async fromCache(rid: number): Promise<UiTexture | undefined> {
    if (!this.disk || typeof createImageBitmap !== 'function') return undefined;
    const bytes = await this.disk.get(cacheKey(rid));
    if (!bytes) return undefined;
    return this.fromPng(rid, bytes);
  }

  /** A PNG (the cache's, or an asset worker's): decoded by the browser off the main thread, and as a blob: URL. */
  private async fromPng(rid: number, bytes: Uint8Array): Promise<UiTexture | undefined> {
    try {
      const blob = new Blob([bytes as BlobPart], { type: 'image/png' });
      // The browser decodes the PNG off the main thread; the bitmap is drawable as it is.
      const bmp = await createImageBitmap(blob);
      const url = URL.createObjectURL(blob);
      this.urls.push(url);
      return { rid, url, width: bmp.width, height: bmp.height, canvas: bmp };
    } catch { return undefined; }
  }

  destroy() { for (const u of this.urls) URL.revokeObjectURL(u); this.urls = []; }
}

export interface Rect { x: number; y: number; w: number; h: number }

/**
 * CSS background for drawing texels `src` of a texture into a `dw` × `dh` box: the whole texture as the background,
 * scaled so the source rect fills the box. Rects past the texture edge (the client's tiled scanline/slider strips)
 * wrap, as the client's texture addressing does, through background-repeat.
 */
export function spriteStyle(tex: { width: number; height: number }, src: Rect, dw: number, dh: number) {
  const sx = src.w > 0 ? dw / src.w : 1, sy = src.h > 0 ? dh / src.h : 1;
  return {
    size: `${round(tex.width * sx)}px ${round(tex.height * sy)}px`,
    position: `${round(-src.x * sx)}px ${round(-src.y * sy)}px`,
  };
}
const round = (v: number) => Math.round(v * 1000) / 1000;
