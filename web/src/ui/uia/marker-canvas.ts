/**
 * docs/PERF.md "HUD round 4": the mission's world markers (waypoints, the NPCs an open objective names) drawn into one
 * canvas over the game. As DOM elements they were moved by left/top every frame (a layout and a paint of the page) and
 * each read the HUD scale with getComputedStyle (a style recalculation) every frame. Here each marker's look (the
 * diamond and its bitmap-font label) is a sprite drawn once, again when its label, kind or the scale changes, and the
 * canvas is drawn only when a marker moved, changed, came or went.
 */

/** A marker to show this frame: where (CSS px, the point its diamond stands on) and what. */
export interface MarkerDraw { key: string; x: number; y: number; label: string; npc: boolean }

/** A marker's look at a scale: device px, with its anchor (the block's bottom centre) inside it. */
export interface MarkerSprite { label: string; npc: boolean; k: number; canvas: HTMLCanvasElement | null; w: number; h: number; ax: number; ay: number }

/** Placed draws (device px), compared frame to frame. */
export interface Placed { sprite: MarkerSprite; x: number; y: number }

/** Whether the canvas must be drawn again: the first `count` placements against the last frame's `prevCount`. */
export function markersChanged(prev: readonly Placed[], prevCount: number, next: readonly Placed[], count: number): boolean {
  if (prevCount !== count) return true;
  for (let i = 0; i < count; i++) if (prev[i].sprite !== next[i].sprite || prev[i].x !== next[i].x || prev[i].y !== next[i].y) return true;
  return false;
}

/** The marker CSS (missions.ts MSN_CSS .msn-marker), in CSS px: an 18 px diamond (14 + 2 px border), 2 px, the label. */
const BOX = 18, GAP = 2, GLOW = 8;
/**
 * Where the DOM marker put its label (measured in Chrome at scale 1): the bitmap canvas sits on the text line's
 * baseline, 3.8 px into the line box after the diamond's 2 px margin, with 2.4 px of the line box under it.
 */
const LABEL_TOP = 3.8, LABEL_BOTTOM = 2.4;

/** Text drawing for labels: the HUD's bitmap font (a canvas the caller made), else the system font. */
export type LabelText = (text: string, color: string, k: number) => HTMLCanvasElement | null;

export class MarkerCanvas {
  /** The old DOM markers (`?msnmarkers=dom`; also the same-page A/B switch). */
  domMode = typeof location !== 'undefined' && new URLSearchParams(location.search).get('msnmarkers') === 'dom';
  private cv: HTMLCanvasElement | null = null;
  private g: CanvasRenderingContext2D | null = null;
  private sprites = new Map<string, MarkerSprite>();
  private placed: Placed[] = [];
  private last: Placed[] = [];
  private lastCount = -1;
  private redrawCount = 0;

  constructor(private text: LabelText) {}

  /** Canvas draws so far (a still scene draws nothing). */
  get redraws() { return this.redrawCount; }

