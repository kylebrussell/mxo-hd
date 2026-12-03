/**
 * The stock cursor tooltip: MouseText.uia (0x02000099, `MT_Frame`), as client.dll's cursor view (viewcursor.cpp) builds,
 * fills, times and places it. The stock client draws every widget tooltip, ability tooltip and item tooltip in this one
 * window; the web drew them as the browser's own `title` box.
 *
 * Evidence in client.dll 7.6005:
 * - Widgets (0x620a4dd0..0x620a50a0, the view's constructor): MT_Image +0x88, MT_Stability +0x8c, MT_Purity0..2
 *   +0x90..+0x98, MT_Title +0x9c, MT_Description +0xa0, MT_Statistics +0xa4, MT_Quantity +0xa8, MT_Frame +0x84.
 * - The tooltip record (ctor 0x62014030): +0x00 title, +0x0c description, +0x18 statistics, +0x30 mode, +0x34 object id
 *   (3D model), +0x38 icon, +0x46 quantity, +0x48 stability (-1 none). CUIWidget::SetToolTip (0x62434560) copies it to
 *   the widget (+0x100) and posts `MCRf`; the cursor view refills the window when that widget is under the mouse
 *   (0x620a1d10). Plain string tooltips leave the mode 0 (e.g. 0x62031160); the Force Combat slot sets mode 1
 *   (0x6210633b). The ToolBar's ability tooltip (FormatTooltip 0x621eea70 -> 0x621e9260) puts the name in the title, the
 *   "Level %I/%I" line in the description and the cost / re-use lines in the statistics, and sets the icon (+0x38).
 * - Fill (0x6209f090), see `mouseTextLayout`: texts set and auto-sized (mode 0: the title unwrapped, the description and
 *   statistics wrapped at 256; mode 1: 130 and 167); with an image (mode 0 only) the texts start 4 px right of
 *   MT_Image, else MT_Image is hidden and they start 4 px right of its left edge; description under the title,
 *   statistics under the description; MT_Quantity shown for a quantity above 1 ("%I", 0xb2000057, also on MT_Image);
 *   MT_Frame sized to max(image h, title h + description h + statistics h) + 12 by
 *   max(title w + quantity w + 4 (quantity shown, or mode 1), description w, statistics w) + image w + 20
 *   (image w -4 without an image), at least 8. Empty title and description: the window hides (0x62099900).
 * - Placement (0x62099640, every frame and on every mouse move 0x620a7a40): the 32x32 cursor box at the mouse;
 *   x = box x + 16, y = box y + 48, pulled left to fit the screen; past the bottom it goes above the cursor
 *   (box y - frame h - 32); never off the top or left.
 * - Timing (0x620a7700 per frame, 0x620a7a40 on mouse moves): cvar ToolTipDelay = 0.66 s (0x627bee37). The deadline is
 *   reset to now + delay whenever the widget under the mouse changes; a tooltip shows once the deadline passes and,
 *   while one shows, the deadline keeps moving, so the next widget's tooltip shows at once if the mouse reaches it
 *   within 0.66 s of the last one.
 */
import { layoutText, parseRich, type UiFonts } from './font';
import { UIA_FONT } from '../../formats/uia';
import type { UiaView } from './render';
import { spriteStyle } from './art';

export const MOUSE_TEXT_RID = 0x02000099;
/** cvar ToolTipDelay (client.dll 0x627bee37: 0x3f28f5c3 = 0.66 s). */
export const TOOLTIP_DELAY_MS = 660;
/** "%I" quantity (0xb2000057, client.dll 0x6209f635). */
export const MT_QUANTITY_STR = 0xb2000057;

