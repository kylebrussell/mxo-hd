/**
 * The HUD's per-browser preferences (localStorage): window positions and HUD options. One store for the whole HUD;
 * `resetHudPrefs()` puts everything back to the client's own layout.
 *
 * HUD scale is not here: it is the CSS variable --mxo-ui-scale (one value for the page, set by the graphics settings
 * in src/render/settings-panel.ts from RenderSettings.uiScale, 0 = automatic). `uiScale()` reads it and
 * `onUiScaleChange()` reports changes of it, of the window size and of the device pixel ratio.
 */

import { cleanChatOptions, DEFAULT_CHAT_OPTIONS, type ChatOptions } from './parity/chat-options';

/**
 * A window placed by the user: which screen point it keeps its distance to (a .uia SnapTo value, as the client saves
 * `<SnapTo loc="%i"/>` with each window's `<Rect>`) and its top-left in 800×600 design space relative to that.
 */
export interface WindowPos { snap: number; x: number; y: number }
export interface FramePrefs { scale?: number; opacity?: number; hidden?: boolean; size?: { w: number; h: number } }
export interface HudLayout {
  windows: Record<string, WindowPos>;
  frames: Record<string, FramePrefs>;
  chatSize?: { w: number; h: number };
  snapGrid: boolean;
  snapEdges: boolean;
}
export interface LayoutProfile { name: string; layout: HudLayout }

export interface HudPrefs extends HudLayout {
  /** Draw text with the client's .ffa bitmap fonts (else the system's Franklin Gothic). */
  bitmapFonts: boolean;
  /** Show the toolbar's second row (Image_ToolBar_alt), as the retail client does. */
  secondHotbar: boolean;
  /**
   * client.dll cvar CombatUINoTacticsBar (0x629e419c, default 1) inverted: true draws Interlock.uia's tactic bar in a
   * fight (and the ToolBar's Force Combat widgets give way to it, 0x62102ab0). Off by default, as the stock client.
   */
  combatTacticsBar: boolean;
  /** Compass.uia minimized state (client.dll CompassMinimized 0x6207cc39: Compass_ButtonShow vs Compass_ButtonHide). */
  compassMinimized: boolean;
  /** Chat streams (Chat_Streams.uia): subscribed, and which list shows them (the system list on top, or the text list). */
  chatStreams: Record<string, { on: boolean; panel: 'system' | 'text' }>;
  /** [parity] Chat Options' Colors: colormap entries the user recoloured (name → '#rrggbb'), as the stock Accept writes them. */
  chatColors: Record<string, string>;
  /** [parity] Chat Options' font size: the .uia font class of the chat lines (1 tiny, 0 small, 2 medium, 3 large). */
  chatFont: number;
  /** [parity] Chat Options' "Panel" dropdown: the chat's active channel (area, team, crew, faction). */
  chatChannel: string;
  /** [parity] Chat Options' eight option checks (client.dll 0x6206dc10). */
  chatOptions: ChatOptions;
  profiles: LayoutProfile[];
}

export const LEGACY_HUD_PREFS_KEY = 'mxo-web.hud.v1';
export const HUD_PREFS_KEY = 'mxo-web.hud.v2';
export const CHAT_STREAMS: { id: string; name: string; panel: 'system' | 'text' }[] = [
  { id: 'area', name: 'Area', panel: 'text' }, { id: 'team', name: 'Team', panel: 'text' }, { id: 'crew', name: 'Crew', panel: 'text' },
  { id: 'faction', name: 'Faction', panel: 'text' }, { id: 'tell', name: 'Tells', panel: 'text' }, { id: 'system', name: 'System', panel: 'system' },
  { id: 'ability', name: 'Abilities', panel: 'system' }, { id: 'broadcast', name: 'Broadcasts', panel: 'system' },
];
const defaultStreams = () => Object.fromEntries(CHAT_STREAMS.map((s) => [s.id, { on: true, panel: s.panel }]));
const cleanLayout = (): HudLayout => ({ windows: {}, frames: {}, snapGrid: false, snapEdges: true });
const DEFAULTS = { bitmapFonts: true, secondHotbar: true, compassMinimized: false, combatTacticsBar: false };
const safeId = (id: string) => /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(id) && id !== 'constructor' && id !== 'prototype';
const record = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const MAX_PROFILES = 32;
function profileName(name: string): string {
  const clean = name.trim();
  if (!clean || clean.length > 40 || /[\u0000-\u001f]/.test(clean)) throw new Error('Enter a layout name of 1–40 characters.');
  return clean;
}

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>;
const storage = (): Storage | undefined => { try { return (globalThis as any).localStorage as Storage | undefined; } catch { return undefined; } };

