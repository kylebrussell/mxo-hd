/**
 * HUD text in the client's own bitmap fonts: resource/fonts/FranklinGothic/frankgoth_{tiny,small,medium,large}.ffa
 * (src/formats/ffa.ts) and their glyph pages, read from the user's install.
 *
 * Each text is drawn into a <canvas> whose backing store matches the device pixels it covers (CSS size × HUD scale ×
 * devicePixelRatio). Glyphs are copied from the page pre-scaled by the largest whole factor n ≤ that scale with
 * nearest-neighbour sampling, and the remaining fraction (if any) is bilinear ("sharp bilinear"): exact pixels at
 * 1×, 2×, 3× …, and the least blur possible in between. Colour comes from the text style (colormap.xml) or inline
 * {c:RRGGBB} markup; {b} is drawn as a 1 px double strike, {i} is drawn upright.
 *
 * Every live text registers itself so a change of HUD scale or DPR redraws it (`redrawAllText`).
 */
import { ffaGlyph, ffaAdvance, FFA_TRACKING, type Ffa } from '../../formats/ffa';
import { parseFfa } from '../../formats/ffa';
import type { AssetStore } from '../../assets';
import type { UiArt } from './art';
import { uiScale } from '../prefs';

/** Font class (.uia record 0x78) → the .ffa and its glyph page (rezmap rids in zmisc_1.pkb). */
export const HUD_FONTS: Record<number, { name: string; ffa: number; page: number }> = {
  1: { name: 'frankgoth_tiny', ffa: 0x0200007f, page: 0x02000083 },
  0: { name: 'frankgoth_small', ffa: 0x02000082, page: 0x02000086 },
  2: { name: 'frankgoth_medium', ffa: 0x02000081, page: 0x02000085 },
  3: { name: 'frankgoth_large', ffa: 0x02000080, page: 0x02000084 },
};

export interface UiFont { cls: number; ffa: Ffa; page: CanvasImageSource & { width: number; height: number }; scaled: Map<number, HTMLCanvasElement> }

export class UiFonts {
  private constructor(private byClass: Map<number, UiFont>) {}

  /** Loads the four HUD fonts; undefined when any is missing (the HUD then keeps the system font). */
  static async load(store: AssetStore, art: UiArt): Promise<UiFonts | undefined> {
    const m = new Map<number, UiFont>();
    try {
      await Promise.all(Object.entries(HUD_FONTS).map(async ([k, d]) => {
        const ffa = parseFfa(await store.read(d.ffa));
        const tex = await art.load(d.page);
        if (!tex) throw new Error(`${d.name}: glyph page ${d.page.toString(16)} unavailable`);
        m.set(Number(k), { cls: Number(k), ffa, page: tex.canvas, scaled: new Map() });
      }));
    } catch (e) {
      console.warn('[hud] bitmap fonts unavailable:', (e as Error).message);
      return undefined;
    }
    return new UiFonts(m);
  }

  font(cls: number): UiFont { return this.byClass.get(cls) ?? this.byClass.get(0)!; }
  lineHeight(cls: number) { return this.font(cls).ffa.lineHeight; }
  measure(text: string, cls = 0): number { return measureRuns(this.font(cls), parseRich(text)); }
}

// ------------------------------------------------------------------ rich text and line layout

export interface Run { text: string; color?: string; bold: boolean; italic: boolean }

/** {c:RRGGBB}…{/c}, {b}…{/b}, {i}…{/i}: the only tags in stringtable_client. */
export function parseRich(s: string): Run[] {
  const out: Run[] = [];
  const colors: string[] = [];
  let bold = 0, italic = 0, last = 0;
  const re = /\{(c:([0-9a-fA-F]{6})|\/c|b|\/b|i|\/i)\}/g;
  const push = (t: string) => { if (t) out.push({ text: t, color: colors[colors.length - 1], bold: bold > 0, italic: italic > 0 }); };
  for (let m: RegExpExecArray | null; (m = re.exec(s)); last = re.lastIndex) {
    push(s.slice(last, m.index));
    const t = m[1];
    if (m[2]) colors.push('#' + m[2]);
    else if (t === '/c') colors.pop();
    else if (t === 'b') bold++;
    else if (t === '/b') bold = Math.max(0, bold - 1);
    else if (t === 'i') italic++;
    else if (t === '/i') italic = Math.max(0, italic - 1);
  }
  push(s.slice(last));
  return out;
}