  /**
   * Shows these markers (CSS px of a full-window game canvas, `scale` the HUD scale); others go. Draws only on a change.
   */
  show(markers: readonly MarkerDraw[], width: number, height: number, scale: number): void {
    // none: no canvas at all (an empty full-window layer still costs the compositor a blend)
    if (!markers.length) { if (this.cv) this.clear(); return; }
    // the same device pixel ratio the bitmap labels are drawn at (font.ts BitmapText.redraw)
    const dpr = globalThis.devicePixelRatio || 1;
    const k = scale * dpr;
    if (!this.cv) {
      const cv = document.createElement('canvas');
      cv.className = 'msn-markers';
      Object.assign(cv.style, { position: 'fixed', left: '0', top: '0', width: '100%', height: '100%', pointerEvents: 'none', zIndex: '9' });
      document.body.append(cv);
      this.cv = cv; this.g = cv.getContext('2d'); this.lastCount = -1;
    }
    const cv = this.cv, g = this.g;
    const W = Math.max(1, Math.round(width * dpr)), H = Math.max(1, Math.round(height * dpr));
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; this.lastCount = -1; }
    let n = 0;
    for (const m of markers) {
      let sp = this.sprites.get(m.key);
      if (!sp || sp.label !== m.label || sp.npc !== m.npc || sp.k !== k) { sp = this.sprite(m.label, m.npc, k); this.sprites.set(m.key, sp); }
      const e = this.placed[n] ??= { sprite: sp, x: 0, y: 0 };
      e.sprite = sp; e.x = Math.round(m.x * dpr - sp.ax); e.y = Math.round(m.y * dpr - sp.ay);
      n++;
    }
    if (this.sprites.size > n) for (const key of this.sprites.keys()) if (!markers.some((m) => m.key === key)) this.sprites.delete(key);
    if (!markersChanged(this.last, this.lastCount, this.placed, n)) return;
    if (g) {
      g.clearRect(0, 0, W, H);
      for (let i = 0; i < n; i++) { const e = this.placed[i]; if (e.sprite.canvas) g.drawImage(e.sprite.canvas, e.x, e.y); }
    }
    for (let i = 0; i < n; i++) { const a = this.last[i] ??= { sprite: this.placed[i].sprite, x: 0, y: 0 }, b = this.placed[i]; a.sprite = b.sprite; a.x = b.x; a.y = b.y; }
    this.lastCount = n;
    this.redrawCount++;
  }

  clear() { this.cv?.remove(); this.cv = null; this.g = null; this.sprites.clear(); this.lastCount = -1; }

  /** The DOM marker's look: the rotated, glowing 18 px diamond, then the label centred under it; device px at `k`. */
  private sprite(label: string, npc: boolean, k: number): MarkerSprite {
    const color = npc ? '#8cf' : '#ffe070', edge = npc ? '#8cf' : '#ffe070', glow = npc ? '#48f' : '#ffb020';
    const fill = 'rgba(255, 224, 112, .25)';
    const t = label ? this.text(label, color, k) : null;
    // the label's CSS size (its bitmap canvas is drawn at the HUD scale times the device pixel ratio)
    const tw = t ? t.width / k : 0, th = t ? t.height / k : 0;
    const half = (BOX * Math.SQRT2) / 2; // the rotated diamond's half diagonal
    const w = Math.max(BOX, tw, 2 * half) + 2 * GLOW, top = GLOW + half - BOX / 2;
    const h = top + BOX + GAP + (t ? LABEL_TOP + th + LABEL_BOTTOM : 0);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(w * k)); c.height = Math.max(1, Math.ceil(h * k));
    const g = c.getContext('2d');
    if (!g) return { label, npc, k, canvas: null, w: 0, h: 0, ax: 0, ay: 0 };
    g.scale(k, k);
    g.save();
    g.translate(w / 2, top + BOX / 2);
    g.rotate(Math.PI / 4);
    g.shadowColor = glow; g.shadowBlur = 6 * k;
    g.fillStyle = fill; g.fillRect(-BOX / 2 + 2, -BOX / 2 + 2, BOX - 4, BOX - 4);
    g.strokeStyle = edge; g.lineWidth = 2; g.strokeRect(-BOX / 2 + 1, -BOX / 2 + 1, BOX - 2, BOX - 2);
    g.restore();
    if (t) {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.drawImage(t, Math.round(((w - tw) / 2) * k), Math.round((top + BOX + GAP + LABEL_TOP) * k));
    }
    // anchor: the block's bottom centre (the DOM marker's translate(-50%, -100%))
    return { label, npc, k, canvas: c, w: c.width, h: c.height, ax: (w / 2) * k, ay: h * k };
  }
}

/** Labels in the system font when the HUD has no bitmap fonts (the DOM marker's span with the text colour). */
export function systemLabel(text: string, color: string, k: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  const g = c.getContext('2d');
  if (!g) return null;
  const font = `${11 * k}px "Franklin Gothic Medium", "Arial Narrow", Arial, sans-serif`;
  g.font = font;
  c.width = Math.max(1, Math.ceil(g.measureText(text).width + 2 * k)); c.height = Math.max(1, Math.ceil(14 * k));
  const g2 = c.getContext('2d')!;
  g2.font = font; g2.textBaseline = 'middle'; g2.fillStyle = color;
  g2.shadowColor = '#000'; g2.shadowBlur = 2 * k;
  g2.fillText(text, k, c.height / 2);
  return c;
}