/** client.dll's tooltip record (ctor 0x62014030), as far as the web fills it. */
export interface MouseTextInfo {
  /** +0x00: MT_Title. */
  title: string;
  /** +0x0c: MT_Description. */
  description?: string;
  /** +0x18: MT_Statistics. */
  statistics?: string;
  /** +0x30: 1 for the fixed-width Force Combat style (0x6210633b); 0 otherwise. */
  mode?: 0 | 1;
  /** +0x38: icon (image URL) shown in MT_Image (mode 0 only). */
  icon?: string;
  /** +0x46: stack size; MT_Quantity shows above 1. */
  quantity?: number;
  /** +0x48: stability 0..7 (MT_Stability) for a non-stackable item; undefined (-1) otherwise. */
  stability?: number;
  /** +0x49: purity 0..3 (lit MT_Purity0..2 pips). */
  purity?: number;
}

/** MT_Stability's source rect per stability (client.dll 0x6209f6c4, jump table 0x6209f8d0); 11x12 each. */
export const MT_STABILITY_SRC: readonly { x: number; y: number }[] = [
  { x: 14, y: 43 }, { x: 1, y: 15 }, { x: 1, y: 1 }, { x: 1, y: 43 }, { x: 1, y: 29 }, { x: 14, y: 15 }, { x: 14, y: 1 }, { x: 14, y: 29 },
];
/** MT_Purity0..2's source rect (0x6209f768..0x6209f7a7): 4x4 at y 58, x 7 when lit (pip index < purity), else x 1. */
export const mtPuritySrc = (pip: number, purity: number) => ({ x: pip < purity ? 7 : 1, y: 0x3a, w: 4, h: 4 });

export interface Rect { x: number; y: number; w: number; h: number }
export interface Size { w: number; h: number }
/** Measures a text as a StaticText auto-size would: `wrap` 0 = one line per line break. */
export type MeasureText = (text: string, font: number, wrap: number) => Size;

/** The layout's own rects, relative to MT_Frame (MouseText.uia: frame 300,200). */
export interface MouseTextBase { image: Rect; quantity: Rect }

export interface MouseTextPlan {
  frame: Size;
  image: boolean;
  quantity: boolean;
  /** MT_Stability and the purity pips show (no quantity, stability >= 0). */
  stability: boolean;
  title: Rect;
  description: Rect;
  statistics: Rect;
}

export const hasMouseText = (i: MouseTextInfo | undefined): i is MouseTextInfo => !!i && !!(i.title || i.description);

/** client.dll 0x6209f090: where each text goes and how big MT_Frame is. */
export function mouseTextLayout(info: MouseTextInfo, base: MouseTextBase, measure: MeasureText, fonts: { title: number; description: number; statistics: number }): MouseTextPlan {
  const mode1 = info.mode === 1;
  const I = base.image;
  const T = measure(info.title, fonts.title, mode1 ? 0x82 : 0);
  const image = !mode1 && !!info.icon;
  const tx = image ? I.x + I.w + 4 : I.x + 4;
  const imgW = image ? I.w : -4;
  const imgH = image ? I.h : 0;
  const title = { x: tx, y: I.y, w: T.w, h: T.h };
  const D = info.description ? measure(info.description, fonts.description, mode1 ? 0xa7 : 0x100) : { w: 0, h: 0 };
  const description = { x: tx, y: I.y + T.h, w: D.w, h: D.h };
  const S = info.statistics ? measure(info.statistics, fonts.statistics, mode1 ? 0xa7 : 0x100) : { w: 0, h: 0 };
  const statistics = { x: tx, y: description.y + D.h, w: S.w, h: S.h };
  const quantity = (info.quantity ?? 0) > 1;
  const stability = !quantity && info.stability != null && info.stability >= 0;
  // MT_Quantity's width (+4) counts when it shows, with the stability pips, and in mode 1 (0x6209f7f5..0x6209f825)
  const extra = quantity || stability || mode1 ? base.quantity.w + 4 : 0;
  const h = Math.max(imgH, T.h + D.h + S.h) + 12;
  const w = Math.max(8, imgW + Math.max(T.w + extra, D.w, S.w) + 20);
  return { frame: { w, h }, image, quantity, stability, title, description, statistics };
}

