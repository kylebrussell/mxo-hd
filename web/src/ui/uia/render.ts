/**
 * Renders a decoded .uia widget tree (src/formats/uia.ts) as DOM: one absolutely positioned element per widget, in
 * the layout's design pixels (800×600), each placed relative to its parent widget's element. The art is the client's
 * own: image blocks become CSS backgrounds cut from the decoded UI textures (art.ts).
 *
 * Per class (states are the image block's state field):
 *   Button          0 normal, 4 disabled, 6 highlighted (hover), 8 pressed
 *   Check / Option  19 normal, 4 disabled, 6 highlighted, 8 pressed / checked
 *   Window          a nine-slice frame: 12 TL, 13 T, 14 TR, 7 L, 0 centre, 10 R, 1 BL, 3 B, 2 BR (corners at their
 *                   texel size, edges and centre stretched)
 *   Progress        0 background, 9 fill (cropped to the value)
 *   Slider          0 track, 11 thumb
 *   others          state 0 as the background; image blocks with keys are flip-books
 * Text: the widget's string id from stringtable_client, in the colour its first text style names in colormap.xml,
 * aligned by the record's alignment pair, at the size of its font class.
 */
import { UIA_FONT, UIA_SNAP, type UiaImage, type UiaLayout, type UiaWidget } from '../../formats/uia';
import { spriteStyle, type Rect, type UiArt, type UiTexture } from './art';
import { cssColor } from '../install/colormap';
import { BitmapText, type UiFonts } from './font';
import { uiScale } from '../prefs';

export interface UiaCtx {
  art: UiArt;
  str(id: number): string | undefined;
  /** CSS colour of a colormap.xml name, or undefined. */
  color(name: string): string | undefined;
  /** The client's bitmap fonts; without them text uses the system's Franklin Gothic. */
  fonts?: UiFonts;
}

export interface UiaNode {
  w: UiaWidget;
  el: HTMLElement;
  /** Current rect in design px (absolute, like the layout's own); differs from `w` after a resize. */
  cur: Rect;
  text?: HTMLElement;
  /** The bitmap text drawn in `text` (when the fonts are loaded). */
  btext?: BitmapText;
  fill?: HTMLElement;
  input?: HTMLInputElement;
  /** docs/PERF.md "HUD round 2": the last progress width and icon written (no CSSOM read or write when they hold). */
  fillWidth?: string;
  fillRgb?: number;
  iconUrl?: string;
}

/**
 * The client strings' inline markup: {c:RRGGBB}…{/c} colour, {b}…{/b} bold, {i}…{/i} italic (the only tags in
 * stringtable_client). Returns DOM nodes; plain text otherwise.
 */
export function richText(s: string): Node[] {
  const out: Node[] = [];
  const stack: HTMLElement[] = [];
  const add = (n: Node) => (stack.length ? stack[stack.length - 1].append(n) : out.push(n));
  const re = /\{(c:([0-9a-fA-F]{6})|\/c|b|\/b|i|\/i)\}/g;
  let last = 0;
  for (let m: RegExpExecArray | null; (m = re.exec(s)); last = re.lastIndex) {
    if (m.index > last) add(document.createTextNode(s.slice(last, m.index)));
    const tag = m[1];
    if (tag.startsWith('/')) { stack.pop(); continue; }
    const el = document.createElement(tag === 'b' ? 'b' : tag === 'i' ? 'i' : 'span');
    if (m[2]) el.style.color = '#' + m[2];
    add(el);
    stack.push(el);
  }
  if (last < s.length) add(document.createTextNode(s.slice(last)));
  return out;
}
const hasMarkup = (s: string) => /\{(c:[0-9a-fA-F]{6}|b|i)\}/.test(s);

/** Strips client inline rich-text tags ({c:RRGGBB}, {/c}, {b}, {/b}, {i}, {/i}) and normalizes CRLF for plain tooltips. */
export function stripUiMarkup(s: string): string {
  return s.replace(/\{(?:c:[0-9a-fA-F]{6}|\/c|\/?[bi])\}/g, '').replace(/\r\n?/g, '\n').trim();
}

/**
 * Fills printf-style parameters (%s, %d, %U, %1 …) in a client string, in order. A positional one with its type
 * (%1s, %2s: the faction members' "%1s (%2s) - L") is one parameter, taken by its number.
 */
export function fillParams(t: string, ...args: (string | number)[]): string {
  let i = 0;
  return t.replace(/%([1-9])[sdiuSDIU]|%[UuDdSsIi1-9]/g, (_, n?: string) => String((n ? args[Number(n) - 1] : args[i++]) ?? ''));
}

/** The string ids the layouts use as "no text" placeholders (" " and "0"). */
const BLANK_TEXT = new Set([0x01000003]);

