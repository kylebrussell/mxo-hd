/**
 * Nameplates: labels projected from world positions with the renderer's view-projection (reversed-Z, so clip w is
 * the view depth). Labels behind the camera, beyond `maxDistance` or marked occluded (the caller's depth test,
 * src/game/occlusion.ts) are hidden.
 *
 * docs/PERF.md "HUD round 1": they're drawn into one canvas over the game. Each plate's look is drawn once into a
 * sprite (again when its text, colour, size or health changes), and the canvas is drawn only when a plate moved,
 * faded, came or went. As DOM elements moved by transforms, every frame a plate moved made the browser layerize the
 * page again (~2 ms a frame with the main thread slowed 4x at Mara). A visually hidden list carries the plates' names
 * and health for assistive technology. `?plates=dom` (or `domMode`) keeps the DOM overlay.
 */
import { readabilityPrefs, readableColor, showPlate, type PlateRelation } from '../ui/readability-prefs';
import '../ui/readability.css';

export type V3 = [number, number, number];

/** occluded: hidden behind the world (src/game/occlusion.ts). */
export interface Plate {
  text: string; kind: string; pos: V3; occluded?: boolean;
  relation?: PlateRelation; health?: number; maxHealth?: number; levelDifference?: number;
}

/** A plate's DOM and the style values last written to it (docs/PERF.md: written only when they change). */
interface PlateEl {
  plate: HTMLDivElement; name: HTMLSpanElement; meter: HTMLProgressElement;
  shown: boolean; x: number; y: number; opacity: number; fontSize: string; color: string;
  meterHidden: boolean; max: number; value: number;
}

/** A plate's look, drawn once (device px, with a margin for the target outline) and reused while it holds. */
export interface PlateSprite extends PlateLook { canvas: HTMLCanvasElement | null; w: number; h: number; seen: boolean }
/** What a plate's sprite shows: a change draws it again. health / maxHealth are 0 without a meter. */
export interface PlateLook { text: string; fontPx: number; color: string; outline: boolean; health: number; maxHealth: number }
/** One plate to draw this frame, at whole device pixels (pooled: nothing is allocated per frame). */
export interface PlateDraw { sprite: PlateSprite | null; x: number; y: number; opacity: number }

/** The DOM plate's colours (readability.css): relation over kind, as the stylesheet's order makes them. */
export function plateColor(kind: string, relation: PlateRelation): string {
  if (relation === 'friendly') return '#9ce7ac';
  if (relation === 'hostile') return '#ff9a83';
  if (kind === 'npc') return '#ffc690';
  if (kind === 'object') return '#e6e6a0';
  if (kind === 'vendor' || kind === 'vendor-target') return '#9ff';
  return '#bfe8ff';
}

/**
 * Whether the canvas must be drawn again: this frame's first `count` draws against the `prevCount` drawn last time
 * (the same sprites at the same pixels and opacity draw the same canvas).
 */
export function platesChanged(prev: readonly PlateDraw[], prevCount: number, next: readonly PlateDraw[], count: number): boolean {
  if (prevCount !== count) return true;
  for (let i = 0; i < count; i++) {
    const a = prev[i], b = next[i];
    if (a.sprite !== b.sprite || a.x !== b.x || a.y !== b.y || a.opacity !== b.opacity) return true;
  }
  return false;
}

/** Whether a sprite still shows this look (compared field by field: no key string per plate per frame). */
export function sameLook(a: PlateLook, text: string, fontPx: number, color: string, outline: boolean, health: number, maxHealth: number): boolean {
  return a.text === text && a.fontPx === fontPx && a.color === color && a.outline === outline && a.health === health && a.maxHealth === maxHealth;
}

export class Nameplates {
  /** The DOM overlay instead of the canvas (`?plates=dom`; also the same-page A/B switch). */
  domMode = typeof location !== 'undefined' && new URLSearchParams(location.search).get('plates') === 'dom';
  private els = new Map<number, PlateEl>();
  private reading = readabilityPrefs();
  get maxDistance() { return this.reading.prefs.plates.distance * 100; }
  /** Height above the server position (which is 95 above the floor) where the label sits. */
  lift = 120;
  private pt: V3 = [0, 0, 0];
  private at: [number, number] = [0, 0];
  // canvas mode
  private cv: HTMLCanvasElement | null = null;
  private g: CanvasRenderingContext2D | null = null;
  private dpr = 0;
  private sprites = new Map<number, PlateSprite>();
  private draws: PlateDraw[] = [];
  private lastDraws: PlateDraw[] = [];
  /** How many plates the canvas shows (-1: draw it again whatever changed). */
  private lastCount = -1;
  private redrawCount = 0;
  /** The assistive-technology copy: one element per shown plate, written only when its text changes. */
  private aria: HTMLElement | null = null;
  private ariaEls = new Map<number, HTMLElement>();