export interface PlacedGlyph { code: number; x: number; run: number }
export interface Line { glyphs: PlacedGlyph[]; width: number }

const adv = (f: UiFont, code: number, bold: boolean) => ffaAdvance(f.ffa, code) + (bold && code !== 0x20 ? 1 : 0);

function measureRuns(f: UiFont, runs: Run[]): number {
  let w = 0, lastInk = false;
  for (const r of runs) for (const ch of r.text) { const c = ch.codePointAt(0)!; w += adv(f, c, r.bold); lastInk = c !== 0x20 && !!ffaGlyph(f.ffa, c); }
  return Math.max(0, w - (lastInk ? FFA_TRACKING : 0));
}

/**
 * Lays runs out in lines: hard breaks at \n, and (with maxWidth) word wrap at spaces, breaking inside a word only
 * when the word alone is wider than the line.
 */
export function layoutText(f: UiFont, runs: Run[], maxWidth?: number): Line[] {
  // Flatten to characters tagged with their run.
  const chars: { code: number; run: number }[] = [];
  runs.forEach((r, i) => { for (const ch of r.text) chars.push({ code: ch.codePointAt(0)!, run: i }); });
  const lines: Line[] = [];
  let cur: PlacedGlyph[] = [], x = 0;
  const end = () => {
    let w = x;
    const last = cur[cur.length - 1];
    if (last && last.code !== 0x20 && ffaGlyph(f.ffa, last.code)) w -= FFA_TRACKING;
    // Trailing spaces do not count.
    while (cur.length && cur[cur.length - 1].code === 0x20) { cur.pop(); w = cur.length ? measureLine(f, runs, cur) : 0; }
    lines.push({ glyphs: cur, width: Math.max(0, w) }); cur = []; x = 0;
  };
  let i = 0;
  while (i < chars.length) {
    const c = chars[i];
    if (c.code === 0x0a) { end(); i++; continue; }
    if (c.code === 0x0d) { i++; continue; }
    // Next word (up to a space or newline) and its width.
    let j = i, ww = 0;
    if (c.code === 0x20) { j = i + 1; ww = adv(f, 0x20, false); }
    else while (j < chars.length && chars[j].code !== 0x20 && chars[j].code !== 0x0a) { ww += adv(f, chars[j].code, runs[chars[j].run].bold); j++; }
    if (maxWidth != null && x > 0 && c.code !== 0x20 && x + ww - FFA_TRACKING > maxWidth) end();
    for (let k = i; k < j; k++) {
      const a = adv(f, chars[k].code, runs[chars[k].run].bold);
      if (maxWidth != null && x > 0 && x + a - FFA_TRACKING > maxWidth && chars[k].code !== 0x20) end();
      if (!(cur.length === 0 && x === 0 && chars[k].code === 0x20 && lines.length && maxWidth != null)) {
        cur.push({ code: chars[k].code, x, run: chars[k].run });
        x += a;
      }
    }
    i = j;
  }
  end();
  return lines;
}

function measureLine(f: UiFont, runs: Run[], g: PlacedGlyph[]): number {
  const last = g[g.length - 1];
  return last.x + adv(f, last.code, runs[last.run].bold) - (ffaGlyph(f.ffa, last.code) ? FFA_TRACKING : 0);
}

// ------------------------------------------------------------------ drawing