export const UIA_CSS = `
.uia-view { position: absolute; left: 0; top: 0; transform-origin: 0 0; pointer-events: none; }
.uia-view * { box-sizing: border-box; }
.uia-w { position: absolute; background-repeat: repeat; }
.uia-w.uia-hit, .uia-w.uia-Window, .uia-w.uia-List, .uia-w.uia-TreeList, .uia-w.uia-EditText { pointer-events: auto; }
.uia-st { background-image: var(--n-i); background-size: var(--n-s); background-position: var(--n-p); cursor: pointer; }
.uia-st:hover { background-image: var(--h-i, var(--n-i)); background-size: var(--h-s, var(--n-s)); background-position: var(--h-p, var(--n-p)); }
.uia-st:active, .uia-st.on { background-image: var(--p-i, var(--n-i)); background-size: var(--p-s, var(--n-s)); background-position: var(--p-p, var(--n-p)); }
.uia-st.off { background-image: var(--d-i, var(--n-i)); background-size: var(--d-s, var(--n-s)); background-position: var(--d-p, var(--n-p)); cursor: default; }
.uia-piece { position: absolute; background-repeat: repeat; pointer-events: none; }
.uia-text { position: absolute; inset: 0; display: flex; overflow: hidden; white-space: pre-wrap; pointer-events: none;
  font-family: "Franklin Gothic Medium", "Franklin Gothic", "Arial Narrow", Arial, sans-serif; color: #fff; text-shadow: 0 0 2px #000, 0 0 1px #000; }
.uia-fill { position: absolute; left: 0; top: 0; bottom: 0; overflow: hidden; pointer-events: none; }
.uia-fill > i { position: absolute; left: 0; top: 0; display: block; background-repeat: repeat; }
.uia-w input.uia-input { position: absolute; inset: 0; width: 100%; height: 100%; background: transparent; border: 0; outline: 0; color: #fff; padding: 0 4px;
  font: 11px "Franklin Gothic Medium", "Arial Narrow", Arial, sans-serif; pointer-events: auto; }
.uia-text-b { padding: 0 !important; display: block; text-shadow: none; }
.uia-move { cursor: move; pointer-events: auto; }
.uia-noscrollbar { scrollbar-width: none; }
.uia-noscrollbar::-webkit-scrollbar { display: none; }
.uia-hidden { display: none !important; }
.uia-flip { inset: 0; width: 100%; height: 100%; }
`;

const STATE_SETS: Record<string, Record<string, number[]>> = {
  Button: { n: [0], d: [4], h: [6], p: [8] },
  Check: { n: [19, 4], d: [4], h: [6], p: [8] },
  Option: { n: [19, 4], d: [4], h: [6], p: [8] },
};
const FRAME: [number, string][] = [[12, 'tl'], [13, 't'], [14, 'tr'], [7, 'l'], [0, 'c'], [10, 'r'], [1, 'bl'], [3, 'b'], [2, 'br']];

export class UiaView {
  readonly el: HTMLElement;
  readonly nodes: UiaNode[] = [];
  /** Design-space bounds of the rendered roots. */
  readonly box: Rect;
  private byName = new Map<string, UiaNode[]>();
  private anims: FlipBook[] = [];
  private timer: ReturnType<typeof setInterval> | undefined;
  private scrollStops: (() => void)[] = [];
  private destroyed = false;

  constructor(readonly layout: UiaLayout, readonly ctx: UiaCtx, roots: UiaWidget[], readonly id: string) {
    const xs = roots.map((r) => r.x), ys = roots.map((r) => r.y);
    const x0 = Math.min(...xs), y0 = Math.min(...ys);
    const x1 = Math.max(...roots.map((r) => r.x + r.w)), y1 = Math.max(...roots.map((r) => r.y + r.h));
    this.box = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    this.el = document.createElement('div');
    this.el.className = 'uia-view';
    this.el.dataset.layout = id;
    this.el.style.width = this.box.w + 'px';
    this.el.style.height = this.box.h + 'px';
    for (const r of roots) this.build(r, this.el, x0, y0);
    if (this.anims.length) { views.add(this); this.startFlipBooks(); }
  }

  /**
   * docs/PERF.md "HUD round 1": a flip-book's frame change redrew the page (a background moved inside the document's
   * layer: a paint of the whole layer and a re-layerization, several times a second for the toolbar's 22 empty slots).
   * Drawn into its own small canvas instead, a frame change is a canvas update the compositor takes as it is.
   */
  private startFlipBooks() {
    clearInterval(this.timer);
    const canvas = flipBooksInCanvas();
    for (const a of this.anims) { if (canvas) toCanvas(a); else fromCanvas(a); }
    this.tick(true); // the first frames now, not a blank canvas until the timer's first tick
    this.timer = setInterval(() => this.tick(), 50);
  }

  node(name: string): UiaNode | undefined { return this.byName.get(name.toLowerCase())?.[0]; }
  all(name: string): UiaNode[] { return this.byName.get(name.toLowerCase()) ?? []; }
  has(name: string) { return this.byName.has(name.toLowerCase()); }