  constructor(private root: HTMLElement) {
    root.classList.add('mxo-nameplates');
    root.style.position = 'fixed';
    root.style.inset = '0';
    root.style.pointerEvents = 'none';
    root.style.overflow = 'hidden';
  }

  /** Canvas draws so far (a still scene draws nothing). */
  get redraws() { return this.redrawCount; }

  remove(id: number) {
    this.els.get(id)?.plate.remove(); this.els.delete(id);
    this.sprites.delete(id);
    this.ariaEls.get(id)?.remove(); this.ariaEls.delete(id);
  }
  clear() {
    for (const id of [...this.els.keys(), ...this.sprites.keys(), ...this.ariaEls.keys()]) this.remove(id);
    if (this.cv && this.lastCount) { this.g?.clearRect(0, 0, this.cv.width, this.cv.height); this.lastCount = 0; }
  }

  /**
   * Lays out the given plates for this frame; ids not given are removed. Returns how many are on screen.
   * docs/PERF.md: every style is written only when its value changes (position to 0.1 px, opacity to 1/100), so a
   * still plate costs the browser no style recalculation, and a moving one only its transform.
   */
  layout(plates: Map<number, Plate>, viewProj: Float32Array, eye: V3, width: number, height: number): number {
    if (!this.domMode) {
      for (const [id, el] of this.els) { el.plate.remove(); this.els.delete(id); }
      return this.layoutCanvas(plates, viewProj, eye, width, height);
    }
    if (this.cv) {
      this.cv.remove(); this.aria?.remove();
      this.cv = null; this.g = null; this.aria = null; this.lastCount = -1;
      this.sprites.clear(); this.ariaEls.clear();
    }
    for (const id of this.els.keys()) if (!plates.has(id)) this.remove(id);
    const prefs = this.reading.prefs, distance = this.maxDistance;
    const fontSize = 12 * prefs.textScale + 'px';
    let shown = 0;
    for (const [id, p] of plates) {
      const relation = p.relation ?? 'neutral';
      const npc = p.kind === 'npc' || p.kind === 'vendor' || p.kind === 'vendor-target';
      const pt = this.pt;
      pt[0] = p.pos[0]; pt[1] = p.pos[1] + this.lift; pt[2] = p.pos[2];
      const s = project(viewProj, pt, width, height, this.at);
      const d = Math.hypot(p.pos[0] - eye[0], p.pos[1] - eye[1], p.pos[2] - eye[2]);
      if (!s || d > distance || p.occluded || !showPlate(prefs.plates, npc, relation)) {
        const el = this.els.get(id);
        if (el?.shown) { el.plate.style.display = 'none'; el.shown = false; }
        continue;
      }
      let el = this.els.get(id);
      if (!el) {
        const plate = document.createElement('div');
        const name = document.createElement('span');
        const meter = document.createElement('progress');
        plate.className = 'plate';
        plate.style.display = 'none';
        plate.append(name, meter);
        this.root.append(plate);
        el = { plate, name, meter, shown: false, x: NaN, y: NaN, opacity: NaN, fontSize: '', color: '', meterHidden: false, max: NaN, value: NaN };
        this.els.set(id, el);
      }
      const { plate, name, meter } = el;
      if (name.textContent !== p.text) name.textContent = p.text;
      if (plate.dataset.kind !== p.kind) plate.dataset.kind = p.kind;
      if (plate.dataset.relation !== relation) plate.dataset.relation = relation;
      const meterHidden = !prefs.plates.health || !p.maxHealth || p.health === undefined;
      if (meterHidden !== el.meterHidden) { meter.hidden = meterHidden; el.meterHidden = meterHidden; }
      if (!meterHidden && p.maxHealth !== undefined && p.health !== undefined && (p.maxHealth !== el.max || p.health !== el.value)) {
        meter.max = p.maxHealth;
        meter.value = p.health;
        meter.setAttribute('aria-label', `${p.text} health: ${p.health} of ${p.maxHealth}`);
        el.max = p.maxHealth; el.value = p.health;
      }
      if (fontSize !== el.fontSize) { plate.style.fontSize = fontSize; el.fontSize = fontSize; }
      const color = prefs.safePalette ? readableColor(relation, p.levelDifference) : '';
      if (color !== el.color) { plate.style.color = color; el.color = color; }
      if (!el.shown) { plate.style.display = ''; el.shown = true; }
      const x = Math.round(s[0] * 10) / 10, y = Math.round(s[1] * 10) / 10;
      if (x !== el.x || y !== el.y) {
        plate.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
        el.x = x; el.y = y;
      }
      const opacity = Math.round(Math.max(0.35, 1 - d / distance) * 100) / 100;
      if (opacity !== el.opacity) { plate.style.opacity = String(opacity); el.opacity = opacity; }
      shown++;
    }
    return shown;
  }