/** client.dll 0x62099640: the window's top-left for the mouse at (mx, my), in screen design px. */
export function mouseTextPosition(mx: number, my: number, frame: Size, screen: Size, cursor = 32): { x: number; y: number } {
  let x = mx + (cursor >> 1);
  let y = my + ((cursor * 3) >> 1);
  if (x + frame.w > screen.w) x = screen.w - frame.w;
  if (x < 0) x = 0;
  if (y + frame.h > screen.h) y = my - frame.h - 32;
  if (y < 0) y = 0;
  return { x, y };
}

/** Measures with the client's bitmap fonts (BitmapText's own line layout and auto size). */
export function bitmapMeasure(fonts: UiFonts, pad: (font: number) => number = () => 0): MeasureText {
  return (text, font, wrap) => {
    if (!text) return { w: 0, h: 0 };
    const f = fonts.font(font);
    const p = pad(font);
    const lines = layoutText(f, parseRich(text), wrap > 0 ? Math.max(1, wrap - 2 * p) : undefined);
    const w = Math.ceil(Math.max(0, ...lines.map((l) => l.width))) + 2 * p + 2;
    return { w: wrap > 0 ? Math.min(wrap, w) : w, h: Math.max(1, lines.length) * f.ffa.lineHeight };
  };
}

/** Measures in the system font (bitmap fonts off), in an off-screen span inside `host` (same zoom as the HUD). */
export function domMeasure(host: HTMLElement): MeasureText {
  const span = document.createElement('span');
  span.className = 'uia-mt-measure';
  Object.assign(span.style, { position: 'absolute', left: '-10000px', top: '0', visibility: 'hidden', whiteSpace: 'pre-wrap', display: 'inline-block',
    fontFamily: '"Franklin Gothic Medium", "Franklin Gothic", "Arial Narrow", Arial, sans-serif' });
  host.append(span);
  return (text, font, wrap) => {
    if (!text) return { w: 0, h: 0 };
    const f = UIA_FONT[font] ?? UIA_FONT[0];
    span.style.fontSize = f.px + 'px';
    span.style.lineHeight = f.line + 'px';
    span.style.maxWidth = wrap > 0 ? wrap + 'px' : 'none';
    span.style.whiteSpace = wrap > 0 ? 'pre-wrap' : 'pre';
    span.textContent = text.replace(/\{\/?(c:[0-9a-fA-F]{6}|c|b|i)\}/g, '').replace(/\r/g, '');
    return { w: Math.ceil(span.offsetWidth) + 2, h: Math.ceil(span.offsetHeight) };
  };
}

// ------------------------------------------------------------------ structured tooltips for elements

const infos = new WeakMap<Element, MouseTextInfo>();
const listeners = new Set<(el: Element) => void>();

/**
 * Gives an element a structured stock tooltip (title / description / statistics / icon). Elements with only a `title`
 * attribute get a title-only tooltip; this is for the client's richer ones (the ToolBar's ability tooltip).
 */
export function setMouseText(el: Element | undefined | null, info: MouseTextInfo | undefined) {
  if (!el) return;
  if (hasMouseText(info)) { infos.set(el, info); (el as HTMLElement).dataset.mt = '1'; }
  else { infos.delete(el); delete (el as HTMLElement).dataset.mt; }
  for (const f of listeners) f(el);
}
export function mouseTextOf(el: Element): MouseTextInfo | undefined { return infos.get(el); }

export interface MouseTextOptions {
  view: UiaView;
  /** The HUD root: elements under it with a `title` (or setMouseText) get the stock tooltip. */
  root: HTMLElement;
  /** The element the view is positioned in (design px origin). */
  screen: HTMLElement;
  fonts?: UiFonts;
  str(id: number): string | undefined;
  scale(): number;
  /** ToolTipGUIEnabled (AdvVideo_Check_UI_EnableGeneralTooltips); default on. */
  enabled?(): boolean;
  now?(): number;
}

/** A held-back title stays a tooltip element (data-mt-held), so hovering it again finds it. */
const TIP_SELECTOR = '[title], [data-mt], [data-mt-held]';