  /** Sets a widget's text (creating the text element if the layout had none). */
  text(name: string, s: string, color?: string) {
    const n = this.node(name);
    if (!n) return;
    if (!n.text) n.text = this.textEl(n);
    if (n.btext) { n.btext.set(s, color); n.text.dataset.src = s; return; }
    if (n.text.dataset.src !== s) {
      n.text.dataset.src = s;
      if (hasMarkup(s)) n.text.replaceChildren(...richText(s)); else n.text.textContent = s;
    }
    if (color) n.text.style.color = color;
  }
  /** The widget's own client string (its layout text id), with parameters filled and markup applied. */
  textParams(name: string, ...args: (string | number)[]) {
    const n = this.node(name);
    const t = n && this.ctx.str(n.w.textId);
    if (t) this.text(name, fillParams(t, ...args));
  }
  show(name: string, v: boolean) { for (const n of this.all(name)) n.el.classList.toggle('uia-hidden', !v); }
  /** Progress fill (0..1): the fill image is cropped, not squeezed, as the client's bars are. */
  progress(name: string, frac: number) {
    const n = this.node(name);
    if (!n?.fill) return;
    const w = `${Math.max(0, Math.min(1, frac)) * 100}%`;
    if (n.fillWidth !== w) { n.fill.style.width = w; n.fillWidth = w; }
  }
  /** Multiplies a Progress widget's fill texture (state 9) by an RGB tint (client.dll CUIProgressBar::SetColor 0x13). */
  progressColor(name: string, rgb: number) {
    const n = this.node(name);
    if (!n?.fill) return;
    rgb &= 0xffffff;
    const hex = '#' + rgb.toString(16).padStart(6, '0');
    const im = this.img(n.w, 9);
    const tex = im ? this.ctx.art.get(im.rid) : undefined;
    if (n.fillRgb === rgb && (!tex || n.fill.dataset.tinted === hex)) return;
    n.fillRgb = rgb;
    n.fill.dataset.color = hex;
    const inner = n.fill.firstElementChild as HTMLElement | null;
    if (!inner) return;
    if (tex) {
      inner.style.backgroundImage = `url("${this.ctx.art.tinted(tex, rgb)}")`;
      n.fill.dataset.tinted = hex;
    } else if (!im) {
      inner.style.background = hex;
    }
  }
  checked(name: string, v: boolean) { this.node(name)?.el.classList.toggle('on', v); }
  disabled(name: string, v: boolean) { this.node(name)?.el.classList.toggle('off', v); }
  /** Puts an icon (data/blob URL) on a widget, scaled to its box. */
  icon(name: string, url: string | undefined) {
    const n = this.node(name);
    if (!n) return;
    if (n.iconUrl === (url ?? '')) return;
    n.iconUrl = url ?? '';
    const v = url ? `url("${url}")` : '';
    if (n.el.style.backgroundImage !== v) { n.el.style.backgroundImage = v; n.el.style.backgroundSize = '100% 100%'; n.el.style.backgroundRepeat = 'no-repeat'; n.el.style.backgroundPosition = '0 0'; }
  }
  onClick(name: string, f: (e: MouseEvent) => void) {
    for (const n of this.all(name)) { n.el.classList.add('uia-hit'); n.el.addEventListener('click', (e) => { if (!n.el.classList.contains('off')) f(e); }); }
  }
  /** Moves a widget's element (design px, absolute like the layout's own rects). */
  rect(name: string, r: Partial<Rect>) {
    const n = this.node(name);
    if (!n) return;
    const p = n.w.parent && this.nodes.includes(this.node(n.w.parent.name)!) ? n.w.parent : undefined;
    if (r.x != null) n.el.style.left = r.x - (p ? p.x : this.box.x) + 'px';
    if (r.y != null) n.el.style.top = r.y - (p ? p.y : this.box.y) + 'px';
    if (r.w != null) n.el.style.width = r.w + 'px';
    if (r.h != null) n.el.style.height = r.h + 'px';
  }
  /** A DOM container for live content inside a widget (lists, chat lines, the map canvas). */
  content(name: string, cls = ''): HTMLElement | undefined {
    const n = this.node(name);
    if (!n) return;
    let c = n.el.querySelector(':scope > .uia-content') as HTMLElement | null;
    if (!c) {
      c = document.createElement('div');
      c.className = 'uia-content ' + cls;
      Object.assign(c.style, { position: 'absolute', inset: '0', overflow: 'auto', pointerEvents: 'auto' });
      n.el.append(c);
    }
    return c;
  }

