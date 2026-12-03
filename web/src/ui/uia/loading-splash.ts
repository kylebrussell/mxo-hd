/**
 * The stock loading screen: Splash.uia (0x0200007e), as client.dll's splash view (viewsplash.cpp, view 0x31) shows it
 * while a world loads. The web showed nothing of its own between choosing a character and control.
 *
 * Evidence in client.dll 7.6005:
 * - The view (ctor 0x620f0cf0) binds Splash_Image, Splash_Progress (+0x64) and Splash_Label (+0x68); on opening the
 *   bar's range is 17 and its position 0 (0x620f0e60..0x620f0e77) and the label is blank.
 * - The loader opens it (0x62171600 / 0x6216acd0): range 100 (0x620f0af0), position 0 (0x620f0b10), the label the
 *   current stage's string (0x6216ab30 = stringtable_client lookup of [0x6298b3a8]).
 * - The stages ([0x6298b3a8] writes): "Negotiating with Servers..." 0x32000006 (0x62171793, 0x621727b9), "Loading
 *   World..." 0x32000005 (0x621726e5), "Creating RSI" 0x3a0000ac (0x6216b3ce), "Starting World..." 0x32000007
 *   (0x6216c5f1); the last two step the bar by one with the text (0x620f0b60).
 * - Progress (0x6216ba20): the label shows the stage's string and the bar sits at the stage's base + its width x the
 *   loaded fraction (0x6216bafc..0x6216bb2b), redrawn when the fraction moves by 0.01 or the stage changes.
 * The web's stages map onto the bar as SPLASH_STAGES below (its loader's own milestones; client.dll's per-stage bases
 * come from the world loader's segment table, [0x62a78d30] / [0x62a78d6c], which the web has no equivalent of).
 */
import type { HudLayouts } from './hud';
import { UiaView, type UiaCtx } from './render';
import { uiScale } from '../prefs';
import { cssColor } from '../install/colormap';

export const SPLASH_RID = 0x0200007e;
export const SPLASH_STR = {
  loadingWorld: 0x32000005,  // "Loading World..."
  negotiating: 0x32000006,   // "Negotiating with Servers..."
  startingWorld: 0x32000007, // "Starting World..."
  creatingRsi: 0x3a0000ac,   // "Creating RSI"
} as const;
export type SplashStage = keyof typeof SPLASH_STR;
export const SPLASH_FALLBACK: Record<SplashStage, string> = {
  loadingWorld: 'Loading World...', negotiating: 'Negotiating with Servers...', startingWorld: 'Starting World...', creatingRsi: 'Creating RSI',
};
/** Each stage's segment of the bar (0..100): base and width. */
export const SPLASH_STAGES: Record<SplashStage, { base: number; width: number }> = {
  negotiating: { base: 0, width: 10 },
  loadingWorld: { base: 10, width: 80 },
  creatingRsi: { base: 90, width: 5 },
  startingWorld: { base: 95, width: 5 },
};
/** The scale that fits the 800x600 page to the screen (at least the HUD's own scale). */
export function splashScale(sw: number, sh: number, w = 800, h = 600, min = uiScale()): number {
  return Math.max(min, Math.min(sw / w, sh / h));
}
/** Bar position 0..100 for a stage and its loaded fraction (0x6216bb08: base + width x fraction, truncated). */
export function splashPos(stage: SplashStage, frac: number): number {
  const s = SPLASH_STAGES[stage];
  return Math.max(0, Math.min(100, Math.trunc(s.base + s.width * Math.max(0, Math.min(1, frac)))));
}

/** What the last loads showed (for ?e2e=loadingsplash): each open, stage change and bar move, with the label drawn. */
export interface SplashEvent { at: number; kind: 'show' | 'progress' | 'hide'; stage?: SplashStage; pos?: number; label?: string; rect?: { w: number; h: number } }
export const splashLog: SplashEvent[] = [];
const note = (e: SplashEvent) => { splashLog.push(e); if (splashLog.length > 200) splashLog.shift(); };