/**
 * Drives MouseText.uia from the mouse: the element under it with a tooltip, the 0.66 s delay and grace, the fill and the
 * placement. While an element is hovered its `title` attribute is held back (so the browser draws no box of its own)
 * and put back when the mouse leaves; a change to it meanwhile refills the window, as SetToolTip's `MCRf` does.
 */
export class MouseTextController {
  private target: HTMLElement | null = null;
  private stolen: string | null = null;
  private info: MouseTextInfo | undefined;
  private shown = false;
  /** When a tooltip last had text (the stock deadline keeps moving while one shows). */
  private lastTextAt = -Infinity;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private mouse = { x: -1, y: -1 };
  private visible = false;
  private plan: MouseTextPlan | undefined;
  private readonly measure: MeasureText;
  private readonly base: MouseTextBase;
  private readonly fontsOf: { title: number; description: number; statistics: number };
  private readonly observer: MutationObserver;
  private readonly off: (() => void)[] = [];

  constructor(private readonly o: MouseTextOptions) {
    const v = o.view;
    v.el.classList.add('uia-mousetext');
    v.el.dataset.mousetext = '1';
    v.el.style.display = 'none';
    const frame = v.node('MT_Frame')!.w;
    const rel = (name: string): Rect => {
      const w = v.node(name)?.w;
      return w ? { x: w.x - frame.x, y: w.y - frame.y, w: w.w, h: w.h } : { x: 6, y: 6, w: 64, h: 64 };
    };
    this.base = { image: rel('MT_Image'), quantity: rel('MT_Quantity') };
    const font = (n: string) => v.node(n)?.w.font ?? 0;
    this.fontsOf = { title: font('MT_Title'), description: font('MT_Description'), statistics: font('MT_Statistics') };
    const pads = new Map<number, number>();
    for (const n of ['MT_Title', 'MT_Description', 'MT_Statistics']) {
      const w = v.node(n)?.w;
      if (w) { const p = w.params[5] ?? 0; pads.set(w.font, p && p < 16 ? p : 0); }
    }
    this.measure = o.fonts ? bitmapMeasure(o.fonts, (f) => pads.get(f) ?? 0) : domMeasure(v.el);
    for (const n of ['MT_Stability', 'MT_Purity0', 'MT_Purity1', 'MT_Purity2', 'MT_Quantity']) v.show(n, false);
    this.observer = new MutationObserver(() => this.retake());
    // over anything in the page: leaving the HUD for the 3D view is a change of widget too
    const over = (e: PointerEvent) => { this.mouse = { x: e.clientX, y: e.clientY }; this.hover(e.target as Element | null); };
    const move = (e: PointerEvent) => { this.mouse = { x: e.clientX, y: e.clientY }; if (this.visible) this.place(); };
    const leave = (e: PointerEvent) => { if (!e.relatedTarget) this.hover(null); };
    const lock = () => { if (document.pointerLockElement) this.hover(null); };
    document.addEventListener('pointerover', over, true);
    document.addEventListener('pointerout', leave, true);
    addEventListener('pointermove', move, { passive: true });
    document.addEventListener('pointerlockchange', lock);
    const changed = (el: Element) => { if (el === this.target) this.retake(); };
    listeners.add(changed);
    this.off.push(() => document.removeEventListener('pointerover', over, true), () => document.removeEventListener('pointerout', leave, true),
      () => removeEventListener('pointermove', move), () => document.removeEventListener('pointerlockchange', lock), () => listeners.delete(changed));
  }

  /** For tests and the e2e: what shows. */
  get state() {
    return { visible: this.visible, shown: this.shown, target: this.target, info: this.info, plan: this.plan };
  }

  private now() { return this.o.now ? this.o.now() : performance.now(); }

  /** The element under the mouse changed (0x620a7a40: the deadline restarts). */
  hover(t: Element | null) {
    let el = t && t instanceof Element ? (t.closest(TIP_SELECTOR) as HTMLElement | null) : null;
    if (el && (!this.o.root.contains(el) || this.o.view.el.contains(el))) el = null;
    if (el === this.target) return;
    const now = this.now();
    if (hasMouseText(this.info)) this.lastTextAt = now;
    this.release();
    this.target = el;
    if (el) {
      this.take();
      this.observer.observe(el, { attributes: true, attributeFilter: ['title'] });
    }
    this.info = el ? this.infoFor(el) : undefined;
    this.refresh(now, true);
  }