  /**
   * Makes a layout Slider scroll `scroller` (a list's content element): the thumb follows the scroll position, can be
   * dragged, the track pages, and the slider's own arrow buttons (its child Buttons) step. The browser's scrollbar is
   * hidden, so the client's art is the only scrollbar.
   */
  bindScroll(sliderName: string, scroller: HTMLElement) {
    const n = this.node(sliderName);
    if (!n) return;
    scroller.classList.add('uia-noscrollbar');
    n.el.classList.add('uia-hit', 'uia-scroll');
    const thumbEl = () => n.el.querySelector(':scope > .uia-thumb') as HTMLElement | null;
    const max = () => Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const syncNow = () => {
      const t = thumbEl();
      if (!t) return;
      const room = Math.max(0, n.cur.h - t.offsetHeight);
      t.style.top = (max() > 0 ? Math.round((scroller.scrollTop / max()) * room) : 0) + 'px';
    };
    let raf = 0;
    const sync = () => {
      if (this.destroyed || raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (this.destroyed) return;
        syncNow();
      });
    };
    const onScroll = () => sync();
    scroller.addEventListener('scroll', onScroll);
    const ro = new ResizeObserver(sync);
    ro.observe(scroller);
    const mo = new MutationObserver(sync);
    mo.observe(scroller, { childList: true });
    this.scrollStops.push(() => {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      scroller.removeEventListener('scroll', onScroll);
      ro.disconnect();
      mo.disconnect();
    });
    n.el.addEventListener('pointerdown', (e) => {
      const t = thumbEl();
      if (!t || (e.target as HTMLElement).closest('.uia-st')) return;
      e.preventDefault(); e.stopPropagation();
      const s = uiScale();
      if (e.target === t) {
        const y0 = e.clientY, top0 = scroller.scrollTop, room = Math.max(1, n.cur.h - t.offsetHeight);
        const move = (m: PointerEvent) => { scroller.scrollTop = top0 + ((m.clientY - y0) / s / room) * max(); };
        const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
        addEventListener('pointermove', move); addEventListener('pointerup', up);
      } else {
        const r = n.el.getBoundingClientRect(), tr = t.getBoundingClientRect();
        scroller.scrollTop += (e.clientY < tr.top ? -1 : 1) * scroller.clientHeight * 0.9;
        void r;
      }
    });
    for (const cw of n.w.children) {
      if (cw.className !== 'Button') continue;
      const up = cw.y < n.w.y + n.w.h / 2;
      this.onClick(cw.name, () => { scroller.scrollTop += (up ? -1 : 1) * 30; });
    }
    syncNow();
  }

  /**
   * Resizes a widget (design px) and lays its subtree out again by the children's SnapTo corners, as the client does
   * for its resizable ("Resz") windows: each child's top-left keeps its distance to the parent point SnapTo_TopLeft
   * names, its bottom-right to the point SnapTo_BottomRight names (0: the size stays). Art is redrawn at the new size.
   */
  resize(name: string, w: number, h: number) {
    const n = this.node(name);
    if (!n) return;
    const before = { ...n.cur };
    n.cur = { ...n.cur, w: Math.round(w), h: Math.round(h) };
    this.applyRect(n);
    this.relayoutChildren(n, before);
  }

  /** Moves and/or resizes a widget (design px) and re-lays out its children by their SnapTo corners. */
  setRect(name: string, rect: Rect) {
    const n = this.node(name);
    if (!n) return;
    const before = { ...n.cur };
    n.cur = { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.w), h: Math.round(rect.h) };
    this.applyRect(n);
    this.relayoutChildren(n, before);
  }

  private relayoutChildren(p: UiaNode, before: Rect) {
    const after = p.cur;
    for (const cw of p.w.children) {
      const c = this.nodes.find((x) => x.w === cw);
      if (!c) continue;
      const old = { ...c.cur };
      const r = snapRect(old, before, after, cw.snapTL, cw.snapBR);
      c.cur = r;
      this.applyRect(c, p);
      this.relayoutChildren(c, old);
    }
  }

  private applyRect(n: UiaNode, parent?: UiaNode) {
    const p = parent ?? (n.w.parent ? this.nodes.find((x) => x.w === n.w.parent) : undefined);
    const ox = p ? p.cur.x : this.box.x, oy = p ? p.cur.y : this.box.y;
    Object.assign(n.el.style, { left: n.cur.x - ox + 'px', top: n.cur.y - oy + 'px', width: Math.max(0, n.cur.w) + 'px', height: Math.max(0, n.cur.h) + 'px' });
    // the widget's flip-books (on it, or on a translucent layer in it) are re-made by the re-skin below
    this.anims = this.anims.filter((a) => a.el !== n.el && a.el.parentNode !== n.el);
    if (n.el.querySelector(':scope > .uia-piece, :scope > .uia-fill')) {
      for (const k of n.el.querySelectorAll(':scope > .uia-piece, :scope > .uia-fill')) k.remove();
      n.el.style.backgroundImage = ''; n.el.style.background = '';
      this.skin(n);
    } else if (n.el.style.backgroundImage || n.el.classList.contains('uia-st')) this.skin(n);
    n.btext?.resize(n.cur.w, n.cur.h);
  }

  destroy() {
    this.destroyed = true;
    if (this.timer) clearInterval(this.timer);
    for (const stop of this.scrollStops) stop();
    this.scrollStops = [];
    views.delete(this);
    this.el.remove();
  }

  // ------------------------------------------------------------------ building
  private build(w: UiaWidget, parentEl: HTMLElement, ox: number, oy: number) {
    const el = document.createElement('div');
    el.className = `uia-w uia-${w.className}`;
    el.dataset.name = w.name;
    Object.assign(el.style, { left: w.x - ox + 'px', top: w.y - oy + 'px', width: Math.max(0, w.w) + 'px', height: Math.max(0, w.h) + 'px' });
    const node: UiaNode = { w, el, cur: { x: w.x, y: w.y, w: w.w, h: w.h } };
    this.nodes.push(node);
    const key = w.name.toLowerCase();
    const list = this.byName.get(key);
    if (list) list.push(node); else this.byName.set(key, [node]);
    if (w.action === 'Move') el.classList.add('uia-move');
    // Stock .uia Tooltip_ID (+0x70, client.dll 0x628b93f0 -> CUIWidget::SetToolTip 0x62434560).
    if (w.helpId) {
      const tip = this.ctx.str(w.helpId);
      if (tip) {
        const clean = stripUiMarkup(tip);
        if (clean) el.title = clean;
      }
    }
    this.skin(node);
    if (w.className === 'EditText') {
      const input = document.createElement('input');
      input.className = 'uia-input';
      input.maxLength = 250;
      const c = w.styles[0] && this.ctx.color(w.styles[0]);
      if (c) input.style.color = c;
      el.append(input);
      node.input = input;
    } else if (w.textId && !BLANK_TEXT.has(w.textId)) {
      const s = this.ctx.str(w.textId);
      if (s && s.trim()) {
        node.text = this.textEl(node);
        node.text.dataset.src = s;
        const shown = s.replace(/%[UuDdSsIi1-9]/g, '');
        if (node.btext) node.btext.set(shown);
        else if (hasMarkup(s)) node.text.replaceChildren(...richText(shown)); else node.text.textContent = s;
      }
    }
    parentEl.append(el);
    for (const c of w.children) this.build(c, el, w.x, w.y);
  }

  private textEl(n: UiaNode): HTMLElement {
    const w = n.w;
    const t = document.createElement('span');
    t.className = 'uia-text';
    const f = UIA_FONT[w.font] ?? UIA_FONT[0];
    t.style.fontSize = f.px + 'px';
    t.style.lineHeight = f.line + 'px';
    t.style.justifyContent = w.hAlign === 1 ? 'flex-start' : w.hAlign === 2 ? 'flex-end' : 'center';
    t.style.textAlign = w.hAlign === 1 ? 'left' : w.hAlign === 2 ? 'right' : 'center';
    t.style.alignItems = w.vAlign === 5 ? 'flex-start' : w.vAlign === 6 ? 'flex-end' : 'center';
    const pad = w.params[5] ?? 0; // 0x14: text inset (0/2/4 px)
    if (pad && pad < 16) t.style.padding = `0 ${pad}px`;
    const c = w.styles[0] && this.ctx.color(w.styles[0]);
    if (c) t.style.color = c;
    n.el.append(t);
    const fonts = this.ctx.fonts;
    if (fonts) {
      t.classList.add('uia-text-b');
      // Multi-line when the box holds most of two lines (Target_Label_Name is 28 px for 15 px lines); otherwise one
      // line, clipped like the client's labels.
      const wrap = w.h >= 1.6 * fonts.lineHeight(w.font);
      n.btext = new BitmapText(fonts, t, { font: UIA_FONT[w.font] ? w.font : 0, color: c || '#fff', hAlign: w.hAlign || 3, vAlign: w.vAlign || 7, wrap, pad: pad && pad < 16 ? pad : 0 }, { w: Math.max(1, w.w), h: Math.max(1, w.h) });
    }
    return t;
  }

  private img(w: UiaWidget, state: number): UiaImage | undefined {
    return w.images.find((i) => i.state === state && i.rid && i.src.w > 0 && i.src.h > 0);
  }

  /** An image block with no texture but corner colours (tl, tr, br, bl ARGB): a flat or gradient fill. */
  private fill(w: UiaWidget, state: number): string | undefined {
    const im = w.images.find((i) => i.state === state && !i.rid);
    if (!im) return;
    const [tl, tr, br, bl] = im.colors;
    if (im.colors.every((c) => c === 0xffffffff) || im.colors.every((c) => c >>> 24 === 0)) return;
    if (tl === tr && bl === br && tl === bl) return cssColor(tl);
    if (tl === bl && tr === br) return `linear-gradient(to right, ${cssColor(tl)}, ${cssColor(tr)})`;
    if (tl === tr && bl === br) return `linear-gradient(to bottom, ${cssColor(tl)}, ${cssColor(bl)})`;
    return `linear-gradient(to bottom right, ${cssColor(tl)}, ${cssColor(br)})`;
  }

  private skin(n: UiaNode) {
    const { w, el } = n;
    const W = n.cur.w, H = n.cur.h;
    const art = this.ctx.art;
    const states = STATE_SETS[w.className];
    if (states) {
      el.classList.add('uia-st', 'uia-hit');
      for (const [k, order] of Object.entries(states)) {
        const im = order.map((s) => this.img(w, s)).find(Boolean);
        if (!im) continue;
        const tex = art.get(im.rid);
        if (!tex) continue;
        const st = spriteStyle(tex, im.src, W, H);
        el.style.setProperty(`--${k}-i`, `url("${tex.url}")`);
        el.style.setProperty(`--${k}-s`, st.size);
        el.style.setProperty(`--${k}-p`, st.position);
      }
      return;
    }
    if (w.className === 'Window') { this.frame(n); return; }
    if (w.className === 'Progress') {
      // a block with no texture draws its corner colours (Splash_Progress: black, a blue left-to-right fade)
      const bg = this.img(w, 0);
      if (bg) this.paint(el, bg, W, H);
      else { const f = this.fill(w, 0); if (f) el.style.background = f; }
      const fill = document.createElement('div');
      fill.className = 'uia-fill';
      fill.style.width = '0%';
      const im = this.img(w, 9);
      const inner = document.createElement('i');
      inner.style.width = W + 'px';
      inner.style.height = H + 'px';
      if (im) this.paint(inner, im, W, H);
      else { const f = this.fill(w, 9); if (f) inner.style.background = f; }
      fill.append(inner);
      el.append(fill);
      n.fill = fill;
      return;
    }
    if (w.className === 'Slider') {
      const track = this.img(w, 0);
      if (track) this.paint(el, track, W, H);
      const thumb = this.img(w, 11);
      if (thumb) {
        const t = document.createElement('div');
        t.className = 'uia-piece uia-thumb';
        Object.assign(t.style, { left: '0', top: '0', width: W + 'px', height: thumb.src.h + 'px' });
        this.paint(t, thumb, W, thumb.src.h);
        el.append(t);
      }
      return;
    }
    // FX widgets name a particle effect (an id outside the rezmap, not drawn); the few that carry a textured image
    // block with flip-book keys (CUIFX-Code / -Codeswap) are drawn as their animation below, like any other widget.
    const im = this.img(w, 0);
    if (im) this.paint(el, im, W, H);
    else { const f = this.fill(w, 0); if (f) el.style.background = f; }
  }

  /** Draws one image block onto an element: background cut from the texture, alpha from the block's colour, flip-book keys. */
  private paint(el: HTMLElement, im: UiaImage, dw: number, dh: number) {
    const tex = this.ctx.art.get(im.rid);
    if (!tex) return;
    const st = spriteStyle(tex, im.src, dw, dh);
    // The block's corner colours (tl, tr, br, bl ARGB) tint the texture: RGB multiplies it, alpha fades it.
    const [tl, tr, br, bl] = im.colors;
    const rgb = tl & 0xffffff;
    const url = im.colors.every((c) => (c & 0xffffff) === rgb) ? this.ctx.art.tinted(tex, rgb) : tex.url;
    el.style.backgroundImage = `url("${url}")`;
    el.style.backgroundSize = st.size;
    el.style.backgroundPosition = st.position;
    const a = (c: number) => +((c >>> 24) / 255).toFixed(3);
    if (im.colors.some((c) => c >>> 24 !== 255)) {
      // Translucent art: its own layer so the widget's children keep full opacity.
      const layer = document.createElement('div');
      layer.className = 'uia-piece';
      Object.assign(layer.style, { inset: '0', backgroundImage: el.style.backgroundImage, backgroundSize: st.size, backgroundPosition: st.position });
      if (a(tl) === a(tr) && a(tr) === a(br) && a(br) === a(bl)) layer.style.opacity = String(a(tl));
      else {
        const m = a(tl) === a(bl) && a(tr) === a(br) ? `linear-gradient(to right, rgba(0,0,0,${a(tl)}), rgba(0,0,0,${a(tr)}))`
          : `linear-gradient(to bottom, rgba(0,0,0,${a(tl)}), rgba(0,0,0,${a(bl)}))`;
        layer.style.maskImage = m;
        (layer.style as any).webkitMaskImage = m;
      }
      el.style.backgroundImage = '';
      el.prepend(layer);
      el = layer;
    }
    if (im.keys.length > 1) {
      const fw = im.frame.w || im.src.w, fh = im.frame.h || im.src.h;
      const total = im.keys.reduce((s, k) => s + Math.max(1, k.ms), 0);
      const fb: FlipBook = { el, img: { ...im, src: { ...im.src, w: fw, h: fh } }, w: dw, h: dh, t0: performance.now(), total, url: el.style.backgroundImage, size: st.size, tex, rgb: url === tex.url ? 0xffffff : rgb };
      this.anims.push(fb);
      // a widget re-skinned after a resize: the view already runs its flip-books
      if (views.has(this) && flipBooksInCanvas()) { toCanvas(fb); this.tick(true); }
    }
  }

  private tick(all = false) {
    if (!all && typeof document !== 'undefined' && document.hidden) return;
    const now = performance.now();
    for (const a of this.anims) {
      if (!all && !a.el.isConnected) continue;
      const k = flipKeyAt(a.img.keys, a.total, now - a.t0);
      // docs/PERF.md: only when the frame changed (every 50 ms for every flip-book was the HUD's top self time)
      if (a.shown === k) continue;
      const tex = this.ctx.art.get(a.img.rid);
      if (!tex) continue;
      a.shown = k;
      if (a.cv) {
        const g = a.g;
        if (!g) continue;
        const src = a.rgb === 0xffffff ? tex.canvas : this.ctx.art.tintedCanvas(tex, a.rgb);
        // cells past the texture's edge wrap, as the background's repeat (the client's texture addressing) did
        const sx = ((k.sx % tex.width) + tex.width) % tex.width, sy = ((k.sy % tex.height) + tex.height) % tex.height;
        g.drawImage(src, sx, sy, a.cv.width, a.cv.height, 0, 0, a.cv.width, a.cv.height);
        continue;
      }
      const st = spriteStyle(tex, { x: k.sx, y: k.sy, w: a.img.src.w, h: a.img.src.h }, a.w, a.h);
      a.el.style.backgroundPosition = st.position;
      a.el.style.backgroundSize = st.size;
    }
  }

  /** Nine-slice window frame from the Window's image blocks. */
  private frame(n: UiaNode) {
    const { w, el } = n;
    const p: Record<string, UiaImage | undefined> = {};
    const fills: Record<string, string | undefined> = {};
    for (const [s, k] of FRAME) { p[k] = this.img(w, s); if (!p[k]) fills[k] = this.fill(w, s); }
    const wOf = (...ks: string[]) => Math.max(0, ...ks.map((k) => p[k]?.src.w ?? 0));
    const hOf = (...ks: string[]) => Math.max(0, ...ks.map((k) => p[k]?.src.h ?? 0));
    const L = wOf('tl', 'l', 'bl'), R = wOf('tr', 'r', 'br'), T = hOf('tl', 't', 'tr'), B = hOf('bl', 'b', 'br');
    const W = n.cur.w, H = n.cur.h;
    const place: Record<string, Rect> = {
      tl: { x: 0, y: 0, w: p.tl?.src.w ?? L, h: p.tl?.src.h ?? T },
      t: { x: L, y: 0, w: W - L - R, h: p.t?.src.h ?? T },
      tr: { x: W - (p.tr?.src.w ?? R), y: 0, w: p.tr?.src.w ?? R, h: p.tr?.src.h ?? T },
      l: { x: 0, y: T, w: p.l?.src.w ?? L, h: H - T - B },
      c: { x: L, y: T, w: W - L - R, h: H - T - B },
      r: { x: W - (p.r?.src.w ?? R), y: T, w: p.r?.src.w ?? R, h: H - T - B },
      bl: { x: 0, y: H - (p.bl?.src.h ?? B), w: p.bl?.src.w ?? L, h: p.bl?.src.h ?? B },
      b: { x: L, y: H - (p.b?.src.h ?? B), w: W - L - R, h: p.b?.src.h ?? B },
      br: { x: W - (p.br?.src.w ?? R), y: H - (p.br?.src.h ?? B), w: p.br?.src.w ?? R, h: p.br?.src.h ?? B },
    };
    // A centre-only window (one image) is a plain stretched background.
    const only = Object.entries(p).filter(([, v]) => v);
    if (only.length === 1 && only[0][0] === 'c' && !Object.values(fills).some(Boolean)) { this.paint(el, only[0][1]!, W, H); return; }
    const frag = document.createDocumentFragment();
    for (const [, k] of FRAME) {
      const im = p[k];
      const r = place[k];
      if ((!im && !fills[k]) || r.w <= 0 || r.h <= 0) continue;
      const d = document.createElement('div');
      d.className = 'uia-piece uia-' + k;
      Object.assign(d.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' });
      if (im) this.paint(d, im, r.w, r.h); else d.style.background = fills[k]!;
      frag.append(d);
    }
    el.prepend(frag);
  }
}