function sanitizeLayout(o: unknown): HudLayout {
  const p = cleanLayout();
  if (!record(o)) return p;
  if (typeof o.snapGrid === 'boolean') p.snapGrid = o.snapGrid;
  if (typeof o.snapEdges === 'boolean') p.snapEdges = o.snapEdges;
  if (o.chatSize && Number.isFinite(o.chatSize.w) && Number.isFinite(o.chatSize.h)) {
    p.chatSize = { w: Math.round(clamp(o.chatSize.w, 160, 1600)), h: Math.round(clamp(o.chatSize.h, 120, 1200)) };
  }
  if (record(o.windows)) for (const [id, v] of Object.entries(o.windows)) {
    if (safeId(id) && v && Number.isInteger(v.snap) && v.snap >= 0 && v.snap <= 13 && Number.isFinite(v.x) && Number.isFinite(v.y) && Math.abs(v.x) < 1e5 && Math.abs(v.y) < 1e5) {
      p.windows[id] = { snap: v.snap, x: Math.round(v.x), y: Math.round(v.y) };
    }
  }
  if (record(o.frames)) for (const [id, v] of Object.entries(o.frames)) {
    if (!safeId(id) || !record(v)) continue;
    const f: FramePrefs = {};
    if (Number.isFinite(v.scale)) f.scale = clamp(v.scale, .5, 2);
    if (Number.isFinite(v.opacity)) f.opacity = clamp(v.opacity, .1, 1);
    if (typeof v.hidden === 'boolean') f.hidden = v.hidden;
    if (v.size && Number.isFinite(v.size.w) && Number.isFinite(v.size.h)) {
      f.size = { w: Math.round(clamp(v.size.w, 48, 1600)), h: Math.round(clamp(v.size.h, 32, 1200)) };
    }
    if (Object.keys(f).length) p.frames[id] = f;
  }
  return p;
}

export function sanitizePrefs(o: unknown): HudPrefs {
  const p: HudPrefs = { ...DEFAULTS, ...sanitizeLayout(o), chatStreams: defaultStreams(), chatColors: {}, chatFont: 0, chatChannel: 'area', chatOptions: { ...DEFAULT_CHAT_OPTIONS }, profiles: [] };
  if (!record(o)) return p;
  if (record(o.chatColors)) for (const [k, v] of Object.entries(o.chatColors)) if (/^Text_[A-Za-z_]{1,60}$/.test(k) && typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)) p.chatColors[k] = v.toLowerCase();
  if (o.chatFont === 0 || o.chatFont === 1 || o.chatFont === 2 || o.chatFont === 3) p.chatFont = o.chatFont;
  if (o.chatChannel === 'area' || o.chatChannel === 'team' || o.chatChannel === 'crew' || o.chatChannel === 'faction') p.chatChannel = o.chatChannel;
  if (record(o.chatOptions)) p.chatOptions = cleanChatOptions(o.chatOptions);
  if (o.chatStreams && typeof o.chatStreams === 'object') {
    for (const st of CHAT_STREAMS) {
      const v = o.chatStreams[st.id];
      if (v && typeof v.on === 'boolean' && (v.panel === 'system' || v.panel === 'text')) p.chatStreams[st.id] = { on: v.on, panel: v.panel };
    }
  }
  if (typeof o.bitmapFonts === 'boolean') p.bitmapFonts = o.bitmapFonts;
  if (typeof o.secondHotbar === 'boolean') p.secondHotbar = o.secondHotbar;
  if (typeof o.compassMinimized === 'boolean') p.compassMinimized = o.compassMinimized;
  if (typeof o.combatTacticsBar === 'boolean') p.combatTacticsBar = o.combatTacticsBar;
  if (Array.isArray(o.profiles)) for (const entry of o.profiles.slice(0, MAX_PROFILES)) {
    if (!record(entry) || typeof entry.name !== 'string' || !record(entry.layout)) continue;
    try {
      const name = profileName(entry.name);
      if (!p.profiles.some((old) => old.name === name)) p.profiles.push({ name, layout: sanitizeLayout(entry.layout) });
    } catch { /* discard invalid saved names */ }
  }
  return p;
}