  private infoFor(el: HTMLElement): MouseTextInfo | undefined {
    const s = infos.get(el);
    if (s) return s;
    const t = this.stolen ?? '';
    return t ? { title: t } : undefined;
  }

  /** Holds back the hovered element's title, so the browser draws none. */
  private take() {
    const el = this.target!;
    const t = el.getAttribute('title');
    if (t != null) { this.stolen = t; el.dataset.mtHeld = '1'; el.removeAttribute('title'); }
  }
  private release() {
    this.observer.disconnect();
    clearTimeout(this.timer);
    const el = this.target;
    if (el && this.stolen != null && !el.hasAttribute('title')) el.setAttribute('title', this.stolen);
    if (el) delete el.dataset.mtHeld;
    this.stolen = null;
    this.target = null;
  }
  /** The hovered element's tooltip changed while hovered (SetToolTip's `MCRf`, 0x620a1d10). */
  private retake() {
    const el = this.target;
    if (!el) return;
    if (el.hasAttribute('title')) {
      this.observer.disconnect();
      this.take();
      this.observer.observe(el, { attributes: true, attributeFilter: ['title'] });
    }
    this.info = this.infoFor(el);
    this.refresh(this.now(), false);
  }

  private refresh(now: number, changed: boolean) {
    const on = this.o.enabled?.() ?? true;
    if (!on || !hasMouseText(this.info) || !this.target?.isConnected) {
      this.hide();
      if (!hasMouseText(this.info) && this.shown && now - this.lastTextAt > TOOLTIP_DELAY_MS) this.shown = false;
      return;
    }
    this.fill(this.info);
    if (this.shown && now - this.lastTextAt <= TOOLTIP_DELAY_MS) { this.display(); return; }
    if (this.visible) { this.place(); return; }
    if (!changed && this.timer) return;
    this.shown = false;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (!hasMouseText(this.info) || !this.target?.isConnected) return;
      this.display();
    }, TOOLTIP_DELAY_MS);
  }

  private display() {
    this.shown = true;
    this.lastTextAt = this.now();
    this.visible = true;
    this.o.view.el.style.display = '';
    this.place();
  }
  private hide() {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.visible) { this.visible = false; this.o.view.el.style.display = 'none'; }
  }

  /** client.dll 0x6209f090. */
  private fill(info: MouseTextInfo) {
    const v = this.o.view;
    const plan = mouseTextLayout(info, this.base, this.measure, this.fontsOf);
    this.plan = plan;
    const frame = v.node('MT_Frame')!.w;
    const abs = (r: Rect): Rect => ({ x: frame.x + r.x, y: frame.y + r.y, w: Math.max(1, r.w), h: Math.max(1, r.h) });
    v.resize('MT_Frame', plan.frame.w, plan.frame.h);
    v.box.w = plan.frame.w; v.box.h = plan.frame.h;
    v.el.style.width = plan.frame.w + 'px'; v.el.style.height = plan.frame.h + 'px';
    const wrapFor = (n: string, on: boolean) => { const b = v.node(n)?.btext; if (b && !!b.style.wrap !== on) b.style = { ...b.style, wrap: on }; };
    wrapFor('MT_Title', info.mode === 1);
    wrapFor('MT_Description', true);
    wrapFor('MT_Statistics', true);
    v.text('MT_Title', info.title);
    v.setRect('MT_Title', abs(plan.title));
    v.text('MT_Description', info.description ?? '');
    v.setRect('MT_Description', abs(plan.description));
    v.show('MT_Description', !!info.description);
    v.text('MT_Statistics', info.statistics ?? '');
    v.setRect('MT_Statistics', abs(plan.statistics));
    v.show('MT_Statistics', !!info.statistics);
    v.show('MT_Image', plan.image);
    this.setIcon(plan.image ? info.icon : undefined);
    const q = plan.quantity ? (this.o.str(MT_QUANTITY_STR) ?? '%I').replace(/%[IiUuDd]/, String(info.quantity)) : '';
    v.text('MT_Image', q);
    v.text('MT_Quantity', q);
    v.show('MT_Quantity', plan.quantity);
    // stability icon and purity pips (0x6209f6b9..0x6209f7f1), at the frame's right edge by their SnapTo
    const st = Math.max(0, Math.min(7, info.stability ?? 0));
    this.sprite('MT_Stability', plan.stability ? { ...MT_STABILITY_SRC[st], w: 11, h: 12 } : undefined);
    for (let i = 0; i < 3; i++) this.sprite('MT_Purity' + i, plan.stability ? mtPuritySrc(i, info.purity ?? 0) : undefined);
    v.el.dataset.mtMode = String(info.mode ?? 0);
    v.el.dataset.mtStability = plan.stability ? String(st) : '';
    v.el.dataset.mtPurity = plan.stability ? String(info.purity ?? 0) : '';
  }

  /** A widget drawn from a source rect of its own texture (vtbl+0x38 state 1 -> vtbl+0xd4), or hidden. */
  private sprite(name: string, src: Rect | undefined) {
    const v = this.o.view, n = v.node(name);
    if (!n) return;
    v.show(name, !!src);
    if (!src) return;
    const im = n.w.images.find((i) => i.rid);
    const tex = im ? this.o.view.ctx.art.get(im.rid) : undefined;
    let sp = n.el.querySelector<HTMLElement>(':scope > .uia-mt-sprite');
    if (!sp) { sp = document.createElement('div'); sp.className = 'uia-mt-sprite'; n.el.append(sp); }
    if (!tex) return;
    const st = spriteStyle(tex, src, n.w.w, n.w.h);
    Object.assign(sp.style, { backgroundImage: `url("${tex.url}")`, backgroundSize: st.size, backgroundPosition: st.position });
    sp.dataset.src = `${src.x},${src.y},${src.w},${src.h}`;
  }

  /** The icon replaces MT_Image's own art (vtbl+0xd4 state 1, 0x6209f336): a layer over its pieces, under its text. */
  private setIcon(url: string | undefined) {
    const n = this.o.view.node('MT_Image');
    if (!n) return;
    let ic = n.el.querySelector<HTMLElement>(':scope > .uia-mt-icon');
    if (!ic) {
      ic = document.createElement('div');
      ic.className = 'uia-mt-icon';
      n.el.insertBefore(ic, n.text ?? null);
    }
    const v = url ? `url("${url}")` : '';
    if (ic.style.backgroundImage !== v) ic.style.backgroundImage = v;
    ic.style.display = url ? '' : 'none';
  }

  /** client.dll 0x62099640. */
  private place() {
    const plan = this.plan;
    if (!plan) return;
    const s = this.o.scale();
    const r = this.o.screen.getBoundingClientRect();
    const mx = (this.mouse.x - r.left) / s, my = (this.mouse.y - r.top) / s;
    const pos = mouseTextPosition(Math.round(mx), Math.round(my), plan.frame, { w: innerWidth / s, h: innerHeight / s });
    this.o.view.el.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
    this.o.view.el.dataset.x = String(pos.x);
    this.o.view.el.dataset.y = String(pos.y);
  }

  destroy() {
    this.release();
    this.hide();
    for (const f of this.off) f();
    this.o.view.destroy();
  }
}

export const MOUSE_TEXT_CSS = `
.uia-view.uia-mousetext { z-index: 100000; pointer-events: none; }
.uia-view.uia-mousetext * { pointer-events: none !important; }
.uia-mt-icon { position: absolute; inset: 0; background-size: 100% 100%; background-repeat: no-repeat; }
.uia-mt-sprite { position: absolute; inset: 0; background-repeat: no-repeat; }
.uia-w:has(> .uia-mt-sprite) { background-image: none !important; }
.uia-w:has(> .uia-mt-sprite) > .uia-piece { display: none; }
`;