/** A flip-book image block on an element: its keys and drawn size, and (canvas mode) the canvas it is drawn into. */
interface FlipBook {
  el: HTMLElement; img: UiaImage; w: number; h: number; t0: number; total: number; shown?: unknown;
  /** The element's own background (the sheet) and its size, as paint() set them; the sheet's tint (white: none). */
  url: string; size: string; tex: UiTexture; rgb: number;
  cv?: HTMLCanvasElement;
  /** The canvas's context, drawing in 'copy' mode (each frame replaces the last: no clear). */
  g?: CanvasRenderingContext2D | null;
}

/** Live views with flip-books, for setFlipBooksInCanvas. */
const views = new Set<UiaView>();
let flipMode: boolean | undefined;
/** Whether flip-books are drawn into canvases: `?uiaflip=0` (or setFlipBooksInCanvas(false)) moves backgrounds. */
export function flipBooksInCanvas(): boolean {
  if (flipMode === undefined) flipMode = typeof location === 'undefined' || new URLSearchParams(location.search).get('uiaflip') !== '0';
  return flipMode && typeof document !== 'undefined';
}
/** Switches every live view's flip-books between canvases and moving backgrounds (same-page A/B). */
export function setFlipBooksInCanvas(on: boolean) {
  flipMode = on;
  for (const v of views) (v as unknown as { startFlipBooks(): void }).startFlipBooks();
}