const CSS = `
.mxo-loading-splash { position: fixed; inset: 0; z-index: 850; background: #000; overflow: hidden; pointer-events: auto; }
.mxo-loading-splash.off { display: none; }
.mxo-loading-splash > .uia-view { pointer-events: none; }
`;
let cssIn = false;

export class LoadingSplash {
  readonly el: HTMLDivElement;
  readonly view: UiaView;
  private stageName: SplashStage | null = null;
  private pos = -1;
  private onResize = () => this.place();

  constructor(L: HudLayouts) {
    const layout = L.layouts.splash;
    if (!layout) throw new Error('Splash.uia is not in this install');
    if (!cssIn) { const st = document.createElement('style'); st.textContent = CSS; document.head.append(st); cssIn = true; }
    const ctx: UiaCtx = {
      art: L.art, fonts: L.fonts,
      str: (id) => L.strings.get(id >>> 0),
      color: (name) => { const c = L.colors.get(name.toLowerCase()); return c ? cssColor(c.argb) : undefined; },
    };
    // CUIStaticImage-9 (476,5, width -196) is a stray block the client never shows
    const root = layout.roots.find((r) => r.name === 'Background_Image') ?? layout.roots[0];
    this.view = new UiaView(layout, ctx, [root], 'splash');
    this.el = document.createElement('div');
    this.el.className = 'mxo-loading-splash off';
    this.el.dataset.splash = '1';
    this.el.append(this.view.el);
    document.body.append(this.el);
    addEventListener('resize', this.onResize);
    this.view.text('Splash_Label', '');
    this.view.progress('Splash_Progress', 0);
  }

  get shown() { return !this.el.classList.contains('off'); }
  get stage() { return this.stageName; }
  get position() { return this.pos; }

  /** Opens it at 0 with the stage's string (0x6216acd0). */
  show(stage: SplashStage) {
    this.pos = -1;
    this.el.classList.remove('off');
    this.place();
    const r = this.el.getBoundingClientRect();
    note({ at: performance.now(), kind: 'show', stage, rect: { w: Math.round(r.width), h: Math.round(r.height) } });
    this.progress(stage, 0);
  }

  /** The stage's string and the bar at base + width x frac (0x6216ba20). */
  progress(stage: SplashStage, frac: number) {
    if (!this.shown) return;
    const pos = splashPos(stage, frac);
    if (stage === this.stageName && pos === this.pos) return;
    if (stage !== this.stageName) {
      this.stageName = stage;
      this.view.text('Splash_Label', this.view.ctx.str(SPLASH_STR[stage]) ?? SPLASH_FALLBACK[stage]);
      this.el.dataset.stage = stage;
    }
    // the bar never runs backwards within one load
    this.pos = Math.max(this.pos, pos);
    this.view.progress('Splash_Progress', this.pos / 100);
    this.el.dataset.pos = String(this.pos);
    const lbl = this.view.node('Splash_Label')?.text?.dataset.src;
    note({ at: performance.now(), kind: 'progress', stage, pos: this.pos, label: lbl });
  }

  hide() {
    if (this.shown) note({ at: performance.now(), kind: 'hide' });
    this.el.classList.add('off');
    this.stageName = null;
    delete this.el.dataset.stage;
  }

  /**
   * Centred (Background_Image SnapTo 13) and fitted to the screen: the layout is 800x600 and its background is a
   * 1024x768 picture, a full-screen page at 4:3, so it scales up to fill the screen's height or width.
   */
  private place() {
    const b = this.view.box;
    const s = splashScale(innerWidth, innerHeight, b.w, b.h);
    const x = (innerWidth / s - b.w) / 2, y = (innerHeight / s - b.h) / 2;
    this.el.style.zoom = String(s);
    this.view.el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    this.el.dataset.scale = s.toFixed(3);
  }

  destroy() { removeEventListener('resize', this.onResize); this.view.destroy(); this.el.remove(); }
}