  private layoutCanvas(plates: Map<number, Plate>, viewProj: Float32Array, eye: V3, width: number, height: number): number {
    const dpr = Math.min(2, Math.max(1, globalThis.devicePixelRatio || 1));
    if (!this.cv) {
      const cv = document.createElement('canvas');
      cv.className = 'plates-canvas';
      Object.assign(cv.style, { position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', pointerEvents: 'none' });
      const aria = document.createElement('div');
      aria.setAttribute('role', 'list');
      aria.setAttribute('aria-label', 'Nameplates');
      Object.assign(aria.style, { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap' });
      this.root.append(cv, aria);
      this.cv = cv; this.g = cv.getContext('2d'); this.aria = aria; this.lastCount = -1;
    }
    const cv = this.cv, g = this.g;
    const W = Math.max(1, Math.round(width * dpr)), H = Math.max(1, Math.round(height * dpr));
    if (dpr !== this.dpr) { this.dpr = dpr; this.sprites.clear(); this.lastCount = -1; }
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; this.lastCount = -1; }
    const prefs = this.reading.prefs, distance = this.maxDistance;
    const fontPx = 12 * prefs.textScale;
    for (const sp of this.sprites.values()) sp.seen = false;
    let n = 0;
    for (const [id, p] of plates) {
      const relation = p.relation ?? 'neutral';
      const npc = p.kind === 'npc' || p.kind === 'vendor' || p.kind === 'vendor-target';
      const pt = this.pt;
      pt[0] = p.pos[0]; pt[1] = p.pos[1] + this.lift; pt[2] = p.pos[2];
      const s = project(viewProj, pt, width, height, this.at);
      const d = Math.hypot(p.pos[0] - eye[0], p.pos[1] - eye[1], p.pos[2] - eye[2]);
      const shown = !!s && d <= distance && !p.occluded && showPlate(prefs.plates, npc, relation);
      this.ariaPlate(id, p, shown);
      if (!s || !shown) continue;
      const meter = prefs.plates.health && !!p.maxHealth && p.health !== undefined;
      const color = prefs.safePalette ? readableColor(relation, p.levelDifference) : plateColor(p.kind, relation);
      const outline = p.kind === 'vendor-target';
      const health = meter ? p.health! : 0, max = meter ? p.maxHealth! : 0;
      let sp = this.sprites.get(id);
      if (!sp || !sameLook(sp, p.text, fontPx, color, outline, health, max)) {
        sp = drawSprite({ text: p.text, fontPx, color, outline, health, maxHealth: max }, dpr);
        this.sprites.set(id, sp);
      }
      sp.seen = true;
      // the plate's box stands on the point, centred (the DOM plate's translate(-50%, -100%)), on whole device pixels
      const e = this.draws[n] ??= { sprite: null, x: 0, y: 0, opacity: 0 };
      e.sprite = sp;
      e.x = Math.round(s[0] * dpr - sp.w / 2);
      e.y = Math.round(s[1] * dpr - sp.h + PLATE_MARGIN * dpr);
      e.opacity = Math.round(Math.max(0.35, 1 - d / distance) * 100) / 100;
      n++;
    }
    for (const [id, sp] of this.sprites) if (!sp.seen && !plates.has(id)) this.remove(id);
    for (const id of this.ariaEls.keys()) if (!plates.has(id)) this.remove(id);
    if (platesChanged(this.lastDraws, this.lastCount, this.draws, n)) {
      if (g) {
        g.clearRect(0, 0, W, H);
        for (let i = 0; i < n; i++) {
          const e = this.draws[i];
          if (!e.sprite?.canvas) continue;
          g.globalAlpha = e.opacity;
          g.drawImage(e.sprite.canvas, e.x, e.y);
        }
        g.globalAlpha = 1;
      }
      // what the canvas shows now (copied: the pool's entries are rewritten next frame)
      for (let i = 0; i < n; i++) {
        const a = this.lastDraws[i] ??= { sprite: null, x: 0, y: 0, opacity: 0 }, b = this.draws[i];
        a.sprite = b.sprite; a.x = b.x; a.y = b.y; a.opacity = b.opacity;
      }
      this.lastCount = n;
      this.redrawCount++;
    }
    return n;
  }

  private ariaPlate(id: number, p: Plate, shown: boolean) {
    let el = this.ariaEls.get(id);
    if (!shown) { if (el) { el.remove(); this.ariaEls.delete(id); } return; }
    const text = p.maxHealth && p.health !== undefined ? `${p.text}, health ${p.health} of ${p.maxHealth}` : p.text;
    if (!el) { el = document.createElement('div'); el.setAttribute('role', 'listitem'); this.aria?.append(el); this.ariaEls.set(id, el); }
    if (el.textContent !== text) el.textContent = text;
  }
}

/** World point to CSS pixels (top-left origin), or null when it's behind the camera or far off screen. */
export function project(m: Float32Array, p: V3, width: number, height: number, out: [number, number] = [0, 0]): [number, number] | null {
  const x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
  const y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
  const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
  if (w <= 1) return null;
  const nx = x / w, ny = y / w;
  if (Math.abs(nx) > 1.5 || Math.abs(ny) > 1.5) return null;
  out[0] = ((nx + 1) / 2) * width; out[1] = ((1 - ny) / 2) * height;
  return out;
}

/** Space round a plate's box in its sprite (CSS px): the vendor target's 1 px outline sits outside the box. */
const PLATE_MARGIN = 1;
let measure: CanvasRenderingContext2D | null = null;

/**
 * A plate's look as readability.css draws the DOM plate: 1 px / 6 px padding, a 65% black box with 3 px corners, the
 * name in 12 px (times the text scale) system-ui with a 1 px shadow, the health meter under it (.35em high, 2 px
 * margins), the vendor target's 1 px outline. In device px (`dpr`), with PLATE_MARGIN all round.
 */
function drawSprite(look: PlateLook, dpr: number): PlateSprite {
  const { text, fontPx, color, outline } = look, health = look.maxHealth ? look.health / look.maxHealth : -1;
  const font = `${fontPx}px system-ui, sans-serif`;
  measure ??= document.createElement('canvas').getContext('2d');
  if (!measure) return { ...look, canvas: null, w: 0, h: 0, seen: true };
  measure.font = font;
  const textW = Math.ceil(measure.measureText(text).width);
  const line = fontPx * 1.3, meterH = health >= 0 ? 0.35 * fontPx + 4 : 0;
  const boxW = textW + 12, boxH = line + 2 + meterH, m = PLATE_MARGIN;
  const w = Math.ceil((boxW + 2 * m) * dpr), h = Math.ceil((boxH + 2 * m) * dpr);
  const c = document.createElement('canvas');
  c.width = Math.max(1, w); c.height = Math.max(1, h);
  const g = c.getContext('2d');
  if (!g) return { ...look, canvas: null, w, h, seen: true };
  g.scale(dpr, dpr);
  g.fillStyle = 'rgba(0, 0, 0, .65)';
  g.beginPath(); g.roundRect(m, m, boxW, boxH, 3); g.fill();
  if (outline) { g.strokeStyle = color; g.lineWidth = 1; g.strokeRect(m - 0.5, m - 0.5, boxW + 1, boxH + 1); }
  g.font = font; g.textBaseline = 'middle'; g.fillStyle = color;
  g.shadowColor = '#000'; g.shadowOffsetY = dpr; g.shadowBlur = dpr;
  g.fillText(text, m + 6, m + 1 + line / 2);
  g.shadowColor = 'transparent';
  if (health >= 0) {
    const y = m + 1 + line + 2, mh = 0.35 * fontPx, r = mh / 2;
    g.fillStyle = 'rgba(255, 255, 255, .25)';
    g.beginPath(); g.roundRect(m + 6, y, textW, mh, r); g.fill();
    const fw = textW * Math.max(0, Math.min(1, health));
    if (fw > 0) { g.fillStyle = color; g.beginPath(); g.roundRect(m + 6, y, fw, mh, r); g.fill(); }
  }
  return { ...look, canvas: c, w, h, seen: true };
}