/** The font page enlarged n× with nearest-neighbour sampling (cached per font and factor). */
function scaledPage(f: UiFont, n: number): CanvasImageSource {
  if (n === 1) return f.page;
  let c = f.scaled.get(n);
  if (!c) {
    c = document.createElement('canvas');
    c.width = f.page.width * n; c.height = f.page.height * n;
    const g = c.getContext('2d')!;
    g.imageSmoothingEnabled = false;
    g.drawImage(f.page, 0, 0, c.width, c.height);
    f.scaled.set(n, c);
  }
  return c;
}

export interface TextStyle {
  font: number;
  color: string;
  /** 1 left, 2 right, 3 centre (the .uia hAlign values). */
  hAlign?: number;
  /** 5 top, 6 bottom, 7 middle (the .uia vAlign values). */
  vAlign?: number;
  /** Word wrap at the box width. */
  wrap?: boolean;
  /** Horizontal inset (design px). */
  pad?: number;
  /** Drop shadow (1 px, black). */
  shadow?: boolean;
  /**
   * Keep the drawn pixels per text (and font, colour, size and scale) and copy them back when the text comes back:
   * for short texts that cycle through a few values many times a second (the nearby list's distances).
   */
  cache?: boolean;
}

/**
 * docs/PERF.md: drawn texts kept for `cache` styles, least recently used first out. A hit is one drawImage instead
 * of the glyph passes (each glyph drawn, tinted source-in on the scratch canvas, composited). ?textcache=0 turns it
 * off, for a same-build comparison.
 */
export const TEXT_CACHE_MAX = 384;
/** A least-recently-used map: get() moves the entry to the end, put() drops the oldest past `max`. */
export class Lru<V> {
  private m = new Map<string, V>();
  constructor(readonly max: number) {}
  get(k: string): V | undefined { const v = this.m.get(k); if (v !== undefined) { this.m.delete(k); this.m.set(k, v); } return v; }
  put(k: string, v: V) { this.m.delete(k); this.m.set(k, v); while (this.m.size > this.max) this.m.delete(this.m.keys().next().value!); }
  get size() { return this.m.size; }
}
/** The cache key: everything that changes the drawn pixels. */
export function textCacheKey(st: TextStyle, W: number, H: number, k: number, text: string): string {
  return `${st.font}|${st.color}|${st.hAlign ?? 1}|${st.vAlign ?? 7}|${st.pad ?? 0}|${st.shadow ? 1 : 0}|${st.wrap ? 1 : 0}|${W}x${H}|${k}|${text}`;
}
const textCache = new Lru<HTMLCanvasElement>(TEXT_CACHE_MAX);
const textCacheOn = (() => { try { return new URLSearchParams(location.search).get('textcache') !== '0'; } catch { return true; } })();
export const textCacheStats = { hits: 0, misses: 0 };
export function textCacheSize() { return textCache.size; }

let scratch: HTMLCanvasElement | undefined;
/**
 * docs/PERF.md: weak references, so texts the page dropped (chat lines, rebuilt rows) can be collected; a strong set
 * kept every canvas ever drawn until the next scale change.
 */
const live = new Set<WeakRef<BitmapText>>();
let made = 0;

/** Redraws every live bitmap text (after a HUD scale or DPR change); forgets the ones no longer in the page. */
export function redrawAllText() {
  for (const r of live) { const t = r.deref(); if (!t || !t.canvas.isConnected) { live.delete(r); continue; } t.refresh(); }
}
export function liveTextCount() { let n = 0; for (const r of live) if (r.deref()) n++; return n; }

/**
 * A text box drawn with a bitmap font: a canvas filling `host` (whose design size is w × h), redrawn on `set`.
 * With `auto` sizing the host takes the text's size (single line: its width; wrapped: the given width, its height).
 */
export class BitmapText {
  readonly canvas: HTMLCanvasElement;
  private label: HTMLSpanElement;
  private text = '';
  private lines: Line[] = [];
  private runs: Run[] = [];
  drawnAt = 0;
  private readonly ref = new WeakRef(this);

