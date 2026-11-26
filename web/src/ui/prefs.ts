/**
 * The HUD's per-browser preferences (localStorage): window positions and HUD options. One store for the whole HUD;
 * `resetHudPrefs()` puts everything back to the client's own layout.
 *
 * HUD scale is not here: it is the CSS variable --mxo-ui-scale (one value for the page, set by the graphics settings
 * in src/render/settings-panel.ts from RenderSettings.uiScale, 0 = automatic). `uiScale()` reads it and
 * `onUiScaleChange()` reports changes of it, of the window size and of the device pixel ratio.
 */

/**
 * A window placed by the user: which screen point it keeps its distance to (a .uia SnapTo value, as the client saves
 * `<SnapTo loc="%i"/>` with each window's `<Rect>`) and its top-left in 800×600 design space relative to that.
 */
export interface WindowPos { snap: number; x: number; y: number }

export interface HudPrefs {
  /** Draw text with the client's .ffa bitmap fonts (else the system's Franklin Gothic). */
  bitmapFonts: boolean;
  /** Show the toolbar's second row (Image_ToolBar_alt), as the retail client does. */
  secondHotbar: boolean;
  windows: Record<string, WindowPos>;
  /** Chat streams (Chat_Streams.uia): subscribed, and which list shows them (the system list on top, or the text list). */
  chatStreams: Record<string, { on: boolean; panel: 'system' | 'text' }>;
  /** The chat window's size (Chat_Text.uia's Resz), design px; undefined = the layout's own. */
  chatSize?: { w: number; h: number };
}

export const HUD_PREFS_KEY = 'mxo-web.hud.v1';
export const CHAT_STREAMS: { id: string; name: string; panel: 'system' | 'text' }[] = [
  { id: 'area', name: 'Area', panel: 'text' }, { id: 'team', name: 'Team', panel: 'text' }, { id: 'crew', name: 'Crew', panel: 'text' },
  { id: 'faction', name: 'Faction', panel: 'text' }, { id: 'tell', name: 'Tells', panel: 'text' }, { id: 'system', name: 'System', panel: 'system' },
  { id: 'ability', name: 'Abilities', panel: 'system' }, { id: 'broadcast', name: 'Broadcasts', panel: 'system' },
];
const defaultStreams = () => Object.fromEntries(CHAT_STREAMS.map((s) => [s.id, { on: true, panel: s.panel }]));
const DEFAULTS: HudPrefs = { bitmapFonts: true, secondHotbar: true, windows: {}, chatStreams: defaultStreams() };

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>;
const storage = (): Storage | undefined => { try { return (globalThis as any).localStorage as Storage | undefined; } catch { return undefined; } };

export function sanitizePrefs(o: any): HudPrefs {
  const p: HudPrefs = { ...DEFAULTS, windows: {}, chatStreams: defaultStreams() };
  if (!o || typeof o !== 'object') return p;
  if (o.chatStreams && typeof o.chatStreams === 'object') {
    for (const st of CHAT_STREAMS) {
      const v = o.chatStreams[st.id];
      if (v && typeof v.on === 'boolean' && (v.panel === 'system' || v.panel === 'text')) p.chatStreams[st.id] = { on: v.on, panel: v.panel };
    }
  }
  if (o.chatSize && Number.isFinite(o.chatSize.w) && Number.isFinite(o.chatSize.h)) p.chatSize = { w: Math.round(Math.max(160, Math.min(1600, o.chatSize.w))), h: Math.round(Math.max(120, Math.min(1200, o.chatSize.h))) };
  if (typeof o.bitmapFonts === 'boolean') p.bitmapFonts = o.bitmapFonts;
  if (typeof o.secondHotbar === 'boolean') p.secondHotbar = o.secondHotbar;
  if (o.windows && typeof o.windows === 'object') {
    for (const [k, v] of Object.entries(o.windows as Record<string, any>)) {
      if (v && Number.isInteger(v.snap) && v.snap >= 0 && v.snap <= 13 && Number.isFinite(v.x) && Number.isFinite(v.y) && Math.abs(v.x) < 1e5 && Math.abs(v.y) < 1e5) {
        p.windows[k] = { snap: v.snap, x: Math.round(v.x), y: Math.round(v.y) };
      }
    }
  }
  return p;
}

export class HudPrefsStore {
  private p: HudPrefs;
  private subs = new Set<(p: HudPrefs) => void>();
  constructor(private ls: Storage | undefined = storage()) {
    let raw: any;
    try { raw = JSON.parse(this.ls?.getItem(HUD_PREFS_KEY) ?? 'null'); } catch { raw = null; }
    this.p = sanitizePrefs(raw);
  }
  get prefs(): Readonly<HudPrefs> { return this.p; }
  set(patch: Partial<HudPrefs>) { this.p = sanitizePrefs({ ...this.p, ...patch }); this.save(); }
  setWindow(id: string, pos: WindowPos | undefined) {
    const windows = { ...this.p.windows };
    if (pos) windows[id] = pos; else delete windows[id];
    this.set({ windows });
  }
  resetWindows() { this.set({ windows: {} }); }
  reset() { this.p = sanitizePrefs(null); try { this.ls?.removeItem(HUD_PREFS_KEY); } catch { /* private mode */ } this.emit(); }
  subscribe(f: (p: HudPrefs) => void) { this.subs.add(f); return () => this.subs.delete(f); }
  private save() { try { this.ls?.setItem(HUD_PREFS_KEY, JSON.stringify(this.p)); } catch { /* quota or private mode */ } this.emit(); }
  private emit() { for (const f of this.subs) f(this.p); }
}

let shared: HudPrefsStore | undefined;
/** The page's HUD preferences. */
export function hudPrefs(): HudPrefsStore { return (shared ??= new HudPrefsStore()); }

// ------------------------------------------------------------------ HUD scale (--mxo-ui-scale)

/** The HUD scale: the --mxo-ui-scale CSS variable on <html> (1 when unset). */
export function uiScale(): number {
  if (typeof document === 'undefined') return 1;
  // docs/PERF.md: cached; getComputedStyle on every bitmap-text redraw forced a style recalculation after each HUD change.
  // The value lives on <html> (applyUiScale): a change to its style or class, or a resize, reads it again.
  if (scaleCache !== null) return scaleCache;
  if (!scaleWatch && typeof MutationObserver !== 'undefined') {
    scaleWatch = new MutationObserver(() => { scaleCache = null; });
    scaleWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
    addEventListener('resize', () => { scaleCache = null; });
  }
  const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--mxo-ui-scale'));
  const out = Number.isFinite(v) && v > 0 ? v : 1;
  if (scaleWatch) scaleCache = out;
  return out;
}
let scaleCache: number | null = null;
let scaleWatch: MutationObserver | null = null;

/** Calls `f` when the HUD scale, the window size or the device pixel ratio changes (coalesced to one frame). */
export function onUiScaleChange(f: () => void): () => void {
  let queued = false;
  const fire = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; f(); }); } };
  const mo = new MutationObserver(fire);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
  addEventListener('resize', fire);
  let mq: MediaQueryList | undefined;
  const watchDpr = () => { mq?.removeEventListener('change', onDpr); mq = matchMedia(`(resolution: ${devicePixelRatio}dppx)`); mq.addEventListener('change', onDpr); };
  const onDpr = () => { watchDpr(); fire(); };
  watchDpr();
  return () => { mo.disconnect(); removeEventListener('resize', fire); mq?.removeEventListener('change', onDpr); };
}
