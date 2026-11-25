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
import { UIA_FONT, type UiaImage, type UiaLayout, type UiaWidget } from '../../formats/uia';
import { spriteStyle, type Rect, type UiArt } from './art';
import { cssColor } from '../install/colormap';

export interface UiaCtx {
  art: UiArt;
  str(id: number): string | undefined;
  /** CSS colour of a colormap.xml name, or undefined. */
  color(name: string): string | undefined;
}

export interface UiaNode {
  w: UiaWidget;
  el: HTMLElement;
  text?: HTMLElement;
  fill?: HTMLElement;
  input?: HTMLInputElement;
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

/** Fills printf-style parameters (%s, %d, %U, %1 …) in a client string, in order. */
export function fillParams(t: string, ...args: (string | number)[]): string {
  let i = 0;
  return t.replace(/%[UuDdSsIi1-9]/g, () => String(args[i++] ?? ''));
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
.uia-move { cursor: move; pointer-events: auto; }
.uia-hidden { display: none !important; }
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
  private anims: { el: HTMLElement; img: UiaImage; w: number; h: number; t0: number; total: number }[] = [];
  private timer: ReturnType<typeof setInterval> | undefined;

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
    if (this.anims.length) this.timer = setInterval(() => this.tick(), 50);
  }

  node(name: string): UiaNode | undefined { return this.byName.get(name.toLowerCase())?.[0]; }
  all(name: string): UiaNode[] { return this.byName.get(name.toLowerCase()) ?? []; }
  has(name: string) { return this.byName.has(name.toLowerCase()); }

  /** Sets a widget's text (creating the text element if the layout had none). */
  text(name: string, s: string, color?: string) {
    const n = this.node(name);
    if (!n) return;
    if (!n.text) n.text = this.textEl(n);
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
    n.fill.style.width = `${Math.max(0, Math.min(1, frac)) * 100}%`;
  }
  checked(name: string, v: boolean) { this.node(name)?.el.classList.toggle('on', v); }
  disabled(name: string, v: boolean) { this.node(name)?.el.classList.toggle('off', v); }
  /** Puts an icon (data/blob URL) on a widget, scaled to its box. */
  icon(name: string, url: string | undefined) {
    const n = this.node(name);
    if (!n) return;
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

  destroy() { if (this.timer) clearInterval(this.timer); this.el.remove(); }

  // ------------------------------------------------------------------ building
  private build(w: UiaWidget, parentEl: HTMLElement, ox: number, oy: number) {
    const el = document.createElement('div');
    el.className = `uia-w uia-${w.className}`;
    el.dataset.name = w.name;
    Object.assign(el.style, { left: w.x - ox + 'px', top: w.y - oy + 'px', width: Math.max(0, w.w) + 'px', height: Math.max(0, w.h) + 'px' });
    const node: UiaNode = { w, el };
    this.nodes.push(node);
    const key = w.name.toLowerCase();
    const list = this.byName.get(key);
    if (list) list.push(node); else this.byName.set(key, [node]);
    if (w.action === 'Move') el.classList.add('uia-move');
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
      if (s && s.trim()) { node.text = this.textEl(node); node.text.dataset.src = s; if (hasMarkup(s)) node.text.replaceChildren(...richText(s.replace(/%[UuDdSsIi1-9]/g, ''))); else node.text.textContent = s; }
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
    const art = this.ctx.art;
    const states = STATE_SETS[w.className];
    if (states) {
      el.classList.add('uia-st', 'uia-hit');
      for (const [k, order] of Object.entries(states)) {
        const im = order.map((s) => this.img(w, s)).find(Boolean);
        if (!im) continue;
        const tex = art.get(im.rid);
        if (!tex) continue;
        const st = spriteStyle(tex, im.src, w.w, w.h);
        el.style.setProperty(`--${k}-i`, `url("${tex.url}")`);
        el.style.setProperty(`--${k}-s`, st.size);
        el.style.setProperty(`--${k}-p`, st.position);
      }
      return;
    }
    if (w.className === 'Window') { this.frame(n); return; }
    if (w.className === 'Progress') {
      const bg = this.img(w, 0);
      if (bg) this.paint(el, bg, w.w, w.h);
      const fill = document.createElement('div');
      fill.className = 'uia-fill';
      fill.style.width = '0%';
      const im = this.img(w, 9);
      const inner = document.createElement('i');
      inner.style.width = w.w + 'px';
      inner.style.height = w.h + 'px';
      if (im) this.paint(inner, im, w.w, w.h);
      fill.append(inner);
      el.append(fill);
      n.fill = fill;
      return;
    }
    if (w.className === 'Slider') {
      const track = this.img(w, 0);
      if (track) this.paint(el, track, w.w, w.h);
      const thumb = this.img(w, 11);
      if (thumb) {
        const t = document.createElement('div');
        t.className = 'uia-piece';
        Object.assign(t.style, { left: '0', top: '0', width: w.w + 'px', height: thumb.src.h + 'px' });
        this.paint(t, thumb, w.w, thumb.src.h);
        el.append(t);
      }
      return;
    }
    if (w.className === 'FX') return; // particle effects (fx.pkb) are not part of the UI art
    const im = this.img(w, 0);
    if (im) this.paint(el, im, w.w, w.h);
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
      this.anims.push({ el, img: { ...im, src: { ...im.src, w: fw, h: fh } }, w: dw, h: dh, t0: performance.now(), total });
    }
  }

  private tick() {
    const now = performance.now();
    for (const a of this.anims) {
      if (!a.el.isConnected) continue;
      let t = (now - a.t0) % a.total;
      let k = a.img.keys[0];
      for (const key of a.img.keys) { k = key; t -= Math.max(1, key.ms); if (t < 0) break; }
      const tex = this.ctx.art.get(a.img.rid);
      if (!tex) continue;
      a.el.style.backgroundPosition = spriteStyle(tex, { x: k.sx, y: k.sy, w: a.img.src.w, h: a.img.src.h }, a.w, a.h).position;
      a.el.style.backgroundSize = spriteStyle(tex, { x: k.sx, y: k.sy, w: a.img.src.w, h: a.img.src.h }, a.w, a.h).size;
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
    const W = w.w, H = w.h;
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

/** Renders the named roots of a layout (all roots when `roots` is omitted). */
export function renderUia(layout: UiaLayout, ctx: UiaCtx, id: string, roots?: string[]): UiaView {
  const picked = roots ? roots.map((n) => layout.roots.find((r) => r.name.toLowerCase() === n.toLowerCase())).filter((r): r is UiaWidget => !!r) : layout.roots;
  if (!picked.length) throw new Error(`${id}: none of the roots ${roots?.join(', ')} are in the layout`);
  return new UiaView(layout, ctx, picked, id);
}

/** Every texture rid a layout draws. */
export function layoutTextures(layout: UiaLayout): number[] {
  const out = new Set<number>();
  for (const w of layout.widgets) for (const i of w.images) if (i.rid) out.add(i.rid >>> 0);
  return [...out];
}