  constructor(private fonts: UiFonts, readonly host: HTMLElement, public style: TextStyle, private box: { w: number; h: number } | 'auto' | { wrapWidth: number }) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'uia-btext';
    this.label = document.createElement('span');
    this.label.className = 'uia-sr';
    host.append(this.canvas, this.label);
    live.add(this.ref);
    if (++made % 512 === 0) for (const r of live) if (!r.deref()) live.delete(r);
  }

  get value() { return this.text; }

  set(text: string, color?: string) {
    if (text === this.text && (!color || color === this.style.color)) return;
    this.text = text;
    if (color) this.style = { ...this.style, color };
    this.label.textContent = text.replace(/\{\/?(c:[0-9a-fA-F]{6}|c|b|i)\}/g, '');
    this.relayout();
    this.redraw();
  }
  /** New box size for a fixed-size text (after its widget was resized). */
  resize(w: number, h: number) {
    if (this.box === 'auto' || 'wrapWidth' in this.box) return;
    if (this.box.w === w && this.box.h === h) return;
    this.box = { w: Math.max(1, w), h: Math.max(1, h) };
    this.refresh();
  }
  /** Lays out and draws again (after a scale change or a resize of the parent). */
  refresh() { this.relayout(); this.redraw(); }
  setColor(color: string) { if (color !== this.style.color) { this.style = { ...this.style, color }; this.redraw(); } }

  /** Width to wrap at for `{ wrapWidth: 0 }`: the parent's content width once the host is in the page. */
  private wrapW(): number {
    if (this.box === 'auto' || !('wrapWidth' in this.box)) return 0;
    if (this.box.wrapWidth) return this.box.wrapWidth;
    const p = this.host.parentElement;
    if (!p) return 0;
    const cs = getComputedStyle(p);
    return Math.max(0, p.clientWidth - parseFloat(cs.paddingLeft || '0') - parseFloat(cs.paddingRight || '0'));
  }

  private size(): { w: number; h: number } {
    const f = this.fonts.font(this.style.font);
    if (this.box === 'auto') return { w: Math.max(1, Math.max(0, ...this.lines.map((l) => l.width)) + 2), h: Math.max(1, this.lines.length) * f.ffa.lineHeight };
    if ('wrapWidth' in this.box) return { w: Math.max(1, this.wrapW()), h: Math.max(1, this.lines.length) * f.ffa.lineHeight };
    return this.box;
  }

  private pending = false;
  private relayout() {
    const f = this.fonts.font(this.style.font);
    this.runs = parseRich(this.text);
    const pad = this.style.pad ?? 0;
    if (this.box !== 'auto' && 'wrapWidth' in this.box && !this.box.wrapWidth && !this.host.parentElement) {
      // Not in the page yet: lay out once it has been appended (same task, before paint).
      if (!this.pending) { this.pending = true; queueMicrotask(() => { this.pending = false; if (this.host.parentElement) { this.relayout(); this.redraw(); } }); }
    }
    const wrapW = this.box === 'auto' ? undefined : 'wrapWidth' in this.box ? Math.max(1, this.wrapW() - 2 * pad) : this.style.wrap ? this.box.w - 2 * pad : undefined;
    this.lines = layoutText(f, this.runs, wrapW);
    if (this.box === 'auto' || 'wrapWidth' in this.box) {
      const s = this.size();
      this.host.style.width = s.w + 'px'; this.host.style.height = s.h + 'px';
    }
  }

  redraw() {
    const f = this.fonts.font(this.style.font);
    const { w, h } = this.size();
    const k = uiScale() * (devicePixelRatio || 1);
    this.drawnAt = k;
    const W = Math.max(1, Math.round(w * k)), H = Math.max(1, Math.round(h * k));
    const c = this.canvas;
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    c.style.width = w + 'px'; c.style.height = h + 'px';
    const g = c.getContext('2d')!;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, W, H);
    if (!this.text) return;
    const st = this.style;
    const key = st.cache && textCacheOn ? textCacheKey(st, W, H, k, this.text) : '';
    if (key) {
      const hit = textCache.get(key);
      if (hit) {
        g.drawImage(hit, 0, 0);
        textCacheStats.hits++;
        return;
      }
      textCacheStats.misses++;
    }
    const n = Math.max(1, Math.floor(k + 1e-3));
    const src = scaledPage(f, n);
    const smooth = Math.abs(k - n) > 1e-3;
    const lh = f.ffa.lineHeight;
    const pad = this.style.pad ?? 0;
    const va = this.style.vAlign ?? 7, ha = this.style.hAlign ?? 1;
    const total = this.lines.length * lh;
    const y0 = va === 5 ? 0 : va === 6 ? h - total : Math.round((h - total) / 2);
    // Glyphs grouped by colour: drawn white, then tinted (source-in) on a scratch canvas and composited.
    const groups = new Map<string, { gx: number; gy: number; g: ReturnType<typeof ffaGlyph>; bold: boolean }[]>();
    this.lines.forEach((ln, li) => {
      const x0 = ha === 2 ? w - pad - ln.width : ha === 3 ? Math.round((w - ln.width) / 2) : pad;
      for (const pg of ln.glyphs) {
        if (pg.code === 0x20) continue;
        const gl = ffaGlyph(f.ffa, pg.code);
        if (!gl) continue;
        const run = this.runs[pg.run];
        const col = run.color ?? this.style.color;
        let arr = groups.get(col);
        if (!arr) groups.set(col, (arr = []));
        arr.push({ gx: x0 + pg.x, gy: y0 + li * lh, g: gl, bold: run.bold });
      }
    });
    scratch ??= document.createElement('canvas');
    if (scratch.width < W || scratch.height < H) { scratch.width = Math.max(scratch.width, W); scratch.height = Math.max(scratch.height, H); }
    const sg = scratch.getContext('2d')!;
    const pass = (dx: number, color: string, items: { gx: number; gy: number; g: ReturnType<typeof ffaGlyph>; bold: boolean }[]) => {
      sg.globalCompositeOperation = 'source-over';
      sg.clearRect(0, 0, W, H);
      sg.imageSmoothingEnabled = smooth;
      for (const it of items) {
        const gl = it.g!;
        // A 1 px margin around the cell: some fonts' ink bleeds into the page's 2 px gutter.
        const sx = (gl.x - 1) * n, sy = gl.y * n, sw = (gl.w + 2) * n, sh = (lh + 1) * n;
        const dX = Math.round((it.gx - 1 + dx) * k), dY = Math.round((it.gy + dx) * k);
        const dW = Math.round((gl.w + 2) * k), dH = Math.round((lh + 1) * k);
        sg.drawImage(src, sx, sy, sw, sh, dX, dY, dW, dH);
        if (it.bold) sg.drawImage(src, sx, sy, sw, sh, dX + Math.max(1, Math.round(k)), dY, dW, dH);
      }
      sg.globalCompositeOperation = 'source-in';
      sg.fillStyle = color;
      sg.fillRect(0, 0, W, H);
      g.drawImage(scratch!, 0, 0, W, H, 0, 0, W, H);
    };
    for (const [color, items] of groups) {
      if (this.style.shadow) pass(1, 'rgba(0,0,0,.85)', items);
      pass(0, color, items);
    }
    if (key) {
      const copy = document.createElement('canvas');
      copy.width = W; copy.height = H;
      copy.getContext('2d')!.drawImage(c, 0, 0);
      textCache.put(key, copy);
    }
  }

  destroy() { live.delete(this.ref); this.canvas.remove(); this.label.remove(); }
}

export const FONT_CSS = `
.uia-btext { position: absolute; left: 0; top: 0; pointer-events: none; image-rendering: auto; }
.uia-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); clip-path: inset(50%); white-space: nowrap; }
.uia-bspan { position: relative; display: inline-block; vertical-align: middle; flex: none; }
.uia-bblock { position: relative; display: block; }
`;