/** Profiles are portable layout snapshots. Refuse unknown fields at every object boundary. */
export function importLayout(json: string): LayoutProfile {
  if (json.length > 128_000) throw new Error('Layout file is too large.');
  const data: unknown = JSON.parse(json);
  function fields(value: unknown, keys: string[]): asserts value is Record<string, any> {
    if (!record(value) || Object.keys(value).some((key) => !keys.includes(key))) throw new Error('Invalid layout file or unknown field.');
  }
  fields(data, ['version', 'name', 'layout']);
  if (data.version !== 2 || typeof data.name !== 'string') throw new Error('Expected a version 2 layout profile.');
  const input: unknown = data.layout;
  fields(input, ['windows', 'frames', 'chatSize', 'snapGrid', 'snapEdges']);
  if (input.windows !== undefined) {
    if (!record(input.windows)) throw new Error('Invalid window positions.');
    for (const [id, pos] of Object.entries(input.windows)) {
      if (!safeId(id)) throw new Error('Invalid frame name.');
      fields(pos, ['snap', 'x', 'y']);
      if (![pos.snap, pos.x, pos.y].every(Number.isFinite)) throw new Error('Invalid window position.');
    }
  }
  if (input.frames !== undefined) {
    if (!record(input.frames)) throw new Error('Invalid frame settings.');
    for (const [id, frame] of Object.entries(input.frames)) {
      if (!safeId(id)) throw new Error('Invalid frame name.');
      fields(frame, ['scale', 'opacity', 'hidden', 'size']);
      if ((frame.scale !== undefined && !Number.isFinite(frame.scale)) ||
          (frame.opacity !== undefined && !Number.isFinite(frame.opacity)) ||
          (frame.hidden !== undefined && typeof frame.hidden !== 'boolean')) throw new Error('Invalid frame settings.');
      if (frame.size !== undefined) checkSize(frame.size);
    }
  }
  function checkSize(value: unknown) {
    fields(value, ['w', 'h']);
    if (!Number.isFinite(value.w) || !Number.isFinite(value.h)) throw new Error('Invalid frame size.');
  }
  if (input.chatSize !== undefined) checkSize(input.chatSize);
  for (const key of ['snapGrid', 'snapEdges']) if (input[key] !== undefined && typeof input[key] !== 'boolean') throw new Error('Invalid snapping option.');
  return { name: profileName(data.name), layout: sanitizeLayout(input) };
}

export class HudPrefsStore {
  private p: HudPrefs;
  private subs = new Set<(p: HudPrefs) => void>();
  constructor(private ls: Storage | undefined = storage()) {
    let raw: unknown, migrated = false;
    try {
      const current = this.ls?.getItem(HUD_PREFS_KEY), old = this.ls?.getItem(LEGACY_HUD_PREFS_KEY);
      raw = JSON.parse(current ?? old ?? 'null');
      migrated = current == null && old != null;
    } catch { raw = null; }
    this.p = sanitizePrefs(raw);
    if (migrated) this.save();
  }
  get prefs(): Readonly<HudPrefs> { return this.p; }
  set(patch: Partial<HudPrefs>) { this.p = sanitizePrefs({ ...this.p, ...patch }); this.save(); }
  setWindow(id: string, pos: WindowPos | undefined) {
    const windows = { ...this.p.windows };
    if (pos) windows[id] = pos; else delete windows[id];
    this.set({ windows });
  }
  setFrame(id: string, patch: FramePrefs) {
    this.set({ frames: { ...this.p.frames, [id]: { ...this.p.frames[id], ...patch } } });
  }
  resetFrame(id: string) {
    const windows = { ...this.p.windows }, frames = { ...this.p.frames };
    delete windows[id]; delete frames[id];
    this.set({ windows, frames, ...(id === 'chat' ? { chatSize: undefined } : {}) });
  }
  resetWindows() { this.set({ ...cleanLayout(), chatSize: undefined }); }
  reset() {
    this.p = sanitizePrefs({ profiles: this.p.profiles });
    if (this.p.profiles.length) { this.save(); return; }
    try { this.ls?.removeItem(LEGACY_HUD_PREFS_KEY); this.ls?.removeItem(HUD_PREFS_KEY); } catch { /* private mode */ }
    this.emit();
  }
  saveLayout(name: string) {
    name = profileName(name);
    this.putProfile({ name, layout: sanitizeLayout(this.p) }, true);
    return name;
  }
  loadLayout(name: string) {
    const { layout } = this.findProfile(name);
    this.set({ ...layout, chatSize: layout.chatSize });
  }
  renameLayout(name: string, next: string) {
    next = profileName(next);
    const old = this.findProfile(name);
    if (old.name !== next && this.p.profiles.some((p) => p.name === next)) throw new Error('A layout with that name already exists.');
    this.set({ profiles: this.p.profiles.map((p) => p.name === name ? { ...old, name: next } : p) });
    return next;
  }
  duplicateLayout(name: string, next: string) {
    next = profileName(next);
    this.putProfile({ ...this.findProfile(name), name: next });
    return next;
  }
  deleteLayout(name: string) { this.set({ profiles: this.p.profiles.filter((p) => p.name !== name) }); }
  exportLayout(name = ''): string {
    const entry = name ? this.findProfile(name) : { name: 'Current layout', layout: sanitizeLayout(this.p) };
    return JSON.stringify({ version: 2, ...entry }, null, 2);
  }
  importLayout(json: string): string { const entry = importLayout(json); this.putProfile(entry); return entry.name; }
  private findProfile(name: string): LayoutProfile {
    const entry = this.p.profiles.find((p) => p.name === name);
    if (!entry) throw new Error('Select a saved layout.');
    return entry;
  }
  private putProfile(entry: LayoutProfile, replace = false) {
    const index = this.p.profiles.findIndex((p) => p.name === entry.name);
    if (index >= 0 && !replace) throw new Error('A layout with that name already exists.');
    if (index < 0 && this.p.profiles.length >= MAX_PROFILES) throw new Error('Delete a layout before adding another.');
    const profiles = this.p.profiles.slice();
    if (index < 0) profiles.push(entry); else profiles[index] = entry;
    this.set({ profiles });
  }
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