/** The key a flip-book shows `t` ms into its cycle: each key holds for its ms (at least 1), cycling over their sum. */
export function flipKeyAt<K extends { ms: number }>(keys: readonly K[], total: number, t: number): K {
  let r = ((t % total) + total) % total;
  let k = keys[0];
  for (const key of keys) { k = key; r -= Math.max(1, key.ms); if (r < 0) break; }
  return k;
}

/** A canvas in place of the element's background (a uia-piece, so a resize re-skins it), drawn on key changes. */
function toCanvas(a: FlipBook) {
  if (a.cv) return;
  const cv = document.createElement('canvas');
  cv.className = 'uia-piece uia-flip';
  // one canvas pixel per texel of a cell; CSS scales it to the widget like the background was
  cv.width = Math.max(1, a.img.src.w); cv.height = Math.max(1, a.img.src.h);
  a.el.prepend(cv);
  a.el.style.backgroundImage = 'none';
  a.g = cv.getContext('2d');
  if (a.g) a.g.globalCompositeOperation = 'copy';
  a.cv = cv; a.shown = undefined;
}
function fromCanvas(a: FlipBook) {
  if (!a.cv) return;
  a.cv.remove(); a.cv = undefined; a.g = undefined;
  a.el.style.backgroundImage = a.url;
  a.el.style.backgroundSize = a.size;
  a.shown = undefined;
}

/** A child's rect after its parent went from `before` to `after` (all absolute design px), by its SnapTo corners. */
export function snapRect(r: Rect, before: Rect, after: Rect, snapTL: number, snapBR: number): Rect {
  const tl = UIA_SNAP[snapTL] ?? UIA_SNAP[0], br = UIA_SNAP[snapBR] ?? UIA_SNAP[0];
  const mapX = (x: number, h: string) => h === 'r' ? after.x + after.w - (before.x + before.w - x) : h === 'c' ? after.x + after.w / 2 + (x - (before.x + before.w / 2)) : after.x + (x - before.x);
  const mapY = (y: number, v: string) => v === 'b' ? after.y + after.h - (before.y + before.h - y) : v === 'm' ? after.y + after.h / 2 + (y - (before.y + before.h / 2)) : after.y + (y - before.y);
  const x = Math.round(mapX(r.x, tl.h)), y = Math.round(mapY(r.y, tl.v));
  const x2 = br.h ? Math.round(mapX(r.x + r.w, br.h)) : x + r.w;
  const y2 = br.v ? Math.round(mapY(r.y + r.h, br.v)) : y + r.h;
  return { x, y, w: Math.max(0, x2 - x), h: Math.max(0, y2 - y) };
}

/** Renders the named roots of a layout (all roots when `roots` is omitted). */
export function renderUia(layout: UiaLayout, ctx: UiaCtx, id: string, roots?: string[]): UiaView {
  const picked = roots ? roots.map((n) => layout.roots.find((r) => r.name.toLowerCase() === n.toLowerCase())).filter((r): r is UiaWidget => !!r) : layout.roots;
  if (!picked.length) throw new Error(`${id}: none of the roots ${roots?.join(', ')} are in the layout`);
  return new UiaView(layout, ctx, picked, id);
}

/** Every texture rid a layout draws. */
/** The (texture, tint) pairs a layout paints with one RGB tint other than white (UiArt.tinted's inputs). */
export function layoutTints(layout: UiaLayout): [number, number][] {
  const out = new Map<string, [number, number]>();
  for (const w of layout.widgets) for (const i of w.images) {
    if (!i.rid || !i.colors?.length) continue;
    const rgb = i.colors[0] & 0xffffff;
    if (rgb === 0xffffff || !i.colors.every((c) => (c & 0xffffff) === rgb)) continue;
    out.set((i.rid >>> 0) + ':' + rgb, [i.rid >>> 0, rgb]);
  }
  return [...out.values()];
}

export function layoutTextures(layout: UiaLayout): number[] {
  const out = new Set<number>();
  for (const w of layout.widgets) for (const i of w.images) if (i.rid) out.add(i.rid >>> 0);
  return [...out];
}
