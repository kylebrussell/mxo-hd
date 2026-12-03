/**
 * The HUD in the client's own UI: its .uia layouts (Player, Target, ToolBar, Casting, Chat_Text + Chat_Toolbar +
 * Chat_BuddyList + Chat_Streams, Inventory, MissionSelection / MissionStatus, MiniGroup + Crew, Map, Status_Common +
 * Status_Base, InGame_Abilities, Compass, Tabs, LagMeter), drawn with its own UI textures, colormap.xml colours and
 * .ffa bitmap fonts, all read from the user's install at runtime. Every panel's data comes from the shared HudCore
 * (server traffic only), exactly as in the CSS view (../css.ts).
 *
 * Placement: each layout's root carries a SnapTo_TopLeft value (.uia 0x4c, UIA_SNAP): the screen point it keeps its
 * distance to (Player top-right, ToolBar top-centre, Chat bottom-left, Map bottom-right, dialogs centre …), which is
 * how the client fits its 800×600 layouts to any screen. The HUD scale is the page's --mxo-ui-scale (CSS zoom on the
 * HUD root, set by the graphics settings), so the screen is innerWidth/scale × innerHeight/scale design px. Windows
 * with a "Move" title bar can be dragged; where they are dropped is saved per browser with the screen point they are
 * now nearest (src/ui/prefs.ts), like the client's `<SnapTo loc>` + `<Rect>`.
 */
import type { AssetStore } from '../../assets';
import { HudRebuilds } from './rebuild';
import { parseUia, UIA_SNAP, UIA_FONT, type UiaLayout, type UiaWidget } from '../../formats/uia';
import * as G from '../../net/game';
import { hexAttrUint } from '../../net/attrs';
import { h } from '../dom';
import { worldToPage } from '../install/atlas';
import { parseColormap, cssColor, COLORMAP_PATH, type ColorEntry } from '../install/colormap';
import { loadSta, STA } from '../install/sta';
import type { HudCore, WindowName } from '../core';
import type { HudView, HudSkin, PanelOptions } from '../css';
import { hudPrefs, uiScale, onUiScaleChange, CHAT_STREAMS, type WindowPos } from '../prefs';
import { chatTools } from '../readability';
import { activeChatTab, chatStream, chatTimestamp, readabilityPrefs } from '../readability-prefs';
import { snapForPoint, anchorPoint, designPoint } from '../layout-geometry';
import type { LayoutFrame } from '../layout-editor';
export { snapForPoint, anchorPoint, designPoint } from '../layout-geometry';
import { expDisplay, expTooltip } from './player-experience';
import { STATUS_BASE_ATTRIBUTES, statusAttributeDisplay, statusExperienceText } from './status-base';
import { vitalsText } from './player-vitals';
import { UiArt, spriteStyle, openUiArtCache, type Rect } from './art';
import { UiFonts, BitmapText, redrawAllText, FONT_CSS } from './font';
import { RenderInputs } from './dirty';
import { conditionsOf } from './conditions';
import { CHEVRONS, RANK_NAMES, chevronsShown } from './target-rank';
import { targetNameColor } from './target-con';
import { MAP_COORDS_FALLBACK, MAP_COORDS_STRING, mapCoordsLabel, mapLocationLabel } from './map-labels';
import { CHAT_CHANNEL_COLORS } from './chat-colors';
import * as CO from '../parity/chat-options'; // [parity] PARITY-GAPS #14
import { fontSize as chatFontSize } from '../parity/chat-options';
import * as OM from '../parity/options-menu'; // [parity] PARITY-GAPS #18
import * as BL from '../parity/buddy-list'; // [parity] the stock Buddy List tree, menu and lines
import { StatusFxController } from '../parity/status-fx'; // [parity] PARITY-GAPS #21
import { buddyColor, teamMemberColor, type StockColor } from './list-colors';
import { missionsOf } from '../../game/missions';
import { toolbarSlot } from './toolbar-slots';
import { toolbarNumberRect } from './toolbar-numbers';
import { cooldownSweep } from './toolbar-cooldown';
import { CASTING_INTERRUPTED_STR, castingBarState } from './casting-bar';
import { targetWindowShown } from './target-clear';
import { canForceCombat, canFreeFire, forceCombatIcon, freeFireIcon } from './toolbar-tactics';
import { TOOLBAR_TIP_STR, formatAbilityTooltip, formatWeaponTooltip, abilityMouseText, weaponMouseText } from './toolbar-tooltips';
import { trimChatList } from '../chat-cap';
import * as SP from './status-passive';
import { MOUSE_TEXT_RID, MOUSE_TEXT_CSS, MouseTextController, setMouseText } from './mouse-text';
import { COMBAT_PICKER_RID, availableFightingStyles, bagWeaponSlots, buildPickerCells, isPickerEntrySelected, pickerAnchor, type CombatPickerMode, type PickerEntry } from './combat-picker';
import * as CM from './chat-menu';
import * as CMP from './compass-menu';
import * as CI from '../parity/chat-input'; // [parity] PARITY-GAPS #22
import { openLauncher } from './corner-buttons';
import { INTERLOCK_RID, TOOLBAR_HIDDEN_WITH_TACTICS_BAR, activeTacticButton, centreOn, interlockAction, interlockHiddenAtSetup, interlockTacticsBarShown, packTacticBackgrounds } from './interlock';
import { UIA_CSS, renderUia, layoutTextures, layoutTints, richText, fillParams, UiaView, setFlipBooksInCanvas, type UiaCtx } from './render';
import { SettingsPanel } from '../../render/settings-panel';
import { moduleLayouts, uiaModules, type UiaModuleHost, type UiaModuleInstance, type ModuleWindow, type ModuleWindowName, type MountOptions } from './modules';

/** The layouts the HUD uses: rezmap rids (resource/interface/GUI/layouts/800x600/<name>.uia) and the root each must have. */
export const HUD_LAYOUTS = {
  player: { rid: 0x280000b1, file: 'Player', root: 'Player_Window', required: true },
  target: { rid: 0x280000b3, file: 'Target', root: 'Target_Window', required: true },
  toolbar: { rid: 0x280000b4, file: 'ToolBar', root: 'ToolBar_Background', required: true },
  chat: { rid: 0x0200008c, file: 'Chat_Text', root: 'Chat_Window_Main', required: true },
  chatToolbar: { rid: 0x0200008a, file: 'Chat_Toolbar', root: 'ChatTBar_Chat_Bkgd', required: false },
  buddy: { rid: 0x0200008b, file: 'Chat_BuddyList', root: 'Chat_Window_BuddyList', required: false },
  // [parity] PARITY-GAPS #14: the chat's options button opens Chat_Options.uia (client.dll never loads Chat_Streams.uia)
  streams: { rid: 0xaa0000aa, file: 'Chat_Options', root: 'Chat_Base', required: false },
  streamItem: { rid: 0x5a00000c, file: 'ChatStreamListItem', root: 'Window', required: false },
  colorItem: { rid: 0x28001235, file: 'ColorOptionListItem', root: 'Window', required: false },
  optionItem: { rid: 0xaa000a27, file: 'ChatOptionListItem', root: 'Window', required: false },
  colorPick: { rid: 0x0200008e, file: 'ColorPick', root: 'Color_BG', required: false },
  casting: { rid: 0x5a00000f, file: 'Casting', root: 'Casting_BG', required: false },
  inventory: { rid: 0x02000003, file: 'Inventory', root: 'Inventory_Base', required: false },
  missionSelect: { rid: 0x02000008, file: 'MissionSelection', root: 'Msn_Base', required: false },
  missionStatus: { rid: 0x02000009, file: 'MissionStatus', root: 'Msn_Base', required: false },
  team: { rid: 0x60000039, file: 'MiniGroup', root: 'MiniObj_Frame', required: false },
  crew: { rid: 0x02000004, file: 'Crew', root: 'Crew_Base', required: false },
  map: { rid: 0x02000028, file: 'Map', root: 'Map_Base', required: false },
  statusCommon: { rid: 0xb2001648, file: 'Status_Common', root: 'CUIWindow-frame', required: false },
  statusBase: { rid: 0xb2001649, file: 'Status_Base', root: 'Status_MainWnd', required: false },
  // The Status window's "Abilities" page (view 0x20, viewstatuspassive.cpp; ./status-passive.ts)
  statusPassive: { rid: 0xb200164c, file: 'Status_Passive', root: 'StatusPassive_MainWnd', required: false },
  abilities: { rid: 0xb2000041, file: 'InGame_Abilities', root: 'Frame', required: false },
  compass: { rid: 0x02000071, file: 'Compass', root: 'Compass_ButtonHide', required: false },
  tabs: { rid: 0x280000b2, file: 'Tabs', root: 'Tab_Parent', required: false },
  lag: { rid: 0x28001238, file: 'LagMeter', root: 'CUIWindow-0', required: false },
  // [parity] PARITY-GAPS #18: Options tab popup menu (client.dll 0x620fec00); preloaded here so PopupMenu.uia art is always ready
  optionsMenu: { rid: 0x020000a1, file: 'PopupMenu', root: 'Popup_Frame', required: false },
  // Stock ToolBar Close Combat / Free Fire style picker (client.dll 0x6207726a, view 0x4e, CombatPicker.uia 0x7a000034).
  combatPicker: { rid: COMBAT_PICKER_RID, file: 'CombatPicker', root: 'CombatPicker_Background', required: false },
  // The close-combat window (client.dll viewinterlock.cpp, view 0x0e; ./interlock.ts): open while in interlock.
  interlock: { rid: INTERLOCK_RID, file: 'Interlock', root: 'Interlock_Tactic_Bar', required: false },
  // The loading screen (client.dll viewsplash.cpp, view 0x31; ./loading-splash.ts): shown by play.ts while a world loads.
  splash: { rid: 0x0200007e, file: 'Splash', root: 'Background_Image', required: false },
  // The cursor tooltip every widget, ability and item tooltip is drawn in (client.dll viewcursor.cpp, ./mouse-text.ts).
  mouseText: { rid: MOUSE_TEXT_RID, file: 'MouseText', root: 'MT_Frame', required: false },
} as const;
export type HudLayoutKey = keyof typeof HUD_LAYOUTS;

export interface HudLayouts {
  layouts: Partial<Record<HudLayoutKey, UiaLayout>>;
  /** Layouts of the registered feature modules (./modules.ts), by their key. */
  extra: Record<string, UiaLayout>;
  errors: string[];
  art: UiArt;
  fonts?: UiFonts;
  colors: Map<string, ColorEntry>;
  strings: Map<number, string>;
  timings: Record<string, number>;
  /** Cached for the install (loadHudLayouts): closing a HUD keeps the art. */
  shared?: boolean;
  /** Install store, for lazy-loading UI CUIFX assets (fx_packed.fxb) when Status opens. */
  store?: AssetStore;
}

/**
 * docs/PERF.md: the decoded layouts, art (with its tinted copies) and fonts, once per install. Every world session
 * remounts the HUD; decoding and tinting again cost ~0.2 s of main thread while the world loaded. Shared, so the HUD
 * leaves the art's object URLs alone when it closes.
 */
const hudLayoutCache = new WeakMap<AssetStore, Promise<HudLayouts>>();

/** Reads, decodes and checks the HUD's layouts, preloads their art and the bitmap fonts. Throws if a required layout is unusable. */
export function loadHudLayouts(store: AssetStore): Promise<HudLayouts> {
  let p = hudLayoutCache.get(store);
  if (!p) {
    p = readHudLayouts(store).then((l) => ({ ...l, shared: true }));
    p.catch(() => hudLayoutCache.delete(store));
    hudLayoutCache.set(store, p);
  }
  return p;
}

async function readHudLayouts(store: AssetStore): Promise<HudLayouts> {
  const t0 = performance.now();
  const errors: string[] = [];
  const layouts: HudLayouts['layouts'] = {};
  // Read in parallel (each is a range read of the same pack).
  await Promise.all((Object.entries(HUD_LAYOUTS) as [HudLayoutKey, (typeof HUD_LAYOUTS)[HudLayoutKey]][]).map(async ([key, d]) => {
    try {
      if (!store.has(d.rid)) throw new Error('not in rezmap');
      const l = parseUia(await store.read(d.rid));
      if (!l.roots.some((r) => r.name === d.root)) throw new Error(`root ${d.root} missing`);
      layouts[key] = l;
    } catch (e) {
      const msg = `${d.file}.uia: ${(e as Error).message}`;
      if (d.required) throw new Error(msg);
      errors.push(msg);
    }
  }));
  // [modules] the feature modules' layouts (./modules.ts: missions, items …), checked the same way, never required.
  const extra: Record<string, UiaLayout> = {};
  await Promise.all(moduleLayouts().map(async (d) => {
    try {
      if (!store.has(d.rid)) throw new Error('not in rezmap');
      const l = parseUia(await store.read(d.rid));
      if (!l.roots.some((r) => r.name === d.root)) throw new Error(`root ${d.root} missing`);
      extra[d.key] = l;
    } catch (e) { errors.push(`${d.file}.uia: ${(e as Error).message}`); }
  }));
  const tLayouts = performance.now() - t0;
  let colors = new Map<string, ColorEntry>();
  const [colorBytes, strings, cache] = await Promise.all([store.readPath(COLORMAP_PATH).catch((e: Error) => e), loadSta(store, STA.client), openUiArtCache(store)]);
  if (colorBytes instanceof Error) errors.push('colormap.xml: ' + colorBytes.message);
  else try { colors = parseColormap(new TextDecoder().decode(colorBytes)); } catch (e) { errors.push('colormap.xml: ' + (e as Error).message); }
  const t1 = performance.now();
  const art = new UiArt(store, cache);
  await art.preload([...Object.values(layouts), ...Object.values(extra)].flatMap((l) => layoutTextures(l!)));
  await art.pretint([...Object.values(layouts), ...Object.values(extra)].flatMap((l) => layoutTints(l!)));
  if (art.failed.size) errors.push(`${art.failed.size} UI textures unavailable: ${[...art.failed].map((r) => r.toString(16)).join(', ')}`);
  const tArt = performance.now() - t1;
  const fonts = await UiFonts.load(store, art);
  if (!fonts) errors.push('bitmap fonts unavailable (system font used)');
  return {
    layouts, extra, errors, art, fonts, colors, strings, store,
    timings: { layouts: Math.round(tLayouts), art: Math.round(tArt), fonts: Math.round(performance.now() - t1 - tArt), total: Math.round(performance.now() - t0), cacheHits: art.cacheHits, cacheMisses: art.cacheMisses },
  };
}

let cssInjected = false;
/** [parity] #14: the Chat Options window of the HUD that is showing (for checks). */
export let chatOptionsNow: any;

interface Placed {
  key: string;
  view: UiaView;
  visible: boolean;
  /** The SnapTo value the layout's root carries (or the user's drop point). */
  snap: number;
  /** Top-left of the view's box in 800×600 design space, relative to `snap`. */
  design: { x: number; y: number };
  /** The layout's own values, for a reset. */
  home: { snap: number; x: number; y: number; w: number; h: number };
  /** How much a resizable window has grown from its layout size: it grows away from its SnapTo point. */
  grow?: { w: number; h: number };
  /** Sub-layouts the client places inside another layout (Status_Base in Status_Common): offset from the leader. */
  follow?: { id: string; dx: number; dy: number };
  /** Where it is on screen now (zoomed CSS px). */
  at: { x: number; y: number };
  /** Saved in the preferences under this id (windows the user can move). */
  saveId?: string;
  preview?: boolean;
  detached?: boolean;
  sizeRoot?: string;
}

interface UiaHudView extends HudView {
  openWindows(): string[];
  restoreWindows(ids: string[]): void;
  barAbility(i: number): number | undefined;
  hotbar: UiaHotbar;
  replyChat(): void;
  tellSelected(): void;
  close(keepArt: boolean): void;
}

/** [world8 hotbar] The tool bar's panes for the input layer's Bar 1-10 / next / previous / row-2 slot actions. */
export interface UiaHotbar { readonly pane: number; setPane(n: number): void; step(d: number): void; cast(row: 0 | 1, i: number): void }

/**
 * Mounts the .uia HUD. Switching the bitmap fonts on or off rebuilds it in place (panels from other modules and the
 * open windows survive).
 */
export async function mountUiaHud(root: HTMLElement, core: HudCore, L: HudLayouts): Promise<HudView & { barAbility(i: number): number | undefined; hotbar: UiaHotbar; replyChat(): void; tellSelected(): void }> {
  const prefs = hudPrefs();
  const panels = new Map<string, { el: HTMLElement; opts: PanelOptions }>();
  let fontsOn = prefs.prefs.bitmapFonts, secondOn = prefs.prefs.secondHotbar, barOn = prefs.prefs.combatTacticsBar;
  let open: string[] = [];
  const hud = new HudRebuilds(await buildUiaHud(root, core, L), () => buildUiaHud(root, core, L), {
    leave(old) { open = old.openWindows(); for (const id of panels.keys()) old.removePanel(id); },
    enter(next) { for (const [id, pn] of panels) next.addPanel(id, pn.el, pn.opts); next.restoreWindows(open); },
  });
  const off = prefs.subscribe((p) => {
    if (p.bitmapFonts === fontsOn && p.secondHotbar === secondOn && p.combatTacticsBar === barOn) return;
    fontsOn = p.bitmapFonts; secondOn = p.secondHotbar; barOn = p.combatTacticsBar;
    void hud.request();
  });
  return {
    kind: 'uia',
    toggle: (w, o) => hud.view.toggle(w, o),
    focusChat: () => hud.view.focusChat(),
    replyChat: () => hud.view.replyChat(),
    tellSelected: () => hud.view.tellSelected(),
    get skin() { return hud.view.skin; },
    addPanel(id, el, o) { panels.set(id, { el, opts: o }); hud.view.addPanel(id, el, o); },
    removePanel(id) { panels.delete(id); hud.view.removePanel(id); },
    barAbility: (i) => hud.view.barAbility(i),
    layoutFrames: () => hud.view.layoutFrames?.() ?? [],
    hotbar: { get pane() { return hud.view.hotbar.pane; }, setPane: (n) => hud.view.hotbar.setPane(n), step: (d) => hud.view.hotbar.step(d), cast: (r, i) => hud.view.hotbar.cast(r, i) },
    destroy() { off(); hud.destroy(); },
  };
}

/**
 * docs/PERF.md "Laptop load": the build yields to the event loop between its sections (vitals, target, hotbar, chat,
 * the windows, each feature module, the first render), so the page keeps drawing and taking input while the HUD is
 * built; it was one 1.5–1.7 s task right after control on a 4-core laptop. The HUD stays hidden until it's complete.
 */
async function buildUiaHud(root: HTMLElement, core: HudCore, L: HudLayouts): Promise<UiaHudView> {
  const yieldNow = () => new Promise<void>((r) => { const s = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler; if (s?.yield) s.yield().then(r, r); else setTimeout(r, 0); });
  if (!cssInjected) { document.head.append(h('style', {}, UIA_CSS + FONT_CSS + HUD_UIA_CSS + MOUSE_TEXT_CSS)); cssInjected = true; }
  const prefs = hudPrefs();
  const { state, data, send, named, game } = core;
  root.innerHTML = '';
  root.classList.add('mxo-hud', 'mxo-hud-uia');
  const screen = h('div', { class: 'uia-screen' });
  screen.style.visibility = 'hidden'; // shown once every section is built
  root.append(screen);
  const fonts = prefs.prefs.bitmapFonts ? L.fonts : undefined;
  const ctx: UiaCtx = {
    art: L.art,
    fonts,
    str: (id) => L.strings.get(id >>> 0),
    color: (name) => { const c = L.colors.get(name.toLowerCase()); return c ? cssColor(c.argb) : undefined; },
  };
  const color = (name: string, fallback = '#fff') => ctx.color(name) ?? fallback;
  /** A stock colour (./list-colors.ts): a colormap entry, or the literal the client sets. */
  const stockColor = (c: StockColor) => ('argb' in c ? cssColor(c.argb) : color(c.name));
  /** RRGGBB of a CSS colour (for {c:…} markup). */
  const hex6 = (c: string) => { const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c); return m ? [m[1], m[2], m[3]].map((v) => (+v).toString(16).padStart(2, '0')).join('') : c.replace('#', '').slice(0, 6); };
  const placed = new Map<string, Placed>();
  const frames = new Map<string, LayoutFrame>();
  const cleanups: (() => void)[] = [];
  const reading = readabilityPrefs();
  /** docs/PERF.md "HUD round 2": each render's inputs, so a render whose inputs held skips the DOM. */
  const inputs = new RenderInputs();

  // ================================================================ text helpers (bitmap font, else system font)
  /** An inline text in the client's font (auto width). */
  function txt(text: string, col = '#fff', font = 0): HTMLElement {
    if (!fonts) return h('span', { style: { color: col } }, text);
    const el = h('span', { class: 'uia-bspan' });
    new BitmapText(fonts, el, { font, color: col, hAlign: 1, vAlign: 5 }, 'auto').set(text);
    return el;
  }
  /** A text span to update in place (BitmapText.set redraws only when the text or colour changed). */
  function stxt(col = '#fff', font = 0, cache = false): { el: HTMLElement; set(text: string, col?: string): void } {
    if (!fonts) {
      const el = h('span', { style: { color: col } });
      return { el, set: (t, c) => { if (el.textContent !== t) el.textContent = t; if (c && el.style.color !== c) el.style.color = c; } };
    }
    const el = h('span', { class: 'uia-bspan' });
    const b = new BitmapText(fonts, el, { font, color: col, hAlign: 1, vAlign: 5, cache }, 'auto');
    return { el, set: (t, c) => b.set(t, c) };
  }
  /** A block of text that wraps to its container's width. */
  const line = (text: string, cls = '', style: Record<string, string> = {}, font = 0) => {
    if (!fonts) return h('div', { class: 'uia-line ' + cls, style }, ...richText(text));
    const el = h('div', { class: 'uia-line uia-bblock ' + cls });
    el.dataset.font = String(font);
    new BitmapText(fonts, el, { font, color: style.color || '#fff', hAlign: 1, vAlign: 5, pad: 3 }, { wrapWidth: 0 }).set(text);
    return el;
  };

  // ================================================================ placement
  const scr = () => { const s = uiScale(); return { w: innerWidth / s, h: innerHeight / s, s }; };
  const scaleOf = (p: Placed): number => {
    const leader = p.follow && !p.detached ? placed.get(p.follow.id) : undefined;
    return (prefs.prefs.frames[p.key]?.scale ?? 1) * (leader ? scaleOf(leader) : 1);
  };
  /** Keep the original edge or centre when a frame grows. */
  const growAdj = (p: Placed) => {
    const a = UIA_SNAP[p.snap] ?? UIA_SNAP[0], k = scaleOf(p);
    const w = p.view.box.w * k - p.home.w, h = p.view.box.h * k - p.home.h;
    return { x: a.h === 'r' ? w : a.h === 'c' ? w / 2 : 0, y: a.v === 'b' ? h : a.v === 'm' ? h / 2 : 0 };
  };
  function placeOne(p: Placed) {
    const { w: sw, h: sh, s } = scr();
    const leader = p.follow && !p.detached ? placed.get(p.follow.id) : undefined;
    const k = scaleOf(p);
    let { x, y } = leader
      ? { x: leader.at.x + p.follow!.dx * scaleOf(leader), y: leader.at.y + p.follow!.dy * scaleOf(leader) }
      : anchorPoint(p.snap, p.design.x, p.design.y, sw, sh);
    if (!leader) {
      const g = growAdj(p);
      x = Math.max(Math.min(x - g.x, sw - 24), 24 - p.view.box.w * k);
      y = Math.max(Math.min(y - g.y, sh - 16), 0);
    }
    const px = s * (devicePixelRatio || 1);
    p.at = { x: Math.round(x * px) / px, y: Math.round(y * px) / px };
    p.view.el.style.transform = `translate(${p.at.x}px, ${p.at.y}px) scale(${k})`;
    for (const q of placed.values()) if (q.follow?.id === p.key) placeOne(q);
  }
  let placeOptMenu: (() => void) | undefined;
  let placeCombatPicker: (() => void) | undefined;
  const placeAll = () => { for (const p of placed.values()) if (!p.follow) placeOne(p); placeOptMenu?.(); placeCombatPicker?.(); };
  cleanups.push(onUiScaleChange(() => { placeAll(); redrawAllText(); }));

  function present(p: Placed) {
    const f = prefs.prefs.frames[p.key];
    const leaderHidden = p.follow && !p.detached && prefs.prefs.frames[p.follow.id]?.hidden;
    p.view.el.classList.toggle('uia-hidden', !p.preview && (!p.visible || !!f?.hidden || !!leaderHidden));
    p.view.el.style.opacity = p.preview && f?.hidden ? '0.65' : String(f?.opacity ?? 1);
  }
  function resizePlaced(p: Placed, w: number, height: number) {
    if (!p.sizeRoot) return;
    const W = Math.round(Math.max(p.home.w < 200 ? p.home.w : 200, Math.min(900, w)));
    const H = Math.round(Math.max(p.home.h < 150 ? p.home.h : 150, Math.min(700, height)));
    if (p.view.box.w === W && p.view.box.h === H) return;
    p.view.resize(p.sizeRoot, W, H);
    p.view.box.w = W; p.view.box.h = H;
    p.view.el.style.width = W + 'px'; p.view.el.style.height = H + 'px';
    placeOne(p);
  }
  function editMove(p: Placed, x: number, y: number, commit: boolean) {
    const { w: sw, h: sh } = scr(), k = scaleOf(p);
    if (p.follow) p.detached = true;
    if (commit) p.snap = snapForPoint(x + p.view.box.w * k / 2, y + p.view.box.h * k / 2, sw, sh);
    const g = growAdj(p);
    p.design = designPoint(p.snap, x + g.x, y + g.y, sw, sh);
    placeOne(p);
    if (commit) prefs.setWindow(p.key, { snap: p.snap, ...p.design });
  }
  function registerFrame(p: Placed, label?: string) {
    const names: Record<string, string> = {
      player: 'Self vitals', toolbar: 'Hotbar', tabs: 'Window buttons', chatToolbar: 'Minimized chat',
      statusCommon: 'Character', statusBase: 'Character details', statusPassive: 'Character abilities', streams: 'Chat streams', lag: 'Latency',
    };
    const name = label ?? names[p.key] ?? p.key.replace(/^panel-/, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_]/g, ' ');
    frames.set(p.key, {
      id: p.key, label: name[0].toUpperCase() + name.slice(1), el: p.view.el,
      visible: () => p.visible && !p.view.el.classList.contains('uia-hidden') && !prefs.prefs.frames[p.key]?.hidden,
      preview(show) { p.preview = show; present(p); },
      move(x, y, commit) { const s = uiScale(); editMove(p, x / s, y / s, commit); },
      resize: p.sizeRoot ? {
        size: () => ({ w: p.view.box.w, h: p.view.box.h }),
        apply(w, height, commit) {
          resizePlaced(p, w, height);
          if (commit) {
            const size = { w: p.view.box.w, h: p.view.box.h };
            if (p.key === 'chat') prefs.set({ chatSize: size }); else prefs.setFrame(p.key, { size });
          }
        },
      } : undefined,
    });
    syncPlaced(p);
  }
  function syncPlaced(p: Placed) {
    const pos = prefs.prefs.windows[p.key] ?? p.home;
    p.snap = pos.snap;
    p.design = { x: pos.x, y: pos.y };
    p.detached = !!prefs.prefs.windows[p.key];
    const size = (p.key === 'chat' ? prefs.prefs.chatSize : prefs.prefs.frames[p.key]?.size) ?? p.home;
    resizePlaced(p, size.w, size.h);
    present(p);
  }
  cleanups.push(prefs.subscribe(() => {
    for (const p of placed.values()) syncPlaced(p);
    placeAll();
  }));

  function mount(key: HudLayoutKey, roots: string[] | undefined, visible = true, id: string = key, movable = true): UiaView | undefined {
    const l = L.layouts[key];
    if (!l) return undefined;
    return mountLayout(l, roots, visible, id, movable);
  }
  /** Mounts roots of any layout (names, or widgets such as a sub-window used on its own: modules.ts). */
  function mountLayout(l: UiaLayout, roots: (string | UiaWidget)[] | undefined, visible: boolean, id: string, movable: boolean, follow?: Placed['follow']): UiaView {
    const widgets = roots?.map((r) => (typeof r === 'string' ? l.roots.find((x) => x.name.toLowerCase() === r.toLowerCase()) : r)).filter((r): r is UiaWidget => !!r);
    const view = widgets ? new UiaView(l, ctx, widgets.length ? widgets : l.roots, id) : renderUia(l, ctx, id);
    screen.append(view.el);
    const first = widgets?.[0] ?? l.roots[0];
    // A sub-window keeps its own SnapTo only when it is a root.
    const home = { snap: first && l.roots.includes(first) ? first.snapTL ?? 0 : snapForPoint(view.box.x + view.box.w / 2, view.box.y + view.box.h / 2, 800, 600), x: view.box.x, y: view.box.y, w: view.box.w, h: view.box.h };
    const saved = prefs.prefs.windows[id];
    const p: Placed = { key: id, view, visible, snap: saved?.snap ?? home.snap, design: saved ? { x: saved.x, y: saved.y } : { x: home.x, y: home.y }, home, at: { x: 0, y: 0 }, saveId: movable ? id : undefined, follow,
      sizeRoot: first && (first.action === 'Resz' || first.children.some((child) => /^Rz/.test(child.action))) ? first.name : undefined };
    placed.set(id, p);
    registerFrame(p);
    if (movable) dragBy(p, (t) => !!t.closest('.uia-move') && !t.closest('input, .uia-st'));
    // Bring a clicked window to the front.
    view.el.addEventListener('pointerdown', () => { if (p.view.el.nextSibling) { screen.append(p.view.el); for (const q of placed.values()) if (q.follow?.id === p.key) screen.append(q.view.el); } }, true);
    placeOne(p);
    return view;
  }

  /** Drags a placed view by the elements `grip` accepts; on drop, saves it relative to the screen point it is nearest. */
  function dragBy(p: Placed, grip: (t: HTMLElement) => boolean, el: HTMLElement = p.view.el) {
    el.addEventListener('pointerdown', (e) => {
      const t = e.target as HTMLElement;
      if (e.button !== 0 || !grip(t)) return;
      e.preventDefault();
      const s = uiScale();
      const start = { ...p.at }, m0 = { x: e.clientX, y: e.clientY };
      let moved = false;
      const move = (m: PointerEvent) => {
        moved = true;
        const { w: sw, h: sh } = scr();
        const g = growAdj(p);
        const x = start.x + (m.clientX - m0.x) / s + g.x, y = start.y + (m.clientY - m0.y) / s + g.y;
        p.design = designPoint(p.snap, x, y, sw, sh);
        placeOne(p);
      };
      const up = () => {
        removeEventListener('pointermove', move); removeEventListener('pointerup', up);
        if (!moved || !p.saveId) return;
        const { w: sw, h: sh } = scr();
        const b = p.view.box;
        p.snap = snapForPoint(p.at.x + b.w * scaleOf(p) / 2, p.at.y + b.h * scaleOf(p) / 2, sw, sh);
        const g = growAdj(p);
        p.design = designPoint(p.snap, p.at.x + g.x, p.at.y + g.y, sw, sh);
        const pos: WindowPos = { snap: p.snap, x: p.design.x, y: p.design.y };
        prefs.setWindow(p.saveId, pos);
      };
      addEventListener('pointermove', move); addEventListener('pointerup', up);
    });
  }

  function resetWindows() {
    prefs.resetWindows();
  }

  let statusFx: StatusFxController | undefined;
  const setVisible = (id: string, v: boolean) => { const p = placed.get(id); if (!p) return; p.visible = v; present(p); if (id === 'statusBase') statusFx?.setVisible(v); if (v) { screen.append(p.view.el); placeOne(p); } };
  const isVisible = (id: string) => placed.get(id)?.visible ?? false;

  /** A button drawn with the client's 104×25 button art (_v2_buttons [2,2] normal, [2,29] hover, [2,56] pressed). */
  function artButton(label: string, onclick: () => void, w = 104, hh = 25) {
    const b = h('div', { class: 'uia-w uia-st uia-hit uia-artbtn', onclick });
    Object.assign(b.style, { position: 'relative', display: 'inline-block', width: w + 'px', height: hh + 'px', margin: '1px 2px' });
    const tex = L.art.get(0x28000b57);
    if (tex) for (const [k, y] of [['n', 2], ['h', 29], ['p', 56]] as const) {
      const st = spriteStyle(tex, { x: 2, y, w: 104, h: 25 }, w, hh);
      b.style.setProperty(`--${k}-i`, `url("${tex.url}")`); b.style.setProperty(`--${k}-s`, st.size); b.style.setProperty(`--${k}-p`, st.position);
    }
    const t = h('span', { class: 'uia-text', style: { fontSize: '10px', color: color('Text_Btn_V2_Normal') } });
    if (fonts) { t.classList.add('uia-text-b'); new BitmapText(fonts, t, { font: hh >= 22 ? 0 : 1, color: color('Text_Btn_V2_Normal'), hAlign: 3, vAlign: 7 }, { w, h: hh }).set(label); }
    else t.textContent = label;
    b.append(t);
    return b;
  }

  await yieldNow();
  // ================================================================ vitals (Player.uia)
  const player = mount('player', ['Player_Window'])!;
  /** A client string with its %-parameters filled. */
  const str = (id: number, ...args: (string | number)[]) => { const t = data.str(id); return t === undefined ? undefined : args.length ? fillParams(t, ...args) : t; };
  /** A widget's tooltip (the client's SetToolTip, 0x62434560). */
  const tip = (name: string, t: string) => { const el = player.node(name)?.el; if (el && el.title !== t) el.title = t; };
  player.show('Player_PVP_Flag', false);
  // The numbers over the bars follow the client's PlayerProgressBarText option, off by default (./player-vitals.ts);
  // the bars' backgrounds carry the client's tooltips.
  for (const n of ['Player_Image_Health_BG', 'Player_Image_InnerStrength_BG', 'Player_Progress_Experience', 'Player_Label_Level', ...Array.from({ length: 10 }, (_, i) => 'Exp_' + (i + 1))]) player.node(n)?.el.classList.add('uia-tip');
  cleanups.push(reading.subscribe(() => renderVitals()));
  const respawn = artButton('Respawn', () => send.respawn());
  respawn.classList.add('uia-respawn');
  player.node('Player_Window')!.el.append(respawn);
  /** The client's two-part bars: the filled half grows to the value over the bar's whole width, the empty half fills the rest. */
  function split(view: UiaView, filled: string, empty: string, frac: number) {
    const f = view.node(filled), e = view.node(empty);
    if (!f || !e) return;
    const x0 = f.w.x, total = e.w.x + e.w.w - f.w.x;
    const fw = Math.round(total * Math.max(0, Math.min(1, frac)));
    const fi0 = f.w.images[0], ei0 = e.w.images[0];
    if (!inputs.changed('split:' + filled, fw, total, fi0 && L.art.get(fi0.rid), ei0 && L.art.get(ei0.rid))) return;
    view.rect(filled, { w: fw });
    view.rect(empty, { x: x0 + fw, w: total - fw });
    const fi = f.w.images[0], ei = e.w.images[0], ft = fi && L.art.get(fi.rid), et = ei && L.art.get(ei.rid);
    if (ft) { const st = spriteStyle(ft, { ...fi.src, w: fw || 1 }, fw || 1, f.w.h); f.el.style.backgroundSize = st.size; f.el.style.backgroundPosition = st.position; }
    if (et) { const st = spriteStyle(et, { ...ei.src, x: ei.src.x + ei.src.w - (total - fw), w: total - fw || 1 }, total - fw || 1, e.w.h); e.el.style.backgroundSize = st.size; e.el.style.backgroundPosition = st.position; }
  }
  /**
   * A window's condition icons (BuffHud_CondFlag_List under the player window, Target_CondFlag_List under the target
   * window): one per ConditionStateFlags bit with a state icon (./conditions.ts), named by its tooltip.
   */
  const condIcons = new Map<number, string | null>();
  let condIconsVersion = 0;
  function renderConditions(view: UiaView, list: string, flags: number | null | undefined) {
    const conds = conditionsOf(flags);
    if (!inputs.changed('cond:' + list, flags ?? 0, condIconsVersion)) return;
    const box = view.content(list, 'uia-conds');
    if (!box) return;
    box.replaceChildren(...conds.map((c) => {
      const el = h('div', { class: 'uia-cond', title: c.label, 'data-cond': c.key });
      const url = condIcons.get(c.rid);
      if (url) el.style.backgroundImage = `url("${url}")`;
      else if (url === undefined) {
        condIcons.set(c.rid, null);
        data.icon(c.rid).then((u) => { condIcons.set(c.rid, u ?? null); if (u) { condIconsVersion++; renderVitals(); renderTarget(); } });
      }
      return el;
    }));
  }
  function renderVitals() {
    const s = state.self;
    renderConditions(player, 'BuffHud_CondFlag_List', s.conditions);
    // every value this render reads must be an input (a value left out stops updating: the PvP flag did)
    if (!inputs.changed('vitals', s.name, s.level, s.health, s.maxHealth, s.is, s.isMax, s.isDead, s.pvp, state.exp, state.info, state.stockRelease, reading.prefs.playerBarText)) return;
    player.text('Player_Label_Name', s.name || '—');
    player.text('Player_Label_Level', s.level ? String(s.level) : '');
    player.show('Player_PVP_Flag', s.pvp); // the own PvP flag (ConditionStateFlags 0x01000000, HudState.setConditions)
    split(player, 'Player_Image_Health_Filled', 'Player_Image_Health_Empty', s.maxHealth ? s.health / s.maxHealth : 0);
    split(player, 'Player_Image_InnerStrength', 'Player_Image_InnerStrength_Committed', s.isMax ? s.is / s.isMax : 0);
    const vt = vitalsText(str, s, reading.prefs.playerBarText);
    player.text('Player_Label_Health', vt.healthLabel ?? '');
    player.text('Player_Label_InnerStrength', vt.innerStrengthLabel ?? '');
    // only the labels' text: in Player.uia the bars' images are the labels' children
    player.node('Player_Label_Health')?.el.classList.toggle('uia-notext', vt.healthLabel === null);
    player.node('Player_Label_InnerStrength')?.el.classList.toggle('uia-notext', vt.innerStrengthLabel === null);
    tip('Player_Image_Health_BG', vt.healthTip);
    tip('Player_Image_InnerStrength_BG', vt.innerStrengthTip);
    // Experience: the pips and the thin bar as client.dll computes them from the total (./player-experience.ts): the
    // first pip from a level's first point, all ten only at the experience cap; the same tooltip on the level, the bar
    // and the pips.
    const xp = expDisplay(state.exp), xpTip = expTooltip(str, state.exp, xp);
    for (let i = 1; i <= 10; i++) { player.show('Exp_' + i, i <= xp.pips); tip('Exp_' + i, xpTip); }
    player.progress('Player_Progress_Experience', xp.bar / 100);
    tip('Player_Progress_Experience', xpTip);
    tip('Player_Label_Level', xpTip);
    respawn.classList.toggle('uia-hidden', state.stockRelease || !(s.isDead || (s.maxHealth > 0 && !s.health)));
  }

  await yieldNow();
  // ================================================================ target (Target.uia) and the nearby list
  const target = mount('target', ['Target_Window', ...CHEVRONS])!;
  const nearbyEl = h('div', { class: 'uia-nearby' });
  const opposingEl = h('div', { class: 'mxo-target-of-target', hidden: true });
  target.node('Target_Window')!.el.append(nearbyEl, opposingEl);
  let nearbyKey = '';
  /**
   * docs/PERF.md: the nearby rows by view, kept and updated in place. Rebuilding all 12 rows on every distance change
   * (4 times a second while running) drew 24 new bitmap-text canvases each time, and the font module kept every one.
   */
  const nearbyRows = new Map<number, { row: HTMLElement; name: ReturnType<typeof stxt>; dist: ReturnType<typeof stxt> }>();
  function renderTarget() {
    const en = state.target != null ? state.entities.get(state.target) : undefined;
    const f = game.position();
    const stat = !en ? state.staticTarget : null; // [s8social] a vendor NPC (a static, no server view)
    const opponent = en && reading.prefs.plates.targetOfTarget ? game.opponent?.(en.view) : undefined;
    const opponentName = opponent === state.self.view ? 'You' : opponent == null ? undefined : state.entities.get(opponent)?.name;
    const enPos = en ? game.entityPos?.(en.view) ?? en.pos : null;
    const metres = f && enPos ? (Math.hypot(enPos[0] - f[0], enPos[2] - f[2]) / 100).toFixed(1) : '';
    if (inputs.changed('target', state.self.level, en, en?.name, en?.kind, en?.level, en?.health, en?.maxHealth, en?.attrs, stat, stat?.name, opponentName, metres)) renderTargetWindow(en, stat, opponentName, metres);
    renderConditions(target, 'Target_CondFlag_List', en ? game.conditions?.(en.view) ?? en.conditions : undefined);
    renderNearby();
  }
  function renderTargetWindow(en: ReturnType<typeof state.entities.get>, stat: typeof state.staticTarget, opponentName: string | undefined, metres: string) {
    // with nothing targeted the stock window is hidden (TargetDontShowWhenClear, ./target-clear.ts); the web's nearby
    // list under it stays, so a target can still be picked
    target.node('Target_Window')!.el.classList.toggle('uia-target-clear', !targetWindowShown(!!(en || stat)));
    opposingEl.hidden = !opponentName;
    if (opponentName && opposingEl.textContent !== 'Targeting ' + opponentName) opposingEl.textContent = 'Targeting ' + opponentName;
    // Con-level colour from client.dll viewtarget.cpp 0x621014d3 -> 0x625a81d0 -> 0x6258dfa0 (./target-con.ts).
    const conStyle = targetNameColor(en ? { kind: en.kind, level: en.level } : stat ? { kind: 'object' } : null, state.self.level);
    const conCss = color(conStyle);
    target.text('Target_Label_Name', en ? en.name : stat ? stat.name : 'No target', conCss);
    const nameEl = target.node('Target_Label_Name')?.el;
    if (nameEl) { nameEl.dataset.conStyle = conStyle; nameEl.dataset.color = conCss; }
    target.text('Target_Label_Level', en?.level != null ? String(en.level) : '');
    target.progress('Target_Progress_Health', en?.maxHealth ? (en.health ?? 0) / en.maxHealth : 0);
    // NPCRank (view attribute; 1 boss, 2 tough, 3 weakling): three, two or one chevrons, as client.dll (./target-rank.ts).
    const rank = en?.kind === 'npc' ? hexAttrUint(en.attrs.NPCRank) ?? 0 : 0;
    chevronsShown(rank).forEach((on, i) => target.show(CHEVRONS[i], on));
    const tw = target.node('Target_Window')!.el;
    tw.title = en ? `${en.kind} · view ${en.view} · goid ${en.goid}${rank ? ` · rank ${rank}${RANK_NAMES[rank] ? ` (${RANK_NAMES[rank]})` : ''}` : ''}${en.maxHealth ? ` · health ${en.health} / ${en.maxHealth}` : ''}${metres ? ` · ${metres} m` : ''}` : 'Tab: next target';
  }
  function renderNearby() {
    const list = core.nearby().slice(0, 12);
    const key = list.map((e) => `${e.view}:${e.name}:${Number.isFinite(e.d) ? e.d.toFixed(0) : ''}`).join('|') + '#' + state.target;
    if (key === nearbyKey) return;
    nearbyKey = key;
    const keep = new Set<number>();
    const rows = list.map((e) => {
      keep.add(e.view);
      let r = nearbyRows.get(e.view);
      if (!r) {
        // cached by text: the distances change several times a second while running and cycle through few values
        const name = stxt('#fff', 1, true), dist = stxt(color('Text_Disabled'), 1, true);
        r = { row: h('div', { class: 'uia-row', onclick: () => send.target(e.view) }, name.el, dist.el), name, dist };
        nearbyRows.set(e.view, r);
      }
      const cls = 'uia-row' + (e.view === state.target ? ' sel' : '');
      if (r.row.className !== cls) r.row.className = cls;
      r.name.set(e.name, e.kind === 'npc' ? color('Text_Chat_System_Combat_Dmg_Other', '#f97') : e.kind === 'player' ? color('Text_Normal', '#fff') : color('Text_Disabled'));
      r.dist.set(Number.isFinite(e.d) ? e.d.toFixed(0) + ' m' : '');
      return r.row;
    });
    for (const v of [...nearbyRows.keys()]) if (!keep.has(v)) nearbyRows.delete(v);
    const kids = nearbyEl.children;
    if (rows.length !== kids.length || rows.some((r, i) => kids[i] !== r)) nearbyEl.replaceChildren(...rows);
  }

  await yieldNow();
  // ================================================================ ability bar (ToolBar.uia, both rows) and cast bar (Casting.uia)
  const toolbar = mount('toolbar', ['ToolBar_Background'])!;
  const second = prefs.prefs.secondHotbar;
  toolbar.show('Image_ToolBar_alt', second);
  for (let i = 1; i <= 10; i++) { toolbar.show('Image_Number_Red' + i, false); toolbar.show('Image_Number_Red' + i + '_alt', false); }
  // Toolbar_EmptySlot_REF is the editor's reference copy of an empty slot (off the bar, at 238,180).
  for (const n of ['Toolbar_SpecMoveHit', 'Toolbar_SpecMoveFail', 'Toolbar_EmptySlot_REF']) toolbar.show(n, false);
  // the tactic slots' statics are hidden at setup (./toolbar-tactics.ts)
  for (const n of ['Image_IconStatic_ForceCombat', 'Image_IconStatic_FreeFire']) toolbar.show(n, false);
  /** Shared combat-usability context for Force Combat & Free Fire (client.dll 0x621a1ff0 / 0x621a22a0). */
  function tacticContext() {
    const en = state.target != null ? state.entities.get(state.target) : undefined;
    const selfDead = state.self.isDead || (state.self.maxHealth > 0 && state.self.health <= 0);
    const inFight = game.inFight?.() ?? game.opponent?.(state.self.view) !== undefined;
    return {
      selfPos: game.position(),
      selfDead,
      inFight,
      target: en ? { kind: en.kind, pos: game.entityPos?.(en.view) ?? en.pos, isDead: en.isDead, health: en.health, self: en.view === state.self.view } : null,
    };
  }
  // Lazy cache of GOB AbilityFields for stock ToolBar tooltips (client.dll 0x621e9260 -> ./toolbar-tooltips.ts).
  let barDestroyed = false;
  cleanups.push(() => { barDestroyed = true; });
  const abilityFieldsCache = new Map<number, Record<string, number>>();
  const abilityFieldsPending = new Set<number>();
  function abFields(id: number): Record<string, number> | undefined {
    const hit = abilityFieldsCache.get(id);
    if (hit) return hit;
    if (!abilityFieldsPending.has(id)) {
      abilityFieldsPending.add(id);
      data.abilityFields(id).then((f) => {
        abilityFieldsCache.set(id, f);
        abilityFieldsPending.delete(id);
        if (!barDestroyed) renderBar();
      }, () => { abilityFieldsPending.delete(id); });
    }
    return undefined;
  }
  const strRaw = (id: number) => data.str(id) ?? ctx.str(id);
  /** Force Combat's icon (client.dll 0x621037a0) & tooltip (0x62103a8a..0x62103ab6 / 0x6210633b). */
  function renderForceCombat() {
    const fc = forceCombatIcon(game.forceCombat?.(), (slot) => state.inventory.get(slot)?.goid);
    const n = fc.kind === 'item' ? named('item', fc.goid) : named('ability', fc.id);
    const f = fc.kind === 'ability' ? abFields(fc.id) : undefined;
    const usable = canForceCombat(tacticContext());
    if (!inputs.changed('toolbar:forcecombat', fc.kind, fc.kind === 'item' ? fc.goid : fc.id, n?.name, n?.icon, n?.range, f, usable)) return;
    const icon = toolbar.node('Image_Icon_ForceCombat');
    if (!icon) return;
    icon.el.dataset.forcecombat = fc.kind === 'item' ? `item:${fc.goid}` : `ability:${fc.id}`;
    icon.el.dataset.usable = usable ? '1' : '0';
    icon.el.classList.toggle('uia-tactic-grey', !usable);
    toolbar.icon('Image_Icon_ForceCombat', n?.icon);
    const fcTip = fc.kind === 'item'
      ? (n ? formatWeaponTooltip({ name: n.name, range: n.range, str: strRaw }) : strRaw(TOOLBAR_TIP_STR.forceCombatInit) ?? 'Initiate Close-Quarters Interlock Combat')
      : (n ? formatAbilityTooltip({ name: n.name, fields: f, str: strRaw }) : strRaw(TOOLBAR_TIP_STR.forceCombatInit) ?? 'Initiate Close-Quarters Interlock Combat');
    const fcBtn = toolbar.node('Button_Force_Combat');
    if (fcBtn) fcBtn.el.title = fcTip;
    icon.el.title = fcTip;
    // MouseText.uia: FormatTooltip's record with the mode set to 1 (0x62103a91)
    const fcInfo = n ? { ...(fc.kind === 'item' ? weaponMouseText({ name: n.name, range: n.range, str: strRaw }) : abilityMouseText({ name: n.name, fields: f, str: strRaw })), mode: 1 as const } : { title: fcTip, mode: 1 as const };
    setMouseText(fcBtn?.el, fcInfo);
    setMouseText(icon.el, fcInfo);
  }
  /** Free Fire's icon (0x62103be0) & tooltip (0x62103cc1 empty fists, 0x62103e36..0x62103e62 weapon). */
  function renderFreeFire() {
    const ff = freeFireIcon(game.freeFireSlot?.(), (slot) => state.inventory.get(slot)?.goid);
    const n = ff.kind === 'item' ? named('item', ff.goid) : undefined;
    const ref = toolbar.node('Toolbar_EmptySlot_REF')?.w.images[0];
    const tex = ref ? L.art.get(ref.rid) : undefined;
    const usable = canFreeFire({ ...tacticContext(), armed: ff.kind === 'item', rangeMetres: n?.range });
    if (!inputs.changed('toolbar:freefire', ff.kind, ff.kind === 'item' ? ff.goid : 0, n?.name, n?.icon, n?.range, tex, usable)) return;
    const icon = toolbar.node('Image_Icon_FreeFire');
    if (!icon) return;
    icon.el.dataset.freefire = ff.kind;
    icon.el.dataset.usable = usable ? '1' : '0';
    icon.el.classList.toggle('uia-tactic-grey', !usable);
    const ffTip = ff.kind === 'item' && n ? formatWeaponTooltip({ name: n.name, range: n.range, str: strRaw }) : '';
    const ffBtn = toolbar.node('Button_Free_Fire');
    if (ffBtn) ffBtn.el.title = ffTip;
    icon.el.title = ffTip;
    const ffInfo = ff.kind === 'item' && n ? { ...weaponMouseText({ name: n.name, range: n.range, str: strRaw }), mode: 1 as const } : undefined;
    setMouseText(ffBtn?.el, ffInfo);
    setMouseText(icon.el, ffInfo);
    if (ff.kind === 'item') { toolbar.icon('Image_Icon_FreeFire', n?.icon); return; }
    toolbar.icon('Image_Icon_FreeFire', undefined);
    if (!tex || !ref) return;
    const st = spriteStyle(tex, ref.src, icon.w.w, icon.w.h);
    Object.assign(icon.el.style, { backgroundImage: `url("${tex.url}")`, backgroundSize: st.size, backgroundPosition: st.position, backgroundRepeat: 'no-repeat' });
  }
  /** The slot numbers cut from Image_ToolBar's texture, as the client's setup does (./toolbar-numbers.ts). */
  function cutNumbers() {
    const im = toolbar.node('Image_ToolBar')?.w.images[0];
    const tex = im ? L.art.get(im.rid) : undefined;
    if (!inputs.changed('toolbar:numbers', tex) || !tex) return;
    for (const row of [0, 1] as const) for (let i = 0; i < 10; i++) {
      const n = toolbar.node('Image_Number' + (i + 1) + (row ? '_alt' : ''));
      if (!n) continue;
      const st = spriteStyle(tex, toolbarNumberRect(row, i), n.w.w, n.w.h);
      n.el.style.backgroundImage = `url("${tex.url}")`;
      n.el.style.backgroundSize = st.size;
      n.el.style.backgroundPosition = st.position;
      n.el.dataset.cut = `${row}:${i}`;
    }
  }
  let pane = 0;
  const PANES = 10;
  /** Every loaded ability by slot; pane p shows the p-th ten on the first row, the next ten on the second. */
  const allLoaded = () => [...state.loaded.entries()].sort((a, b) => a[0] - b[0]);
  const barAt = (row: 0 | 1, i: number) => allLoaded()[((pane + row) % PANES) * 10 + i];
  const castAt = (row: 0 | 1, i: number) => { const a = barAt(row, i); if (a) send.cast(a[1].id); };
  for (let i = 1; i <= 10; i++) {
    toolbar.onClick('Button_Item' + i, () => castAt(0, i - 1));
    toolbar.onClick('Button_Item' + i + '_alt', () => castAt(1, i - 1));
  }
  const step = (d: number) => { pane = (pane + d + PANES) % PANES; renderBar(); };
  toolbar.onClick('Button_ToolBar_Previous', () => step(-1));
  toolbar.onClick('Button_ToolBar_Next', () => step(1));
  toolbar.onClick('Button_ToolBar_Previous_alt', () => step(-1));
  toolbar.onClick('Button_ToolBar_Next_alt', () => step(1));
  // ToolBar.uia tactic slots: Button_Force_Combat (0x62103680) and Button_Free_Fire (0x62103570).
  toolbar.onClick('Button_Force_Combat', () => game.forceCombatAct?.());
  toolbar.onClick('Button_Free_Fire', () => game.freeFireAct?.());
  // Stock CombatPicker.uia (0x7a000034, view 0x4e): ToolBar_StylePickerButton (TbFP 0x62103050) and
  // ToolBar_FreeFirePickerButton (TbFF 0x62103100) toggle the Close Combat / Free Fire style & weapon picker.
  const combatPicker = mount('combatPicker', ['CombatPicker_Background'], false, 'combatPicker', false);
  let pickerMode: CombatPickerMode | null = null;
  /** Which button the picker hangs from: the ToolBar's, or Interlock.uia's Interlock_StylePicker (0x620b77f0). */
  let pickerFrom: 'toolbar' | 'interlock' = 'toolbar';
  let interlockView: UiaView | undefined;
  let pickerAdvancedOpen = false;
  let pickerKey = '';
  let pickerBasicGrid: HTMLElement | null = null;
  let pickerAdvGrid: HTMLElement | null = null;
  if (combatPicker) {
    frames.delete('combatPicker'); // transient popup picker, not a persistent HUD layout frame
    combatPicker.show('CombatPicker_AdvanceDropDownButton', false);
    combatPicker.show('CombatPicker_Advanced_Background', false);
    const basicEl = combatPicker.node('CombatPicker_Basic_Picker')?.el;
    if (basicEl) {
      pickerBasicGrid = h('div', { class: 'uia-cp-grid uia-cp-basic' });
      basicEl.prepend(pickerBasicGrid);
    }
    const advEl = combatPicker.node('CombatPicker_Advanced_Picker')?.el;
    if (advEl) {
      pickerAdvGrid = h('div', { class: 'uia-cp-grid uia-cp-adv' });
      advEl.prepend(pickerAdvGrid);
    }
    combatPicker.onClick('CombatPicker_AdvanceDropDownButton', () => {
      pickerAdvancedOpen = !pickerAdvancedOpen;
      combatPicker.show('CombatPicker_Advanced_Background', pickerAdvancedOpen);
    });
  }
  placeCombatPicker = () => {
    if (!combatPicker || !pickerMode || !isVisible('combatPicker')) return;
    const p = placed.get('combatPicker'), tp = placed.get(pickerFrom);
    const btn = pickerFrom === 'interlock' ? interlockView?.node('Interlock_StylePicker')
      : toolbar.node(pickerMode === 'closeCombat' ? 'ToolBar_StylePickerButton' : 'ToolBar_FreeFirePickerButton');
    if (!p || !tp || !btn) return;
    const tk = scaleOf(tp);
    const btnRect = { x: tp.at.x + (btn.cur.x - tp.view.box.x) * tk, y: tp.at.y + (btn.cur.y - tp.view.box.y) * tk, w: btn.cur.w * tk, h: btn.cur.h * tk };
    const pos = pickerAnchor(btnRect, { w: combatPicker.box.w, h: combatPicker.box.h }, scr());
    p.at = pos;
    combatPicker.el.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
  };
  function closeCombatPicker() {
    if (!combatPicker || !pickerMode) return;
    pickerMode = null;
    pickerAdvancedOpen = false;
    pickerKey = '';
    combatPicker.show('CombatPicker_Advanced_Background', false);
    combatPicker.el.dataset.mode = '';
    setVisible('combatPicker', false);
  }
  function makePickerCell(mode: CombatPickerMode, entry: PickerEntry | null, index: number): HTMLElement {
    const cell = h('div', { class: 'uia-cp-cell', 'data-index': String(index) });
    if (!entry) { cell.classList.add('uia-cp-empty'); return cell; }
    const sel = isPickerEntrySelected(mode, entry, game.forceCombat?.(), game.freeFireSlot?.());
    cell.dataset.selected = sel ? '1' : '0';
    if (entry.kind === 'ability') {
      const n = named('ability', entry.id);
      const f = abFields(entry.id);
      const lvl = [...state.loaded.values()].find((a) => a.id === entry.id)?.level;
      cell.dataset.kind = 'ability';
      cell.dataset.ability = String(entry.id);
      if (n?.icon) cell.style.backgroundImage = `url("${n.icon}")`;
      cell.title = n ? formatAbilityTooltip({ name: n.name, level: lvl, fields: f, str: strRaw }) : `ability ${entry.id}`;
      if (n) setMouseText(cell, abilityMouseText({ name: n.name, level: lvl, fields: f, str: strRaw, icon: n.icon }));
      cell.addEventListener('click', () => {
        closeCombatPicker();
        game.selectForceCombat?.({ ability: entry.id });
        renderBar();
      });
    } else {
      const n = named('item', entry.goid);
      cell.dataset.kind = 'weapon';
      cell.dataset.slot = String(entry.slot);
      cell.dataset.goid = String(entry.goid);
      if (n?.icon) cell.style.backgroundImage = `url("${n.icon}")`;
      cell.title = n ? formatWeaponTooltip({ name: n.name, range: n.range, str: strRaw }) : `item ${entry.goid}`;
      if (n) setMouseText(cell, weaponMouseText({ name: n.name, range: n.range, str: strRaw, icon: n.icon }));
      cell.addEventListener('click', () => {
        closeCombatPicker();
        if (mode === 'closeCombat') game.selectForceCombat?.({ slot: entry.slot });
        else game.selectFreeFire?.(entry.slot);
        renderBar();
      });
    }
    return cell;
  }
  function renderCombatPicker() {
    if (!combatPicker || !pickerMode || !pickerBasicGrid) return;
    const loadedIds = new Set([...state.loaded.values()].map((a) => a.id));
    const styles = availableFightingStyles(loadedIds);
    const weapons = bagWeaponSlots(state.inventory, (goid) => named('item', goid)?.category);
    const fc = game.forceCombat?.() ?? 0;
    const ff = game.freeFireSlot?.() ?? 0x6b;
    const key = [
      pickerMode, fc, ff,
      styles.map((id) => `${id}:${named('ability', id)?.icon ? 1 : 0}:${abFields(id) ? 1 : 0}`).join(','),
      weapons.map((w) => `${w.slot}:${w.goid}:${named('item', w.goid)?.icon ? 1 : 0}`).join(','),
    ].join('|');
    if (key === pickerKey) return;
    pickerKey = key;
    const grid = buildPickerCells(pickerMode, styles, weapons);
    combatPicker.el.dataset.mode = pickerMode;
    pickerBasicGrid.replaceChildren(...grid.basic.map((e, i) => makePickerCell(pickerMode!, e, i)));
    combatPicker.show('CombatPicker_AdvanceDropDownButton', grid.showAdvancedButton);
    if (!grid.showAdvancedButton) {
      pickerAdvancedOpen = false;
      combatPicker.show('CombatPicker_Advanced_Background', false);
    }
    if (pickerAdvGrid) pickerAdvGrid.replaceChildren(...grid.advanced.map((e, i) => makePickerCell(pickerMode!, e, i)));
  }
  function toggleCombatPicker(mode: CombatPickerMode, from: 'toolbar' | 'interlock' = 'toolbar') {
    if (!combatPicker) return;
    if (pickerMode === mode && pickerFrom === from && isVisible('combatPicker')) { closeCombatPicker(); return; }
    pickerMode = mode;
    pickerFrom = from;
    pickerAdvancedOpen = false;
    combatPicker.show('CombatPicker_Advanced_Background', false);
    renderCombatPicker();
    setVisible('combatPicker', true);
    placeCombatPicker?.();
    if (document.pointerLockElement) document.exitPointerLock();
  }
  toolbar.onClick('ToolBar_StylePickerButton', () => toggleCombatPicker('closeCombat'));
  toolbar.onClick('ToolBar_FreeFirePickerButton', () => toggleCombatPicker('freeFire'));
  const onPickerEsc = (e: KeyboardEvent) => { if (e.key === 'Escape' && pickerMode) closeCombatPicker(); };
  const onPickerOutside = (e: PointerEvent) => {
    if (!combatPicker || !pickerMode) return;
    const t = e.target as Node | null;
    if (t && (combatPicker.el.contains(t)
      || toolbar.node('ToolBar_StylePickerButton')?.el.contains(t)
      || toolbar.node('ToolBar_FreeFirePickerButton')?.el.contains(t)
      || interlockView?.node('Interlock_StylePicker')?.el.contains(t))) return;
    closeCombatPicker();
  };
  addEventListener('keydown', onPickerEsc, true);
  addEventListener('pointerdown', onPickerOutside, true);
  cleanups.push(() => { removeEventListener('keydown', onPickerEsc, true); removeEventListener('pointerdown', onPickerOutside, true); });
  // ================================================================ the close-combat window (Interlock.uia, view 0x0e; ./interlock.ts)
  // Built hidden; OpenView(0x0e) on entering interlock (0x6219f1c7), CloseView on leaving (0x621a090e). With the stock
  // cvars (CombatUINoTacticsBar 1, CombatUINoWWCode 1) the constructor leaves nothing of it drawn; the web's
  // "Interlock tactics bar" option is CombatUINoTacticsBar 0.
  const tacticsBarOn = prefs.prefs.combatTacticsBar;
  interlockView = mount('interlock', undefined, false, 'interlock', false);
  let interlockOpen = false;
  if (interlockView) {
    const il = interlockView;
    frames.delete('interlock'); // opened and closed by the fight, not a window of its own
    il.el.dataset.tacticsBar = tacticsBarOn ? '1' : '0';
    for (const n of interlockHiddenAtSetup({ noTacticsBar: !tacticsBarOn, noWWCode: true })) il.show(n, false);
    if (tacticsBarOn) {
      for (const n of interlockTacticsBarShown()) il.show(n, true);
      const styleBg = il.node('Interlock_StyleBG');
      if (styleBg) {
        const widths = Object.fromEntries(['Interlock_SpeedBG_Button', 'Interlock_PowerBG_Button', 'Interlock_GrabBG_Button', 'Interlock_BlockBG_Button'].map((n) => [n, il.node(n)?.cur.w ?? 36]));
        for (const [n, at] of Object.entries(packTacticBackgrounds(styleBg.cur, widths))) {
          const bg = il.node(n);
          // 0x620b91c7 moves the background; its button keeps its place in it (SnapTo None)
          if (bg) il.setRect(n, { x: at.x, y: at.y, w: bg.cur.w, h: bg.cur.h });
        }
      }
    }
    // The buttons' actions (0x620baba0), whatever the cvars: hidden ones simply can't be clicked.
    for (const node of il.nodes) {
      const act = interlockAction(node.w.action);
      if (!act || node.w.className !== 'Button') continue;
      il.onClick(node.w.name, () => {
        if (act.kind === 'tactic') { game.interlockTactic?.(act.tactic, act.setting); renderInterlock(); }
        else if (act.kind === 'withdraw') { game.interlockWithdraw?.(); renderInterlock(); }
        else toggleCombatPicker('closeCombat', 'interlock');
      });
    }
  }
  /** Opens/closes the view with the fight and keeps Button_Style's icon and the Active_Tactic_Border current. */
  function renderInterlock() {
    const il = interlockView;
    if (!il) return;
    const fight = !!game.inFight?.();
    if (fight !== interlockOpen) {
      interlockOpen = fight;
      setVisible('interlock', fight);
      if (!fight && pickerFrom === 'interlock') closeCombatPicker();
      // 0x62102ab0: with the tactics bar on, the ToolBar's Force Combat widgets give way to it for the fight
      if (tacticsBarOn) for (const n of TOOLBAR_HIDDEN_WITH_TACTICS_BAR) toolbar.show(n, !fight);
      il.el.dataset.open = fight ? '1' : '0';
    }
    if (!fight || !tacticsBarOn) return;
    // Button_Style: the Force Combat style's icon (0x620b8350)
    const fc = forceCombatIcon(game.forceCombat?.(), (slot) => state.inventory.get(slot)?.goid);
    const n = fc.kind === 'item' ? named('item', fc.goid) : named('ability', fc.id);
    il.icon('Interlock_Button_Style', n?.icon);
    // Active_Tactic_Border centred on the pending tactic's button (0x620b7a50); it lives inside the queue's
    // Player_Next_Tactic, so with CombatUINoWWCode 1 it is not drawn, as in the client.
    const which = activeTacticButton(game.interlockTacticNow?.(), !!game.interlockWithdrawing?.());
    const btn = which ? il.node(which) : undefined, border = il.node('Interlock_Active_Tactic_Border');
    il.show('Interlock_Active_Tactic_Border', !!btn);
    if (btn && border) {
      const at = centreOn(btn.cur, border.cur);
      if (at.x !== border.cur.x || at.y !== border.cur.y) il.setRect('Interlock_Active_Tactic_Border', { x: at.x, y: at.y, w: border.cur.w, h: border.cur.h });
    }
    il.el.dataset.tactic = which ?? '';
  }
  const casting = mount('casting', ['Casting_BG'], false);
  // Stock CUIWipe cooldown radial sweep (client.dll 0x621064c7..0x62106504, ./toolbar-cooldown.ts): one overlay child
  // inside each Image_Icon (covering the 32x32 icon, underneath Image_Number), driven by rAF only while active.
  const cdWipes: (HTMLElement | undefined)[][] = [[], []];
  const cdLastBg: string[][] = [Array(10).fill(''), Array(10).fill('')];
  for (const row of [0, 1] as const) {
    const sfx = row ? '_alt' : '';
    for (let i = 1; i <= 10; i++) {
      const icon = toolbar.node('Image_Icon' + i + sfx);
      if (!icon) { cdWipes[row].push(undefined); continue; }
      const wipe = h('div', { class: 'uia-cd-wipe uia-hidden', 'data-active': '0', 'data-remain-deg': '0' });
      icon.el.append(wipe);
      cdWipes[row].push(wipe);
    }
  }
  let cdRaf = 0;
  function renderCooldowns(now: number, loaded: [number, { id: number; level: number }][]) {
    let anyActive = false;
    const rows: (0 | 1)[] = second ? [0, 1] : [0];
    for (const row of rows) {
      const sfx = row ? '_alt' : '';
      for (let i = 1; i <= 10; i++) {
        const a = loaded[((pane + row) % PANES) * 10 + i - 1];
        const cd = a ? state.cooldowns.get(a[1].id) : undefined;
        const sweep = cooldownSweep(cd, now);
        const wipe = cdWipes[row][i - 1];
        const btn = toolbar.node('Button_Item' + i + sfx);
        if (sweep.active) anyActive = true;
        if (btn) btn.el.classList.toggle('uia-cooldown', sweep.active);
        if (!wipe) continue;
        const activeStr = sweep.active ? '1' : '0';
        if (wipe.dataset.active !== activeStr) {
          wipe.dataset.active = activeStr;
          wipe.classList.toggle('uia-hidden', !sweep.active);
        }
        if (cdLastBg[row][i - 1] !== sweep.background) {
          cdLastBg[row][i - 1] = sweep.background;
          wipe.style.background = sweep.background;
        }
        if (sweep.active) {
          wipe.dataset.remainDeg = String(sweep.remainDeg);
          wipe.dataset.progress = sweep.progress.toFixed(3);
        } else if (wipe.dataset.remainDeg !== '0') {
          wipe.dataset.remainDeg = '0';
          wipe.dataset.progress = '1.000';
        }
      }
    }
    if (anyActive) {
      if (!cdRaf) cdRaf = requestAnimationFrame(stepCooldowns);
    } else if (cdRaf) {
      cancelAnimationFrame(cdRaf);
      cdRaf = 0;
    }
  }
  function stepCooldowns() {
    cdRaf = 0;
    renderCooldowns(performance.now(), allLoaded());
  }
  cleanups.push(() => { if (cdRaf) { cancelAnimationFrame(cdRaf); cdRaf = 0; } });

  function renderRow(row: 0 | 1, loaded: [number, { id: number; level: number }][]) {
    const sfx = row ? '_alt' : '';
    toolbar.text('Text_ToolBar_Pane' + sfx, String(((pane + row) % PANES) + 1));
    for (let i = 1; i <= 10; i++) {
      const a = loaded[((pane + row) % PANES) * 10 + i - 1];
      const n = a ? named('ability', a[1].id) : undefined;
      const f = a ? abFields(a[1].id) : undefined;
      // the slot's inputs: ability, its name, icon and GOB fields (cooldown sweeps update independently via renderCooldowns)
      if (!inputs.changed(`slot${row}:${i}`, a?.[1].id, a?.[1].level, n, n?.name, n?.icon, f)) continue;
      toolbar.icon('Image_Icon' + i + sfx, n?.icon);
      // an empty slot shows only the strip and its number; the static animation is hidden (./toolbar-slots.ts)
      const parts = toolbarSlot(!!a);
      toolbar.show(row ? `Image_IconStatic_${i}_alt` : 'Image_IconStatic_' + i, parts.iconStatic);
      toolbar.show('Button_Item' + i + sfx, parts.button);
      const slotTip = n ? formatAbilityTooltip({ name: n.name, level: a![1].level, fields: f, str: strRaw }) : '';
      const btn = toolbar.node('Button_Item' + i + sfx);
      if (btn) btn.el.title = slotTip;
      const ic = toolbar.node('Image_Icon' + i + sfx);
      if (ic) ic.el.title = slotTip;
      // MouseText.uia: the slot's shortcut record (0x621043d6, FormatTooltip 0x621eea70: icon, name, level, costs)
      const slotInfo = n ? abilityMouseText({ name: n.name, level: a![1].level, fields: f, str: strRaw, icon: n.icon }) : undefined;
      setMouseText(btn?.el, slotInfo);
      setMouseText(ic?.el, slotInfo);
    }
  }
  let castRaf = 0;
  let castLastOpacity = '';
  let castLastPhase = '';
  function renderCasting(now: number) {
    if (!casting) return;
    const c = state.casting;
    const snap = castingBarState(c, now);
    // shown or hidden on a change only (showing also brings the window to the front)
    if (!inputs.enabled || isVisible('casting') !== snap.visible) setVisible('casting', snap.visible);
    const bg = casting.node('Casting_BG');
    if (bg && castLastPhase !== snap.phase) { castLastPhase = snap.phase; bg.el.dataset.phase = snap.phase; }
    if (snap.visible && c) {
      casting.progress('Casting_Bar', snap.progress);
      casting.progressColor('Casting_Bar', snap.color);
      const label = snap.interrupted ? (data.str(CASTING_INTERRUPTED_STR) ?? 'Interrupted') : named('ability', c.id).name;
      casting.text('Casting_Text', label);
      const op = snap.opacity >= 1 ? '1' : snap.opacity.toFixed(3);
      if (castLastOpacity !== op) { castLastOpacity = op; casting.el.style.opacity = op; }
      if (!castRaf) castRaf = requestAnimationFrame(stepCasting);
    } else {
      if (castLastOpacity !== '1') { castLastOpacity = '1'; casting.el.style.opacity = '1'; }
      if (castRaf) { cancelAnimationFrame(castRaf); castRaf = 0; }
    }
  }
  function stepCasting() {
    castRaf = 0;
    renderCasting(performance.now());
  }
  cleanups.push(() => { if (castRaf) { cancelAnimationFrame(castRaf); castRaf = 0; } });

  function renderBar() {
    renderForceCombat();
    renderFreeFire();
    cutNumbers();
    const now = performance.now();
    const loaded = allLoaded();
    renderRow(0, loaded);
    if (second) renderRow(1, loaded);
    renderCooldowns(now, loaded);
    renderCasting(now);
    if (pickerMode) renderCombatPicker();
  }

  await yieldNow();
  // ================================================================ chat (Chat_Text.uia, Chat_Toolbar.uia, Chat_BuddyList.uia, Chat_Streams.uia)
  const chat = mount('chat', ['Chat_Window_Main'])!;
  const chatTb = mount('chatToolbar', undefined, false, 'chatToolbar', false);
  // Hidden as the chat view's setup leaves them (0x6206aee0). Skip Tutorial comes back on an 81 02 (./missions.ts); the
  // AOL icon never does (its setter 0x620619b0 has no caller or reference in client.dll: the old AIM link).
  for (const n of ['Chat_Text_Button_Skip', 'Chat_AOL_Icon', 'Chat_Popup_BG']) chat.show(n, false);
  // the line colour per channel, as client.dll's chat view picks it (./chat-colors.ts: team is Text_Mission_Team)
  const CH_STYLE = CHAT_CHANNEL_COLORS;
  // [parity] Safe Chat (FilterChat, client.dll 0x6223d000 -> 0x623cdde0): lazy-load resource/misc/filterwords.txt.
  let filterWords: ReadonlySet<string> = new Set();
  let filterWordsRequested = false;
  const loadFilterWords = () => {
    if (filterWordsRequested || !data.store) return;
    filterWordsRequested = true;
    data.store.readPath(CO.FILTER_WORDS_PATH).then((bytes) => {
      filterWords = new Set(CO.parseFilterWords(new TextDecoder().decode(bytes)));
      if (prefs.prefs.chatOptions.safeChat) rebuildChat();
    }).catch(() => {});
  };
  loadFilterWords();
  void data.ready.then(loadFilterWords);
  // [parity] Block unknown Matrix / External IMs (client.dll 0x62253420): drop incoming tells from non-buddies.
  const tellOptionFilter = (l: G.ChatLine) =>
    l.kind === 'player' && l.channel === 'tell'
      ? CO.allowIncomingTell(l.from, state.buddies.keys(), prefs.prefs.chatOptions, l.rawFrom)
      : true;
  state.chatFilters.push(tellOptionFilter);
  cleanups.push(() => { const i = state.chatFilters.indexOf(tellOptionFilter); if (i >= 0) state.chatFilters.splice(i, 1); });
  // [parity] client.dll's line builder (G.chatPrefix): the pane's stream drops its own "[Channel] "
  const chatPanel = (channel: string) => prefs.prefs.chatStreams[chatStream(channel)]?.panel ?? 'system';
  const chatText = (l: G.ChatLine, panel: 'system' | 'text' = chatPanel(l.channel)) => {
    const rawText = l.stringId ? core.clientString(l.stringId, l.text) : l.text;
    const text = l.kind === 'player' && prefs.prefs.chatOptions.safeChat ? CO.filterProfanity(rawText, filterWords) : rawText;
    return G.chatPrefix(l, { panel, str: (id) => data.str(id) }) + text;
  };
  const visibleChat = (channel: string) => {
    const stream = chatStream(channel), tab = activeChatTab(reading.prefs.chat);
    return tab ? tab.streams.includes(stream) : prefs.prefs.chatStreams[stream]?.on !== false;
  };
  let sendChannel = prefs.prefs.chatChannel || 'area';
  /** [parity] #14: a colormap entry as Chat Options' Colors left it (the user's colour, else colormap.xml's). */
  const chatColor = (style: string) => prefs.prefs.chatColors[style] ?? color(style);
  const sysList = chat.content('Chat_SystemList_Anchor', 'uia-chatlines')!;
  const textList = chat.content('Chat_List_Anchor', 'uia-chatlines')!;
  // The lists stop short of their sliders (the layout puts each slider just right of its list).
  chat.bindScroll('Chat_Slider_System', sysList);
  chat.bindScroll('Chat_Slider_Text', textList);
  let shown = 0;
  let seenPopup = 0;
  const tools = chatTools(() => [...sysList.children, ...textList.children]
    .map((row) => Number((row as HTMLElement).dataset.chatIndex)).sort((a, b) => a - b)
    .map((index) => state.chat.at(index)).filter((e): e is NonNullable<typeof e> => !!e)
    .map(({ line, at }) => chatTimestamp(at, reading.prefs.chat.timestamps) + chatText(line)).join('\n'));
  // PARITY-GAPS #19: the chat tools live in the Options window (./corner-buttons.ts), not over the chat's buttons
  const minimize = (v: boolean) => { closeChatMenu(); setVisible('chat', !v); if (chatTb) setVisible('chatToolbar', v); if (!v) chatTb?.node('ChatToolbar_FXChat')?.el.classList.remove('uia-fx-pulse'); };
  chat.onClick('Chat_Button_Minimize', () => minimize(true));
  chatTb?.onClick('ChatTBar_Btn_Chat', () => { minimize(false); input.focus(); });

  // Stock Chat popup menus (PopupMenu.uia 0x020000a1, up to 3 levels for chat_commands.xml hierarchy):
  //  - Chat_Text_Button_Chat (`ChCX`, 0x62070450): Area/Team/Crew/Faction Chat, Options, AFK
  //  - Chat_Text_Button_Community / ChatTBar_Btn_Comm (`ChcX`, 0x620707b0): Buddy List, Crew, Faction
  //  - ChatOptions_SubMenu (`SMCO`, 0x6206a810 -> resource/misc/chat_commands.xml): Emotes & Slash Commands
  //  - Right-click on Chat_SystemList_Anchor / Chat_List_Anchor (0x62069e60 / 0x62069fb0): Filters, Clear, Reply/Add/Ignore
  const chatMenuViews = [0, 1, 2].map((lvl) => {
    const v = L.layouts.optionsMenu ? mountLayout(L.layouts.optionsMenu, ['Popup_Frame'], false, `chatMenu${lvl}`, false) : undefined;
    if (v) {
      frames.delete(`chatMenu${lvl}`);
      v.show('Popup_Icon_More', false);
      v.el.dataset.chatMenu = '1';
      v.el.dataset.chatMenuLevel = String(lvl);
    }
    return v;
  });
  let chatCommandsXml: string | null = null;
  let chatCommandsTree: CM.ChatCommandNode[] = [];
  let chatCommandsRequested = false;
  const parseChatCommands = () => {
    if (chatCommandsXml) chatCommandsTree = CM.parseChatCommandsXml(chatCommandsXml, (id) => data.str(id));
  };
  const loadChatCommands = () => {
    if (chatCommandsRequested || !data.store) return;
    chatCommandsRequested = true;
    data.store.readPath(CM.CHAT_COMMANDS_PATH).then((bytes) => {
      chatCommandsXml = new TextDecoder().decode(bytes);
      parseChatCommands();
    }).catch(() => {});
  };
  loadChatCommands();
  void data.ready.then(() => { loadChatCommands(); parseChatCommands(); });

  let chatMenuOpen: { kind: CM.ChatMenuKind; trigger?: HTMLElement } | null = null;
  function closeChatMenuLevels(fromLevel = 0) {
    for (let i = fromLevel; i < chatMenuViews.length; i++) {
      const id = `chatMenu${i}`;
      if (chatMenuViews[i] && isVisible(id)) setVisible(id, false);
    }
    if (fromLevel === 0) chatMenuOpen = null;
  }
  function closeChatMenu() { closeChatMenuLevels(0); }

  function executeChatMenuEntry(entry: CM.ChatMenuEntry) {
    closeChatMenu();
    switch (entry.action) {
      case 'area':
      case 'team':
      case 'crew':
      case 'faction':
        sendChannel = entry.action;
        prefs.set({ chatChannel: sendChannel });
        minimize(false);
        renderChatTitle();
        input.focus();
        break;
      case 'options':
      case 'filters':
        toggleStreams(true);
        break;
      case 'afk':
        submit('/afk');
        break;
      case 'buddyList':
        toggleBuddy();
        break;
      case 'openCrew':
        if (game.toggleCrew) game.toggleCrew();
        else toggle('team');
        break;
      case 'openFaction':
        game.toggleFaction?.();
        break;
      case 'command': {
        const res = CM.chatCommandInput(entry, (id) => data.str(id));
        if (!res.text) break;
        if (res.autoExecute) {
          submit(res.text.trim());
        } else {
          minimize(false);
          input.value = res.text;
          input.focus();
          input.setSelectionRange(input.value.length, input.value.length);
        }
        break;
      }
      case 'clearSystem':
        sysList.replaceChildren();
        break;
      case 'clearText':
        textList.replaceChildren();
        break;
      case 'reply':
        if (entry.handle) tellTo(entry.handle);
        break;
      case 'addBuddy':
        if (entry.handle) send.addBuddy(entry.handle);
        break;
      case 'ignore':
        if (entry.handle) send.ignore(entry.handle);
        break;
      case 'unignore':
        if (entry.handle) send.unignore(entry.handle);
        break;
    }
  }

  function renderChatMenuLevel(
    level: number,
    items: readonly CM.ChatMenuEntry[],
    placeAt: (popup: { w: number; h: number }, screen: { w: number; h: number }) => { x: number; y: number },
  ) {
    const view = chatMenuViews[level];
    if (!view || !items.length) { closeChatMenuLevels(level); return; }
    closeChatMenuLevels(level + 1);
    const { w: sw, h: sh, s } = scr();
    const wFrame = CM.chatMenuFrameWidth(items);
    const maxH = Math.max(120, Math.floor(sh - 16));
    const hFrame = Math.min(CM.chatMenuFrameHeight(items.length), maxH);
    if (view.box.h !== hFrame || view.box.w !== wFrame) {
      view.resize('Popup_Frame', wFrame, hFrame);
      view.box.w = wFrame; view.box.h = hFrame;
      view.el.style.width = wFrame + 'px'; view.el.style.height = hFrame + 'px';
    }
    const moreArt = view.node('Popup_Icon_More')?.el;
    const list = view.content('Popup_List', 'uia-list uia-optmenu-list uia-chatmenu-list')!;
    list.replaceChildren(...items.map((item) => {
      const isSub = !!(item.children && item.children.length > 0);
      const col = color(item.enabled ? 'Text_Normal' : 'Text_Disabled');
      const r = h('div', {
        class: 'uia-row uia-optmenu-row uia-chatmenu-row' + (item.enabled ? '' : ' uia-optmenu-disabled'),
      }, txt(item.label, col));
      r.dataset.action = item.action;
      r.dataset.fourcc = item.fourcc;
      r.dataset.label = item.label;
      if (item.command) r.dataset.command = item.command;
      if (item.autoExecute !== undefined) r.dataset.autoexec = item.autoExecute ? '1' : '0';
      if (isSub) {
        r.dataset.submenu = '1';
        const arrow = h('span', { class: 'uia-chatmenu-more', 'aria-hidden': 'true' });
        if (moreArt && moreArt.style.backgroundImage) {
          Object.assign(arrow.style, {
            backgroundImage: moreArt.style.backgroundImage,
            backgroundSize: moreArt.style.backgroundSize,
            backgroundPosition: moreArt.style.backgroundPosition,
            backgroundRepeat: 'no-repeat',
          });
        } else {
          arrow.textContent = '▸';
        }
        r.append(arrow);
      }
      if (!item.enabled) {
        r.setAttribute('aria-disabled', 'true');
      } else if (isSub && level + 1 < chatMenuViews.length) {
        const openChild = () => {
          for (const sib of list.children) (sib as HTMLElement).classList.toggle('sel', sib === r);
          const rb = r.getBoundingClientRect();
          const p = placed.get(`chatMenu${level}`);
          const parentRect = { x: p?.at.x ?? 0, y: p?.at.y ?? 0, w: wFrame, h: hFrame };
          renderChatMenuLevel(level + 1, item.children!, (pop, screen) => CM.placeChatSubmenu(parentRect, rb.top / s, pop, screen));
        };
        r.addEventListener('pointerenter', openChild);
        r.addEventListener('click', (e) => { e.stopPropagation(); openChild(); });
      } else {
        r.addEventListener('pointerenter', () => {
          for (const sib of list.children) (sib as HTMLElement).classList.remove('sel');
          closeChatMenuLevels(level + 1);
        });
        r.addEventListener('click', (e) => { e.stopPropagation(); executeChatMenuEntry(item); });
      }
      return r;
    }));
    const id = `chatMenu${level}`;
    setVisible(id, true);
    const p = placed.get(id);
    if (p) {
      const pos = placeAt({ w: wFrame, h: hFrame }, { w: sw, h: sh });
      p.at = pos;
      view.el.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
    }
    if (document.pointerLockElement) document.exitPointerLock();
  }

  function anchorRectOf(el: HTMLElement): { x: number; y: number; w: number; h: number } {
    const s = uiScale();
    const b = el.getBoundingClientRect();
    return { x: b.left / s, y: b.top / s, w: b.width / s, h: b.height / s };
  }

  function openChatButtonMenu(kind: 'chat' | 'community' | 'commands', trigger: HTMLElement | undefined) {
    if (chatMenuOpen && chatMenuOpen.kind === kind && chatMenuOpen.trigger === trigger) {
      closeChatMenu();
      return;
    }
    let items: CM.ChatMenuEntry[];
    if (kind === 'chat') {
      items = CM.chatButtonMenuItems({
        inTeam: !!state.team || !!state.self.teamId,
        inCrew: !!state.self.crewId || !!state.crew?.crewId,
        inFaction: !!state.self.factionId,
      }, (id) => data.str(id));
    } else if (kind === 'community') {
      items = CM.communityButtonMenuItems({
        canCrew: true,
        canFaction: !!game.toggleFaction,
      }, (id) => data.str(id));
    } else {
      loadChatCommands();
      items = CM.chatCommandMenuEntries(chatCommandsTree);
      if (!items.length) { toggleStreams(); return; }
    }
    if (!chatMenuViews[0]) {
      if (kind === 'community') toggleBuddy();
      else toggleStreams();
      return;
    }
    chatMenuOpen = { kind, trigger };
    const anchor = trigger ? anchorRectOf(trigger) : { x: 4, y: scr().h - 40, w: 27, h: 21 };
    renderChatMenuLevel(0, items, (pop, screen) => CM.placeChatMenuAbove(anchor, pop, screen));
  }

  chat.onClick('Chat_Text_Button_Chat', () => openChatButtonMenu('chat', chat.node('Chat_Text_Button_Chat')?.el));
  chat.onClick('Chat_Text_Button_Community', () => openChatButtonMenu('community', chat.node('Chat_Text_Button_Community')?.el));
  chat.onClick('ChatOptions_SubMenu', () => openChatButtonMenu('commands', chat.node('ChatOptions_SubMenu')?.el));
  chatTb?.onClick('ChatTBar_Btn_Comm', () => openChatButtonMenu('community', chatTb.node('ChatTBar_Btn_Comm')?.el));

  // Right-click context menu on Chat_SystemList_Anchor and Chat_List_Anchor (client.dll 0x62069e60 / 0x62069fb0)
  function openChatPaneMenu(e: MouseEvent, pane: 'system' | 'text') {
    e.preventDefault();
    if (!chatMenuViews[0]) return;
    let lineCtx: { sender?: string; ignored?: boolean; isSelf?: boolean } | null = null;
    if (pane === 'text') {
      const rowEl = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-chat-index]');
      const idx = rowEl ? Number(rowEl.dataset.chatIndex) : -1;
      const entry = idx >= 0 ? state.chat.at(idx) : undefined;
      if (entry && entry.line.kind === 'player' && entry.line.from) {
        lineCtx = {
          sender: entry.line.from,
          ignored: state.ignored.has(entry.line.from.toLowerCase()),
          isSelf: !!entry.mine,
        };
      }
    }
    const items = CM.chatPaneMenuItems(pane, lineCtx, (id) => data.str(id));
    chatMenuOpen = { kind: 'pane' };
    const s = uiScale();
    const pt = { x: e.clientX / s, y: e.clientY / s };
    renderChatMenuLevel(0, items, (pop, screen) => CM.placeChatMenuAt(pt, pop, screen));
  }
  sysList.addEventListener('contextmenu', (e) => openChatPaneMenu(e, 'system'));
  textList.addEventListener('contextmenu', (e) => openChatPaneMenu(e, 'text'));

  const onChatMenuEsc = (e: KeyboardEvent) => { if (e.key === 'Escape' && chatMenuOpen) closeChatMenu(); };
  const onChatMenuOutside = (e: PointerEvent) => {
    if (!chatMenuOpen) return;
    const t = e.target as Node | null;
    if (t && (chatMenuViews.some((v) => v && v.el.contains(t)) || chatMenuOpen.trigger?.contains(t))) return;
    closeChatMenu();
  };
  addEventListener('keydown', onChatMenuEsc, true);
  addEventListener('pointerdown', onChatMenuOutside, true);
  addEventListener('resize', closeChatMenu);
  cleanups.push(() => {
    removeEventListener('keydown', onChatMenuEsc, true);
    removeEventListener('pointerdown', onChatMenuOutside, true);
    removeEventListener('resize', closeChatMenu);
  });

  const inputNode = chat.node('Chat_Text_Input')!;
  const input = inputNode.input!;
  const prompt = h('span', { class: 'uia-prompt' });
  inputNode.el.prepend(prompt);
  input.title = 'Enter: chat · ?command · /t Name text · /team, /crew, /faction, /area: switch channel';
  // [parity] PARITY-GAPS #22 (../parity/chat-input.ts): this line's channel and a tell's handle, as client.dll's chat
  // view keeps them beside the active channel (view +0xf0 / +0xf4).
  let live: CI.LiveState = { channel: null, tellTo: null };
  const usableChannel = (c: CI.LiveChannel) => c === 'team' ? !!(state.team || state.self.teamId)
    : c === 'crew' ? !!(state.crew || state.self.crewId) : c === 'faction' ? !!state.self.factionId : true;
  /** client.dll 0x62069840 on every change to the input. */
  function applyLive() {
    const r = CI.liveChatInput(input.value, sendChannel, usableChannel, (id) => data.str(id));
    if (r.kind === 'none') return;
    input.value = r.text;
    input.setSelectionRange(input.value.length, input.value.length);
    if (r.kind === 'refused') { state.sys(r.refusal); state.changed(); }
    else live = r.state;
    renderChatTitle();
  }
  /** client.dll 0x62069380: back to the active channel and its prompt. */
  function resetLive() {
    if (!live.channel && !live.tellTo) return;
    live = { channel: null, tellTo: null };
    renderChatTitle();
  }
  input.addEventListener('input', applyLive);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const v = input.value;
      input.value = '';
      submit(v);
      // [parity] Modal Chat Mode (ChatModal, client.dll 0x6216df42): keep focus in chat when enabled; Escape leaves.
      if (!prefs.prefs.chatOptions.modal) input.blur();
    } else if (e.key === 'Escape') {
      resetLive();
      input.blur();
    }
  });
  function submit(v: string) {
    // [parity] #22 client.dll 0x62069600: a tell goes out as "/t %s %s"; an empty line only drops the prompt
    if (live.tellTo) {
      const line = CI.tellLine(live.tellTo, v, (id) => data.str(id));
      live = { channel: null, tellTo: null };
      if (line) core.submitChat(line, sendChannel);
      renderChatTitle();
      return;
    }
    const lineChannel = live.channel ?? sendChannel;
    live = { channel: null, tellTo: null };
    const ch = /^\/(team|crew|faction|say|area)\s*$/i.exec(v.trim());
    if (ch) { sendChannel = ch[1].toLowerCase() === 'say' ? 'area' : ch[1].toLowerCase(); renderChatTitle(); return; }
    core.submitChat(v, lineChannel);
    // [parity] Classic Chat Mode (ChatClassicMode, client.dll 0x62069726): when off, channel-prefixed sends switch active
    // channel, and so does a line sent on a channel its word picked while typing (#22).
    let next = CO.stickyChannelAfterSend(v, sendChannel, prefs.prefs.chatOptions.classic);
    if (!prefs.prefs.chatOptions.classic && v.trim() && lineChannel !== sendChannel) next = lineChannel;
    if (next !== sendChannel) sendChannel = next;
    renderChatTitle();
  }
  let promptText = '';
  function renderChatTitle() {
    const name = sendChannel[0].toUpperCase() + sendChannel.slice(1);
    const g = chatColor(CH_STYLE[sendChannel] ?? 'Text_Chat_Area');
    const hex = hex6(g);
    const inv = state.stockInviteBoxes ? undefined : state.invites[0];
    chat.text('Chat_Text_Title', inv ? `${inv.inviter} invites you to ${inv.team || 'a team'}` : `System / {c:${hex}}${name}{/c}`);
    // [parity] #22 the prompt shows this line's channel ("Tell %s>" for a tell), in its colour
    const lineCh = live.tellTo ? 'tell' : live.channel ?? sendChannel;
    const lineName = lineCh[0].toUpperCase() + lineCh.slice(1);
    const pText = CI.chatPrompt(lineName, live.tellTo, (id) => data.str(id));
    const pColor = chatColor(CH_STYLE[lineCh] ?? 'Text_Chat_Area');
    if (promptText !== pText + pColor) {
      promptText = pText + pColor;
      prompt.replaceChildren(txt(pText, pColor));
      prompt.dataset.prompt = pText; // ?e2e=chatinput
      requestAnimationFrame(() => { input.style.paddingLeft = (prompt.offsetWidth + 4) + 'px'; });
    }
  }
  /** Team invites and broadcasts use the window's popup (Chat_Popup_BG). */
  let popupUntil = 0;
  const popupText = chat.node('Chat_Popup_Text');
  const popupBtns = h('div', { class: 'uia-popup-btns' });
  chat.node('Chat_Popup_BG')?.el.append(popupBtns);
  function renderPopup() {
    // [parity] with the social layer team invitations are asked in the stock MessageBox instead
    const inv = state.stockInviteBoxes ? undefined : state.invites[0];
    const now = performance.now();
    if (inv) {
      chat.show('Chat_Popup_BG', true);
      chat.text('Chat_Popup_Text', `${inv.inviter} invites you to join ${inv.team || 'a team'}.`);
      if (popupBtns.dataset.for !== inv.inviter) {
        popupBtns.dataset.for = inv.inviter;
        popupBtns.replaceChildren(artButton('Accept', () => send.answerInvite(inv.inviter, true), 60, 20), artButton('Decline', () => send.answerInvite(inv.inviter, false), 60, 20));
      }
    } else {
      if (popupBtns.dataset.for) { popupBtns.dataset.for = ''; popupBtns.replaceChildren(); }
      chat.show('Chat_Popup_BG', now < popupUntil);
    }
    void popupText;
  }
  function renderChat() {
    renderChatTitle();
    // no new lines: nothing to append, and no scroll positions to read (each read lays the page out)
    if (inputs.enabled && shown >= state.chat.length) { renderPopup(); return; }
    const streams = prefs.prefs.chatStreams;
    const p = reading.prefs, chatSize = p.chat.size * p.textScale;
    const stickS = sysList.scrollTop + sysList.clientHeight >= sysList.scrollHeight - 4;
    const stickT = textList.scrollTop + textList.clientHeight >= textList.scrollHeight - 4;
    let fresh = 0;
    // lines let go from the model (./chat-cap.ts) are not drawn
    if (shown < state.chat.first) shown = state.chat.first;
    for (; shown < state.chat.length; shown++) {
      const { line: l, at } = state.chat.at(shown)!;
      const st = streams[chatStream(l.channel)] ?? { on: true, panel: 'system' as const };
      if (shown >= seenPopup && (l.channel === 'broadcast' || l.channel === 'modal')) {
        chat.text('Chat_Popup_Text', l.stringId ? core.clientString(l.stringId, l.text) : l.text);
        popupUntil = performance.now() + 6000;
      }
      if (!visibleChat(l.channel)) continue;
      const time = chatTimestamp(at, p.chat.timestamps);
      const text = chatText(l, st.panel);
      const c = chatColor(CH_STYLE[l.channel] ?? 'Text_Chat_System');
      const list = st.panel === 'system' ? sysList : textList;
      const dis = hex6(color('Text_Disabled', '#888'));
      // [parity] #14: the chat font from Chat Options (its bitmap font, or its size without the bitmap fonts)
      const font = prefs.prefs.chatFont;
      const row = chatSize === 11 && p.textScale === 1
        ? line((time ? `{c:${dis}}${time}{/c}` : '') + text, '', fonts ? { color: c } : { color: c, fontSize: chatFontSize(font).px + 'px' }, font)
        : h('div', { class: 'uia-line', style: { color: c, fontSize: chatSize + 'px' } }, ...richText(time + text));
      row.dataset.chatIndex = String(shown);
      row.dataset.text = text; // the line as drawn (bitmap-font rows draw their glyphs), for ?e2e=chatlines
      row.dataset.color = c; // the line's colour (bitmap-font lines draw it into their glyphs, not the row's CSS colour)
      list.append(row);
      fresh++;
    }
    // each pane keeps client.dll's ChatScrollBackLines (0x62068a84), the reader's place kept when scrolled up
    if (fresh) { trimChatList(sysList); trimChatList(textList); }
    seenPopup = shown;
    if (stickS) sysList.scrollTop = sysList.scrollHeight;
    if (stickT) textList.scrollTop = textList.scrollHeight;
    // The minimised chat's FX widget pulses while lines arrive unseen.
    if (fresh && !isVisible('chat')) chatTb?.node('ChatToolbar_FXChat')?.el.classList.add('uia-fx-pulse');
    renderPopup();
  }
  const rebuildChat = () => { sysList.innerHTML = ''; textList.innerHTML = ''; shown = 0; renderChat(); };
  let chatKey = '';
  const refreshReadingChat = () => {
    const p = reading.prefs, key = JSON.stringify([p.chat, p.textScale]);
    if (key === chatKey) return;
    chatKey = key; tools.render(); rebuildChat();
  };
  cleanups.push(reading.subscribe(refreshReadingChat));
  let safeChatLast = prefs.prefs.chatOptions.safeChat;
  cleanups.push(prefs.subscribe((p) => {
    if (p.chatOptions.safeChat !== safeChatLast) { safeChatLast = p.chatOptions.safeChat; rebuildChat(); }
  }));
  refreshReadingChat();

  // Resizing (Chat_Window_Main is "Resz"; CUIButton-0 is its RzBR grip): children follow their SnapTo corners.
  function sizeChat(w: number, hh: number, save: boolean) {
    const p = placed.get('chat')!;
    resizePlaced(p, w, hh);
    if (save) prefs.set({ chatSize: { w: p.view.box.w, h: p.view.box.h } });
  }
  const chatFrame = placed.get('chat')!;
  chatFrame.sizeRoot = 'Chat_Window_Main';
  registerFrame(chatFrame);
  const grip = chat.node('CUIButton-0');
  if (grip) grip.el.addEventListener('pointerdown', (e) => {
    e.preventDefault(); e.stopPropagation();
    const s = uiScale() * scaleOf(chatFrame);
    const n = chat.node('Chat_Window_Main')!;
    const w0 = n.cur.w, h0 = n.cur.h, m0 = { x: e.clientX, y: e.clientY };
    const move = (m: PointerEvent) => sizeChat(w0 + (m.clientX - m0.x) / s, h0 - (m.clientY - m0.y) / s, false);
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); const c = chat.node('Chat_Window_Main')!.cur; prefs.set({ chatSize: { w: c.w, h: c.h } }); };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  });
  if (prefs.prefs.chatSize) sizeChat(prefs.prefs.chatSize.w, prefs.prefs.chatSize.h, false);

  // Draggable horizontal splitters: Chat_MessageDivider (0x62063190) and Chat_TextDivider (0x62063370).
  const msgDiv = chat.node('Chat_MessageDivider');
  const txtDiv = chat.node('Chat_TextDivider');
  if (msgDiv) {
    msgDiv.el.classList.add('uia-chat-divider');
    msgDiv.el.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      const sysN = chat.node('Chat_SystemList_Anchor'), textN = chat.node('Chat_List_Anchor'), tdN = chat.node('Chat_TextDivider');
      if (!sysN || !textN || !tdN) return;
      const s = uiScale() * scaleOf(chatFrame);
      const y0 = e.clientY;
      const start = { sys: { ...sysN.cur }, msgDiv: { ...msgDiv.cur }, text: { ...textN.cur }, textDiv: { ...tdN.cur } };
      const move = (m: PointerEvent) => {
        const next = CM.computeMessageDividerLayout(start, start.msgDiv.y + (m.clientY - y0) / s);
        chat.setRect('Chat_SystemList_Anchor', next.sys);
        chat.setRect('Chat_MessageDivider', next.msgDiv);
        chat.setRect('Chat_List_Anchor', next.text);
      };
      const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
      addEventListener('pointermove', move); addEventListener('pointerup', up);
    });
  }
  if (txtDiv) {
    txtDiv.el.classList.add('uia-chat-divider');
    txtDiv.el.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      const mainN = chat.node('Chat_Window_Main'), textN = chat.node('Chat_List_Anchor'), inN = chat.node('Chat_Text_Input');
      if (!mainN || !textN || !inN) return;
      const s = uiScale() * scaleOf(chatFrame);
      const y0 = e.clientY;
      const start = { main: { ...mainN.cur }, text: { ...textN.cur }, textDiv: { ...txtDiv.cur }, input: { ...inN.cur } };
      const move = (m: PointerEvent) => {
        const next = CM.computeTextDividerLayout(start, start.textDiv.y + (m.clientY - y0) / s);
        chat.setRect('Chat_List_Anchor', next.text);
        chat.setRect('Chat_TextDivider', next.textDiv);
        chat.setRect('Chat_Text_Input', next.input);
      };
      const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
      addEventListener('pointermove', move); addEventListener('pointerup', up);
    });
  }

  // ---------------------------------------------------------------- buddy list (Chat_BuddyList.uia; 80 d6 / 80 da, 80 d7 / de / df / db)
  // [parity] The tree and its right-click menu as client.dll builds them (../parity/buddy-list.ts): Online, Offline and
  // Ignore groups, a handle under one of them; PopupMenu.uia with Tell / Ignore / Un-Ignore / Remove. Adding is /friend.
  await yieldNow();
  const buddy = mount('buddy', ['Chat_Window_BuddyList'], false);
  if (buddy) buddy.onClick('Chat_Button_BuddyListMinimize', () => toggleBuddy(false));
  function toggleBuddy(open?: boolean) { if (!buddy) return; setVisible('buddy', open ?? !isVisible('buddy')); if (!isVisible('buddy')) closeBuddyMenu(); renderBuddy(); }
  let buddyKey = '';
  const bStr = (id: number) => BL.buddyText(id, (i) => data.str(i));
  // [parity] #22 Tell puts "/t <handle> " in the input and runs client.dll 0x62069840 on it: the "Tell %s>" prompt
  const tellTo = (handle: string) => { minimize(false); input.value = BL.tellPrefill(handle); applyLive(); input.focus(); };
  function renderBuddy() {
    if (!buddy || !isVisible('buddy')) return;
    const list = buddy.content('Chat_Tree_BuddyList', 'uia-list')!;
    if (!list.classList.contains('uia-noscrollbar')) buddy.bindScroll('Chat_Slider_BuddyList', list);
    let rows = list.querySelector(':scope > .uia-rows') as HTMLElement | null;
    if (!rows) { rows = h('div', { class: 'uia-rows' }); list.append(rows); }
    const key = [...state.buddies].map(([k, v]) => k + v.online).join('|') + '#' + [...state.ignored.values()].join('|');
    if (key === buddyKey && rows.childElementCount) return;
    buddyKey = key;
    // Each group in Text_List_Header (0x629e2300); each name in its stock colour (./list-colors.ts: client.dll
    // 0x6205f970); data-color says which, for ?e2e=listcolors and ?e2e=buddylist.
    const out: HTMLElement[] = [];
    for (const g of BL.buddyTree(state.buddies, state.ignored, (i) => data.str(i))) {
      const head = h('div', { class: 'uia-row uia-buddy-group', 'data-group': g.name, 'data-group-type': String(g.type) }, txt(g.name, color('Text_List_Header', '#9cf')));
      head.addEventListener('contextmenu', (e) => { e.preventDefault(); openBuddyMenu(e, g.type, null, g.name); });
      out.push(head);
      for (const r of g.rows) {
        const col = stockColor(buddyColor(r.online, r.ignored));
        const attrs: Record<string, string> = { class: 'uia-row uia-buddy-row' + (r.ignored ? ' uia-ignored' : ''), 'data-color': col };
        attrs[g.type === 2 ? 'data-ignored' : 'data-buddy'] = r.handle;
        const el = h('div', attrs, txt(r.handle, col));
        el.style.paddingLeft = '10px';
        el.addEventListener('dblclick', () => tellTo(r.handle));
        el.addEventListener('contextmenu', (e) => { e.preventDefault(); openBuddyMenu(e, g.type, r.handle, g.name); });
        out.push(el);
      }
    }
    rows.replaceChildren(...out);
  }
  // PopupMenu.uia for the tree (0x62061310), at the pointer; the same layout as the Options tab's menu
  const buddyMenuView = L.layouts.optionsMenu ? mountLayout(L.layouts.optionsMenu, ['Popup_Frame'], false, 'buddyMenu', false) : undefined;
  if (buddyMenuView) { frames.delete('buddyMenu'); buddyMenuView.show('Popup_Icon_More', false); }
  let buddyMenuFor: { handle: string | null; group: string } | null = null;
  function closeBuddyMenu() { buddyMenuFor = null; if (buddyMenuView && isVisible('buddyMenu')) setVisible('buddyMenu', false); }
  function buddyAct(a: BL.BuddyAction, handle: string | null, group: string) {
    if (a === 'tell' && handle) tellTo(handle);
    else if (a === 'ignore' && handle) send.ignore(handle);
    else if (a === 'unignore' && handle) send.unignore(handle);
    else if (a === 'remove' && handle) send.removeBuddy(handle);
    // ChRG -> 0x62251770: there is no chat service to remove a group from
    else if (a === 'removeGroup') { state.sys(BL.buddyText(BL.BUDDY_STR.groupRemoveFailed, (i) => data.str(i), group)); state.changed(); }
  }
  function openBuddyMenu(e: MouseEvent, type: BL.GroupType, handle: string | null, group: string) {
    const items = BL.buddyMenu(type, handle, handle !== null && state.ignored.has(handle.toLowerCase()));
    if (!items.length || !buddyMenuView) { closeBuddyMenu(); return; }
    const hFrame = OM.optionsMenuFrameHeight(items.length), wFrame = OM.OPTIONS_MENU_FRAME_WIDTH;
    if (buddyMenuView.box.h !== hFrame || buddyMenuView.box.w !== wFrame) {
      buddyMenuView.resize('Popup_Frame', wFrame, hFrame);
      buddyMenuView.box.w = wFrame; buddyMenuView.box.h = hFrame;
      buddyMenuView.el.style.width = wFrame + 'px'; buddyMenuView.el.style.height = hFrame + 'px';
    }
    const list = buddyMenuView.content('Popup_List', 'uia-list uia-optmenu-list')!;
    list.replaceChildren(...items.map((item) => {
      const label = bStr(item.str);
      const r = h('div', { class: 'uia-row uia-optmenu-row' }, txt(label, color('Text_Normal')));
      r.dataset.action = item.action; r.dataset.fourcc = item.fourcc; r.dataset.label = label;
      r.addEventListener('click', () => { closeBuddyMenu(); buddyAct(item.action, handle, group); });
      return r;
    }));
    buddyMenuFor = { handle, group };
    setVisible('buddyMenu', true);
    const p = placed.get('buddyMenu');
    if (p) {
      const { w: sw, h: sh, s } = scr();
      p.at = { x: Math.max(0, Math.min(sw - wFrame, e.clientX / s)), y: Math.max(0, Math.min(sh - hFrame, e.clientY / s)) };
      buddyMenuView.el.style.transform = `translate(${p.at.x}px, ${p.at.y}px)`;
    }
  }
  const onBuddyMenuOutside = (e: PointerEvent) => {
    if (!buddyMenuFor || !buddyMenuView) return;
    const t = e.target as Node | null;
    if (t && buddyMenuView.el.contains(t)) return;
    closeBuddyMenu();
  };
  const onBuddyMenuEsc = (e: KeyboardEvent) => { if (e.key === 'Escape' && buddyMenuFor) closeBuddyMenu(); };
  addEventListener('pointerdown', onBuddyMenuOutside, true);
  addEventListener('keydown', onBuddyMenuEsc, true);
  addEventListener('resize', closeBuddyMenu);
  cleanups.push(() => { removeEventListener('pointerdown', onBuddyMenuOutside, true); removeEventListener('keydown', onBuddyMenuEsc, true); removeEventListener('resize', closeBuddyMenu); });

  // ---------------------------------------------------------------- [parity] PARITY-GAPS #14: Chat Options (Chat_Options.uia)
  // Colors / Streams / Options tabs, ColorPick.uia for a colour, as client.dll's viewchatoptions.cpp (../parity/chat-options.ts)
  const streams = mount('streams', ['Chat_Base'], false);
  const pick = mount('colorPick', ['Color_BG'], false);
  let draft = { ...prefs.prefs.chatStreams };
  let colorDraft: Record<string, string> = { ...prefs.prefs.chatColors };
  let optDraft: CO.ChatOptions = { ...prefs.prefs.chatOptions };
  let fontDraft = prefs.prefs.chatFont, channelDraft = prefs.prefs.chatChannel;
  let optTab: CO.ChatOptionsTab = 'streams';
  const draftColor = (style: string) => colorDraft[style] ?? color(style);
  function toggleStreams(open?: boolean) {
    if (!streams) return;
    const v = open ?? !isVisible('streams');
    draft = { ...prefs.prefs.chatStreams }; colorDraft = { ...prefs.prefs.chatColors }; optDraft = { ...prefs.prefs.chatOptions }; fontDraft = prefs.prefs.chatFont; channelDraft = prefs.prefs.chatChannel;
    setVisible('streams', v);
    if (!v) closePick();
    if (v) showOptTab(optTab);
  }
  let channelSelect: HTMLSelectElement | null = null;
  if (streams) {
    streams.onClick('Chat_Button_Close', () => toggleStreams(false));
    streams.onClick('Chat_Button_Accept', () => {
      const safeChanged = optDraft.safeChat !== prefs.prefs.chatOptions.safeChat;
      prefs.set({ chatStreams: draft, chatColors: colorDraft, chatFont: fontDraft, chatChannel: channelDraft, chatOptions: optDraft });
      sendChannel = channelDraft;
      if (safeChanged) {
        const on = optDraft.safeChat;
        state.sys(data.str(on ? CO.SAFE_CHAT_STR.enabled : CO.SAFE_CHAT_STR.disabled) ?? (on ? 'The chat profanity filter is now enabled.' : 'The chat profanity filter is now disabled.'));
        state.changed();
      }
      toggleStreams(false); rebuildChat(); renderChatTitle();
    });
    // Default (COSD, client.dll 0x6206c150): the tab you are on goes back to the client's own settings.
    streams.onClick('Chat_Button_Default', () => {
      if (optTab === 'streams') { draft = Object.fromEntries(CHAT_STREAMS.map((s) => [s.id, { on: true, panel: s.panel }])); channelDraft = 'area'; }
      else if (optTab === 'colors') colorDraft = {};
      else { optDraft = { ...CO.DEFAULT_CHAT_OPTIONS }; fontDraft = CO.DEFAULT_CHAT_FONT; }
      showOptTab(optTab);
    });
    for (const [t, d] of Object.entries(CO.TABS) as [CO.ChatOptionsTab, typeof CO.TABS.colors][]) {
      streams.onClick(d.option, () => showOptTab(t));
      // The colour and option lists sit off to the right in the layout: a tab shows its list at the streams list's place.
      const r = CO.LIST_RECT[d.list];
      if (r && (d.dx || d.dy)) streams.rect(d.list, { x: r.x + d.dx, y: r.y + d.dy });
    }
    for (const f of CO.FONT_SIZES) streams.onClick(f.option, () => { fontDraft = f.font; showOptTab('options'); });
    // The size labels start under their option boxes (both at x 440-442, left-aligned): ours puts them right of the box.
    for (const el of streams.node('FontOptionFrame')?.el.querySelectorAll<HTMLElement>(':scope > .uia-StaticText') ?? []) {
      if (/^(Tiny|Small|Medium|Large)$/.test(el.textContent?.trim() ?? '')) el.style.left = parseFloat(el.style.left) + 24 + 'px';
    }
    // The active channel (ChatOption_DropDown_ActiveChatTab) as a <select> over the dropdown's art.
    const dd = streams.node('ChatOption_DropDown_ActiveChatTab');
    if (dd) {
      channelSelect = h('select', { class: 'uia-co-select', onchange: () => { channelDraft = channelSelect!.value; } }) as HTMLSelectElement;
      for (const c of CO.ACTIVE_CHANNELS) channelSelect.append(h('option', { value: c.channel }, data.str(c.str) ?? c.name));
      dd.el.append(channelSelect);
    }
  }
  function showOptTab(t: CO.ChatOptionsTab) {
    optTab = t;
    if (!streams) return;
    for (const [k, d] of Object.entries(CO.TABS)) { streams.checked(d.option, k === t); streams.show(d.list, k === t); }
    if (t === 'streams') renderStreams(); else if (t === 'colors') renderColors(); else renderOptions();
  }
  function renderStreams() {
    if (!streams || !isVisible('streams') || !L.layouts.streamItem) return;
    const list = streams.content('Chat_List_Streams', 'uia-list')!;
    if (!list.classList.contains('uia-noscrollbar')) streams.bindScroll('CUISlider-9', list);
    list.innerHTML = '';
    const member: Record<string, boolean> = { team: !!state.team || !!state.self.teamId, crew: !!state.self.crewId || !!state.crew?.crewId, faction: !!state.self.factionId };
    for (const s of CHAT_STREAMS) {
      const row = renderUia(L.layouts.streamItem, ctx, 'stream-' + s.id);
      row.el.classList.add('uia-listitem');
      row.el.dataset.stream = s.id;
      const d = draft[s.id];
      row.checked('Check_Subscribe', d.on);
      row.text('Label_Stream', s.name + (s.id in member && !member[s.id] ? ' (none)' : ''), color(s.id in member && !member[s.id] ? 'Text_Disabled' : CH_STYLE[s.id] ?? 'Text_Normal'));
      row.text('Label_Panel', d.panel === 'system' ? 'System' : 'Text');
      row.onClick('Check_Subscribe', () => { draft = { ...draft, [s.id]: { ...d, on: !d.on } }; renderStreams(); });
      row.onClick('Label_Panel', () => { draft = { ...draft, [s.id]: { ...d, panel: d.panel === 'system' ? 'text' : 'system' } }; renderStreams(); });
      list.append(row.el);
    }
    if (channelSelect) channelSelect.value = channelDraft;
  }
  function renderColors() {
    if (!streams || !isVisible('streams') || !L.layouts.colorItem) return;
    const list = streams.content('ChatOption_ColorList', 'uia-list')!;
    if (!list.classList.contains('uia-noscrollbar')) streams.bindScroll('CUISlider-8', list);
    list.innerHTML = '';
    for (const c of CO.COLOR_ROWS) {
      const row = renderUia(L.layouts.colorItem, ctx, 'color-' + c.index);
      row.el.classList.add('uia-listitem');
      row.el.dataset.style = c.style;
      const col = draftColor(c.style);
      row.text('Label_Stream', data.str(c.str) ?? c.name, col);
      const sw = row.node('Button_Color');
      if (sw) {
        sw.el.querySelector(':scope > .uia-co-swatch')?.remove();
        sw.el.append(h('i', { class: 'uia-co-swatch', style: { background: col } }));
        sw.el.title = col;
      }
      row.onClick('Button_Color', () => openPick(c.style, data.str(c.str) ?? c.name));
      list.append(row.el);
    }
  }
  function renderOptions() {
    if (!streams || !isVisible('streams') || !L.layouts.optionItem) return;
    const list = streams.content('ChatOption_OptionList', 'uia-list')!;
    if (!list.classList.contains('uia-noscrollbar')) streams.bindScroll('CUISlider-7', list);
    list.innerHTML = '';
    for (const o of CO.OPTION_ROWS) {
      const row = renderUia(L.layouts.optionItem, ctx, 'chatopt-' + o.id);
      row.el.classList.add('uia-listitem');
      row.el.dataset.option = o.id;
      row.disabled('Check_Option', false);
      row.checked('Check_Option', optDraft[o.id]);
      row.text('Label_Option', data.str(o.str) ?? o.name, color('Text_Normal'));
      row.onClick('Check_Option', () => { optDraft = { ...optDraft, [o.id]: !optDraft[o.id] }; renderOptions(); });
      list.append(row.el);
    }
    for (const f of CO.FONT_SIZES) streams.checked(f.option, fontDraft === f.font);
  }
  // ColorPick.uia: Red / Green / Blue sliders (0–255), the new colour over the current one, Accept.
  let pickFor: { style: string; rgb: [number, number, number]; cur: [number, number, number] } | null = null;
  const PICK_SLIDERS = [['Color_Slider_Red', 'Color_Label_RVal'], ['Color_Slider_Green', 'Color_Label_GVal'], ['Color_Slider_Blue', 'Color_Label_BVal']] as const;
  function openPick(style: string, label: string) {
    if (!pick) return;
    const cur = CO.parseColor(draftColor(style)) ?? [255, 255, 255];
    pickFor = { style, rgb: [...cur] as [number, number, number], cur };
    pick.text('Color_Title', label);
    setVisible('colorPick', true);
    renderPick();
  }
  function closePick() { pickFor = null; if (pick) setVisible('colorPick', false); }
  function renderPick() {
    if (!pick || !pickFor) return;
    const p = pickFor;
    PICK_SLIDERS.forEach(([s, lab], i) => {
      pick.text(lab, String(p.rgb[i]));
      const n = pick.node(s);
      if (!n) return;
      let mark = n.el.querySelector<HTMLElement>(':scope > .uia-co-mark');
      if (!mark) { n.el.querySelector<HTMLElement>(':scope > .uia-thumb')?.classList.add('uia-hidden'); mark = h('i', { class: 'uia-co-mark' }); n.el.append(mark); }
      mark.style.left = `calc(${(p.rgb[i] / 255) * 100}% - 3px)`;
    });
    const sw = (name: string, c: string) => { const n = pick.node(name); if (n) n.el.style.background = c; };
    sw('Color_Image_New', CO.hexColor(p.rgb));
    sw('Color_Image_Old', CO.hexColor(p.cur));
  }
  if (pick) {
    PICK_SLIDERS.forEach(([s], i) => {
      const n = pick.node(s);
      if (!n) return;
      n.el.classList.add('uia-hit');
      const setFrom = (e: PointerEvent) => {
        if (!pickFor) return;
        const r = n.el.getBoundingClientRect();
        pickFor.rgb[i] = Math.round(Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width))) * 255);
        renderPick();
      };
      n.el.addEventListener('pointerdown', (e) => {
        e.preventDefault(); e.stopPropagation(); setFrom(e);
        const move = (m: PointerEvent) => setFrom(m);
        const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
        addEventListener('pointermove', move); addEventListener('pointerup', up);
      });
    });
    // Current (CPCv): back to the colour the row had.
    pick.onClick('Color_Image_Old', () => { if (pickFor) { pickFor.rgb = [...pickFor.cur] as [number, number, number]; renderPick(); } });
    pick.onClick('Color_Button_OK', () => { if (pickFor) colorDraft = { ...colorDraft, [pickFor.style]: CO.hexColor(pickFor.rgb) }; closePick(); renderColors(); });
    pick.onClick('Color_Button_Cancel', () => closePick());
  }
  /** Chat Options for checks (?e2e=parity&steps=chatoptions, ?e2e=chatoptchecks). */
  const chatOptions = {
    get open() { return isVisible('streams'); }, get tab() { return optTab; }, get picking() { return pickFor ? { ...pickFor } : null; },
    get options() { return { ...prefs.prefs.chatOptions }; },
    get channel() { return sendChannel; },
    get inputFocused() { return document.activeElement === input; },
    get filterWordsLoaded() { return filterWords.size; },
    input,
    view: streams, pick, toggle: toggleStreams, tab_: showOptTab,
    /** Sets the colour picker's channels (what dragging the three sliders does). */
    setPick(rgb: [number, number, number]) { if (pickFor) { pickFor.rgb = [...rgb] as [number, number, number]; renderPick(); } },
    /** The colour a channel's chat lines are drawn in now. */
    colorOf: (style: string) => chatColor(style),
  };
  chatOptionsNow = chatOptions;
  cleanups.push(() => { if (chatOptionsNow === chatOptions) chatOptionsNow = undefined; });

  await yieldNow();
  // ================================================================ decorative HUD with buttons: compass, tabs, lag meter
  // Stock Compass.uia (0x02000071): Compass_ButtonHide (`CmpH` 0x6207f162) & Compass_ButtonShow (`CmpS` 0x6207f1ea),
  // plus Character (`CmpC` 0x6207ed00) and Operations (`CmpM` 0x6207eae0) PopupMenu.uia menus.
  const compass = mount('compass', ['Compass_ButtonHide'], !prefs.prefs.compassMinimized, 'compass', false);
  const compassMin = L.layouts.compass?.roots.some((r) => r.name === 'Compass_ButtonShow')
    ? mountLayout(L.layouts.compass, ['Compass_ButtonShow'], prefs.prefs.compassMinimized, 'compassMin', false)
    : undefined;
  if (compassMin) frames.delete('compassMin'); // shares the compass's visibility toggle, not a separate layout frame

  const compassMenuView = L.layouts.optionsMenu ? mountLayout(L.layouts.optionsMenu, ['Popup_Frame'], false, 'compassMenu', false) : undefined;
  if (compassMenuView) {
    frames.delete('compassMenu');
    compassMenuView.show('Popup_Icon_More', false);
    compassMenuView.el.dataset.compassMenu = '1';
  }
  let compassMenuOpen: { kind: CMP.CompassMenuKind; trigger: HTMLElement } | null = null;
  function closeCompassMenu() {
    compassMenuOpen = null;
    if (compassMenuView && isVisible('compassMenu')) setVisible('compassMenu', false);
  }
  function setCompassMinimized(min: boolean) {
    closeCompassMenu();
    const want = !!compassMin && min;
    if (prefs.prefs.compassMinimized !== want) prefs.set({ compassMinimized: want });
    if (compass) setVisible('compass', !want);
    if (compassMin) setVisible('compassMin', want);
  }
  function executeCompassMenuAction(action: CMP.CompassMenuAction) {
    closeCompassMenu();
    switch (action) {
      case 'inventory': toggle('inventory'); break;
      case 'upgrade': toggle('upgrade'); break;
      case 'abilities': toggle('abilities'); break;
      case 'character': toggle('character'); break;
      case 'background': game.openBackground?.(); break;
      case 'simulacra': game.toggleSimulacra?.(); break;
      case 'missions': toggle('missions'); break;
      case 'map': toggle('map'); break;
      case 'mail': game.openMail?.(); break;
      case 'team':
        if (game.toggleTeam) game.toggleTeam();
        else toggle('team');
        break;
    }
  }
  function openCompassMenu(kind: CMP.CompassMenuKind, trigger: HTMLElement | undefined, frameEl: HTMLElement | undefined) {
    if (!trigger) return;
    if (compassMenuOpen && compassMenuOpen.kind === kind && compassMenuOpen.trigger === trigger) {
      closeCompassMenu();
      return;
    }
    if (!compassMenuView) {
      toggle(kind === 'character' ? 'character' : 'missions');
      return;
    }
    const items = kind === 'character'
      ? CMP.characterMenuItems({
          hasSimulacra: !!game.hasSimulacra?.(),
          canBackground: !!game.openBackground,
          canSimulacra: !!game.toggleSimulacra,
        }, (id) => data.str(id))
      : CMP.operationsMenuItems({
          canMail: !!game.openMail,
          canAtlas: false,
        }, (id) => data.str(id));
    const wFrame = CMP.compassMenuFrameWidth(items);
    const hFrame = CMP.compassMenuFrameHeight(items.length);
    if (compassMenuView.box.h !== hFrame || compassMenuView.box.w !== wFrame) {
      compassMenuView.resize('Popup_Frame', wFrame, hFrame);
      compassMenuView.box.w = wFrame; compassMenuView.box.h = hFrame;
      compassMenuView.el.style.width = wFrame + 'px'; compassMenuView.el.style.height = hFrame + 'px';
    }
    const list = compassMenuView.content('Popup_List', 'uia-list uia-optmenu-list')!;
    list.replaceChildren(...items.map((item) => {
      const col = color(item.enabled ? 'Text_Normal' : 'Text_Disabled');
      const r = h('div', {
        class: 'uia-row uia-optmenu-row uia-compassmenu-row' + (item.enabled ? '' : ' uia-optmenu-disabled'),
      }, txt(item.label, col));
      r.dataset.action = item.action;
      r.dataset.fourcc = item.fourcc;
      r.dataset.label = item.label;
      r.setAttribute('aria-label', item.label);
      if (item.tip) r.title = item.tip;
      if (!item.enabled) r.setAttribute('aria-disabled', 'true');
      else r.addEventListener('click', (e) => { e.stopPropagation(); executeCompassMenuAction(item.action); });
      return r;
    }));
    compassMenuView.el.dataset.compassMenuKind = kind;
    compassMenuOpen = { kind, trigger };
    setVisible('compassMenu', true);
    const p = placed.get('compassMenu');
    if (p) {
      const anchor = anchorRectOf(frameEl ?? trigger);
      const { w: sw, h: sh } = scr();
      const pos = CMP.placeCompassMenu(kind, anchor, { w: wFrame, h: hFrame }, { w: sw, h: sh });
      p.at = pos;
      compassMenuView.el.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
    }
    if (document.pointerLockElement) document.exitPointerLock();
  }
  const onCompassMenuEsc = (e: KeyboardEvent) => { if (e.key === 'Escape' && compassMenuOpen) closeCompassMenu(); };
  const onCompassMenuOutside = (e: PointerEvent) => {
    if (!compassMenuOpen || !compassMenuView) return;
    const t = e.target as Node | null;
    if (t && (compassMenuView.el.contains(t) || compassMenuOpen.trigger.contains(t))) return;
    closeCompassMenu();
  };
  addEventListener('keydown', onCompassMenuEsc, true);
  addEventListener('pointerdown', onCompassMenuOutside, true);
  addEventListener('resize', closeCompassMenu);
  let compassMinLast = prefs.prefs.compassMinimized;
  cleanups.push(prefs.subscribe((p) => {
    if (p.compassMinimized !== compassMinLast) {
      compassMinLast = p.compassMinimized;
      setCompassMinimized(p.compassMinimized);
    }
  }));
  cleanups.push(() => {
    removeEventListener('keydown', onCompassMenuEsc, true);
    removeEventListener('pointerdown', onCompassMenuOutside, true);
    removeEventListener('resize', closeCompassMenu);
  });

  if (compass) {
    const hideEl = compass.node('Compass_ButtonHide')?.el;
    const charBtn = compass.node('Compass_Button_Character')?.el;
    const msnBtn = compass.node('Compass_Button_Mission')?.el;
    charBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      openCompassMenu('character', charBtn, compass.node('Compass_Frame_Character')?.el);
    });
    msnBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      openCompassMenu('operations', msnBtn, compass.node('Compass_Frame_Mission')?.el);
    });
    hideEl?.addEventListener('click', (e) => {
      // Compass_Frame_Character, Compass_Frame_Mission, Compass_Base, and Compass_BG are DOM children of
      // Compass_ButtonHide: only collapse when the click lands directly on Compass_ButtonHide itself.
      if ((e.target as HTMLElement | null)?.closest('.uia-w') !== hideEl) return;
      setCompassMinimized(true);
    });
    compass.node('Compass_PVP_Indicator')?.el.classList.add('uia-tip');
    for (const n of ['Compass_PVP_Indicator', 'Compass_Mission_Indicator', 'AccessNode_Meter']) compass.show(n, false);
  }
  if (compassMin) {
    const showEl = compassMin.node('Compass_ButtonShow')?.el;
    const charSm = compassMin.node('Compass_Button_Character_Small')?.el;
    const msnSm = compassMin.node('Compass_Button_Mission_Small')?.el;
    charSm?.addEventListener('click', (e) => {
      e.stopPropagation();
      openCompassMenu('character', charSm, compassMin.node('CUIStaticImage-5')?.el);
    });
    msnSm?.addEventListener('click', (e) => {
      e.stopPropagation();
      openCompassMenu('operations', msnSm, compassMin.node('CUIStaticImage-4')?.el);
    });
    showEl?.addEventListener('click', (e) => {
      if ((e.target as HTMLElement | null)?.closest('.uia-w') !== showEl) return;
      setCompassMinimized(false);
    });
  }
  /**
   * The compass ring (Compass_BG's _v2_compass_ring) turns by -yaw under the base's fixed pointer, as the client's does:
   * every animation frame the heading changed, not on the 250 ms timer (the dial stepped 4 times a second while
   * turning). Drawn rotated into a canvas in the widget (compassRing), so only the ring turns: its children, the PvP and
   * mission plaques in the compass's centre, stay upright; and a turn costs the page no paint or layerization.
   */
  const ring = compass ? compassRing(compass, L.art) : null;
  let ringYaw = NaN;
  let ringRaf = 0;
  const ringTick = () => {
    const yaw = game.yaw();
    if (ring && !(Math.abs(yaw - ringYaw) <= 1e-3)) { ringYaw = yaw; ring.draw(-yaw); } // NaN at first: draw
    ringRaf = requestAnimationFrame(ringTick);
  };
  if (ring) ringRaf = requestAnimationFrame(ringTick);
  cleanups.push(() => cancelAnimationFrame(ringRaf));
  function renderCompass() {
    if (!compass) return;
    const bg = compass.node('Compass_BG');
    const yaw = game.yaw();
    if (!ring && bg && inputs.changed('compass', yaw)) bg.el.style.transform = `rotate(${-yaw}rad)`;
    // The centre's plaques: PvP (red, the own ConditionStateFlags PvP bit, as Player_PVP_Flag) over an active mission's
    // (blue). They share one rect, so one shows at a time.
    const mission = !!missionsOf(state.client).active;
    if (inputs.changed('compassFlags', state.self.pvp, mission)) {
      compass.show('Compass_PVP_Indicator', state.self.pvp);
      compass.show('Compass_Mission_Indicator', mission && !state.self.pvp);
    }
  }
  const tabs = mount('tabs', ['Tab_Parent'], true, 'tabs', false);
  // [parity] PARITY-GAPS #18: Tabs.uia Tab_Button_Options (TOpt, 0x620ff233) opens PopupMenu.uia (0x620fec00) above
  // and right-aligned with the button (0x620fee08..2d); a second click toggles it closed (0x620fec39). Hotkey O still
  // toggles the Options window directly (0x620fec18 -> 0x620fee49).
  const optMenu = mount('optionsMenu', ['Popup_Frame'], false, 'optionsMenu', false);
  if (optMenu) {
    frames.delete('optionsMenu'); // transient popup menu, not a persistent HUD layout frame
    optMenu.show('Popup_Icon_More', false);
  }
  placeOptMenu = () => {
    if (!optMenu || !isVisible('optionsMenu')) return;
    const p = placed.get('optionsMenu'), tp = placed.get('tabs'), btn = tabs?.node('Tab_Button_Options');
    if (!p || !tp || !btn) return;
    const tk = scaleOf(tp);
    const btnRect = { x: tp.at.x + (btn.cur.x - tp.view.box.x) * tk, y: tp.at.y + (btn.cur.y - tp.view.box.y) * tk, w: btn.cur.w * tk, h: btn.cur.h * tk };
    const pos = OM.placeOptionsMenu(btnRect, { w: optMenu.box.w, h: optMenu.box.h }, scr());
    p.at = pos;
    optMenu.el.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
  };
  function closeOptionsMenu() { if (optMenu && isVisible('optionsMenu')) setVisible('optionsMenu', false); }
  function openOptionsMenu() {
    if (!optMenu) { toggleOptions(); return; }
    const items = OM.optionsMenuItems({ canSupport: !!game.openSupport, canJackout: !!game.jackOut });
    const hFrame = OM.optionsMenuFrameHeight(items.length);
    if (optMenu.box.h !== hFrame || optMenu.box.w !== OM.OPTIONS_MENU_FRAME_WIDTH) {
      optMenu.resize('Popup_Frame', OM.OPTIONS_MENU_FRAME_WIDTH, hFrame);
      optMenu.box.w = OM.OPTIONS_MENU_FRAME_WIDTH;
      optMenu.box.h = hFrame;
      optMenu.el.style.width = OM.OPTIONS_MENU_FRAME_WIDTH + 'px';
      optMenu.el.style.height = hFrame + 'px';
    }
    const list = optMenu.content('Popup_List', 'uia-list uia-optmenu-list')!;
    list.replaceChildren(...items.map((item) => {
      const label = OM.formatOptionsMenuLabel(data.str(item.str) ?? item.fallback);
      const col = color(item.enabled ? 'Text_Normal' : 'Text_Disabled');
      const r = h('div', { class: 'uia-row uia-optmenu-row' + (item.enabled ? '' : ' uia-optmenu-disabled') }, txt(label, col));
      r.dataset.action = item.action;
      r.dataset.fourcc = item.fourcc;
      r.dataset.label = label;
      r.setAttribute('aria-label', label);
      if (item.tip) r.title = item.tip;
      if (!item.enabled) r.setAttribute('aria-disabled', 'true');
      else r.addEventListener('click', () => {
        closeOptionsMenu();
        if (item.action === 'options') toggleOptions();
        else if (item.action === 'support') game.openSupport?.(false);
        else if (item.action === 'jackout') game.jackOut?.();
      });
      return r;
    }));
    setVisible('optionsMenu', true);
    placeOptMenu?.();
    if (document.pointerLockElement) document.exitPointerLock();
  }
  function toggleOptionsMenu(open?: boolean) {
    if (!optMenu) { toggleOptions(open); return; }
    const want = open ?? !isVisible('optionsMenu');
    if (want) openOptionsMenu(); else closeOptionsMenu();
  }
  const onOptMenuEsc = (e: KeyboardEvent) => { if (e.key === 'Escape' && isVisible('optionsMenu')) closeOptionsMenu(); };
  const onOptMenuOutside = (e: PointerEvent) => {
    if (!optMenu || !isVisible('optionsMenu')) return;
    const t = e.target as Node | null;
    if (t && (optMenu.el.contains(t) || tabs?.node('Tab_Button_Options')?.el.contains(t))) return;
    closeOptionsMenu();
  };
  addEventListener('keydown', onOptMenuEsc, true);
  addEventListener('pointerdown', onOptMenuOutside, true);
  cleanups.push(() => { removeEventListener('keydown', onOptMenuEsc, true); removeEventListener('pointerdown', onOptMenuOutside, true); });
  tabs?.onClick('Tab_Button_Options', () => toggleOptionsMenu());
  // Tabs.uia Tab_Button_Options carries stock Tooltip_ID 0xce00000b ("Options Panel"); keep fallback only without strings.
  const optTabBtn = tabs?.node('Tab_Button_Options');
  if (optTabBtn && !optTabBtn.el.title) optTabBtn.el.title = 'Options Panel';
  const optionsMenu = {
    get open() { return isVisible('optionsMenu'); },
    view: optMenu,
    toggle: toggleOptionsMenu,
    close: closeOptionsMenu,
    items: () => [...(optMenu?.node('Popup_List')?.el.querySelectorAll<HTMLElement>('.uia-optmenu-row') ?? [])].map((r) => ({
      action: r.dataset.action ?? '', fourcc: r.dataset.fourcc ?? '', text: r.dataset.label ?? r.textContent?.trim() ?? '', enabled: r.getAttribute('aria-disabled') !== 'true',
    })),
  };
  const lag = mount('lag', ['CUIWindow-0'], true, 'lag', false);
  function renderLag() {
    if (!lag) return;
    const l = state.latency;
    if (!inputs.changed('lag', l)) return;
    // Fill: 0 at 0 ms, full at 500 ms; the client's art is a green-to-orange meter.
    lag.progress('Lag', l ? Math.min(1, l.ms / 500) : 0);
    lag.node('CUIWindow-0')!.el.title = l ? `Latency ${l.ms.toFixed(0)} ms (81 4d echo through the proxy)` : 'Latency: measuring…';
  }
  const pingTimer = setInterval(() => send.ping(), 3000);
  send.ping();

  await yieldNow();
  // ================================================================ windows
  // The HUD's own windows and the modules' (./modules.ts), by name.
  const windows: Record<string, ModuleWindow> = {};
  const closeOn = (view: UiaView | undefined, names: string[], win: WindowName) => { if (view) for (const n of names) view.onClick(n, () => toggle(win, false)); };

  // Inventory (Inventory.uia, with the paper doll) is a window module: src/ui/items/inventory.ts.

  // ---------------------------------------------------------------- missions: the Stage 8 module (./missions.ts, via ./modules.ts)
  // MissionContact, MissionSelection, MissionMoreInfo, MissionStatus, MiniObjectives, the dialogue popup and the rest.

  // ---------------------------------------------------------------- team and crew (MiniGroup.uia, Crew.uia)
  const team = mount('team', ['MiniObj_Frame'], false);
  const crew = mount('crew', ['Crew_Base'], false);
  closeOn(team, ['MiniTeam_Close'], 'team');
  closeOn(crew, ['Crew_Button_Close'], 'team');
  if (crew) {
    crew.onClick('Crew_Button_Leave', () => send.leaveTeam());
    for (const n of ['Crew_Button_Recruit', 'Crew_Button_Disband', 'Crew_Button_Deposit', 'Crew_Button_Withdraw']) crew.disabled(n, true);
  }
  const inviteInput = h('input', { class: 'uia-input uia-invite', placeholder: 'invite handle…', maxLength: 32 }) as HTMLInputElement;
  inviteInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && inviteInput.value.trim()) { send.invite(inviteInput.value.trim()); inviteInput.value = ''; } });
  function renderTeam() {
    if (team && isVisible('team')) {
      team.text('MiniTeam_Title', state.team ? state.team.name || 'Team' : (data.str(0x6000008e) ?? 'Team'));
      const list = team.content('MiniTeam_List', 'uia-list')!;
      // Rows are rebuilt; the invite box stays put so typing in it survives re-renders.
      let rows = list.querySelector(':scope > .uia-rows') as HTMLElement | null;
      if (!rows) { rows = h('div', { class: 'uia-rows' }); list.append(rows, inviteInput); }
      const out: HTMLElement[] = [];
      if (state.team) for (const [id, handle] of state.team.members) out.push(line(`${id === state.team.leader ? '* ' : ''}${handle}`, '', { color: color(teamMemberColor(), '#fff') }));
      else out.push(line('Not in a team.', '', { color: color('Text_Disabled') }));
      for (const i of state.stockInviteBoxes ? [] : state.invites) {
        const r = h('div', { class: 'uia-line' }, txt(`${i.inviter} invites you `));
        r.append(artButton('Accept', () => send.answerInvite(i.inviter, true), 48, 18), artButton('Decline', () => send.answerInvite(i.inviter, false), 48, 18));
        out.push(r);
      }
      if (state.team) out.push(artButton('Leave team', () => send.leaveTeam(), 80, 20));
      rows.replaceChildren(...out);
    }
    if (crew && isVisible('crew')) {
      const c = state.crew;
      crew.text('Crew_Label_CrewName', c?.crewId ? c.name : c ? 'No crew' : 'No crew data yet');
      crew.text('Crew_Label_Organization', '');
      crew.text('Crew_Label_Faction', state.self.factionId ? 'faction ' + state.self.factionId : '—');
      crew.text('Crew_Label_BankBalance', '');
      const list = crew.content('Crew_List_Members', 'uia-list')!;
      if (!list.classList.contains('uia-noscrollbar')) crew.bindScroll('Crew_Slider_Members', list);
      list.innerHTML = '';
      for (const m of c?.members ?? []) list.append(line(m.handle, '', { color: color(m.online ? 'Text_Normal' : 'Text_Disabled') }));
      crew.disabled('Crew_Button_Leave', !state.team);
    }
  }
  windows.team = { ids: ['team', 'crew'], render: renderTeam };

  // ---------------------------------------------------------------- map (Map.uia)
  await yieldNow();
  const map = mount('map', ['Map_Base'], false);
  let zoom = 1;
  const mapCanvas = h('canvas', { width: 476, height: 460, class: 'uia-map' }) as HTMLCanvasElement;
  let mapImg: { rid: number; img: HTMLCanvasElement | undefined } | null = null;
  if (map) {
    closeOn(map, ['Map_Button_Close'], 'map');
    map.onClick('Map_Button_ZoomIn', () => { zoom = Math.min(8, zoom * 2); renderMap(); });
    map.onClick('Map_Button_ZoomOut', () => { zoom = Math.max(1, zoom / 2); renderMap(); });
    map.onClick('Map_Check_Show_Coords', () => { showCoords = !showCoords; renderMap(); });
    map.node('Map_Image_BG')!.el.append(mapCanvas);
  }
  let showCoords = true;
  function renderMap() {
    if (!map || !isVisible('map')) return;
    const f = game.position() ?? state.self.pos;
    const page = f ? data.districtAt(f[0], f[2]) : undefined;
    const g = mapCanvas.getContext('2d')!;
    const W = mapCanvas.width, H = mapCanvas.height;
    g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    map.checked('Map_Check_Show_Coords', showCoords);
    map.text('Map_Label_Zoom', `zoom x${zoom}`);
    if (!page || !f) { map.text('Map_Label_Location', f ? 'No district map here' : 'No position yet'); map.text('Map_Label_Coords', ''); return; }
    if (mapImg?.rid !== page.imageId) { mapImg = { rid: page.imageId, img: undefined }; data.image(page.imageId).then((img) => { if (mapImg?.rid === page.imageId) { mapImg.img = img; renderMap(); } }); }
    const [pu, pv] = worldToPage(page, f[0], f[2]);
    // Zoomed: a window of 1/zoom of the page, centred on you (clamped to the page).
    const span = 1 / zoom;
    const u0 = Math.max(0, Math.min(1 - span, pu - span / 2)), v0 = Math.max(0, Math.min(1 - span, pv - span / 2));
    const px = (x: number, z: number) => { const [u, v] = worldToPage(page, x, z); return [((u - u0) / span) * W, ((v - v0) / span) * H] as const; };
    if (mapImg.img) g.drawImage(mapImg.img, u0 * mapImg.img.width, v0 * mapImg.img.height, span * mapImg.img.width, span * mapImg.img.height, 0, 0, W, H);
    for (const e of state.entities.values()) {
      if (!e.pos) continue;
      const [x, y] = px(e.pos[0], e.pos[2]);
      g.fillStyle = e.kind === 'npc' ? '#ff7a5a' : e.kind === 'player' ? '#5ab4ff' : '#aaa';
      g.fillRect(x - 3, y - 3, 6, 6);
    }
    for (const p of state.mission?.locations.values() ?? []) { const [x, y] = px(p[0], p[2]); g.strokeStyle = '#ffe070'; g.lineWidth = 2; g.strokeRect(x - 8, y - 8, 16, 16); }
    const [x, y] = px(f[0], f[2]);
    g.save(); g.translate(x, y); g.rotate(game.yaw());
    g.fillStyle = '#40ff40'; g.strokeStyle = '#000'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(0, -14); g.lineTo(9, 9); g.lineTo(0, 4); g.lineTo(-9, 9); g.closePath(); g.fill(); g.stroke();
    g.restore();
    // As client.dll's map refresh (./map-labels.ts): the neighbourhood you're in, else the district; "X: %I  Y: %I  Z: %I".
    const hood = data.neighbourhoodAt(f[0], f[2], page).map((p) => data.str(p.header));
    map.text('Map_Label_Location', mapLocationLabel(data.str(page.header), hood) ?? 'district');
    map.text('Map_Label_Coords', showCoords ? mapCoordsLabel([f[0], f[1], f[2]], data.str(MAP_COORDS_STRING) ?? MAP_COORDS_FALLBACK) : '');
    // the raw position (and the server's) stay in the label's tooltip for debugging
    const coordsEl = map.node('Map_Label_Coords')?.el;
    if (coordsEl) coordsEl.title = `${f[0].toFixed(0)}, ${f[1].toFixed(0)}, ${f[2].toFixed(0)}` + (state.serverPos ? ` (server ${state.serverPos.pos[0].toFixed(0)}, ${state.serverPos.pos[2].toFixed(0)})` : '');
    mapCanvas.dataset.marker = `${x.toFixed(0)},${y.toFixed(0)}`;
  }
  windows.map = { ids: ['map'], render: renderMap };

  // ---------------------------------------------------------------- character (Status_Common.uia + Status_Base.uia)
  await yieldNow();
  const stCommon = mount('statusCommon', ['CUIWindow-frame'], false);
  const stBase = mount('statusBase', ['Status_MainWnd'], false, 'statusBase', false);
  const stPassive = mount('statusPassive', ['StatusPassive_MainWnd'], false, 'statusPassive', false);
  if (stBase && L.store) { statusFx = new StatusFxController(stBase, L.store); cleanups.push(() => statusFx?.dispose()); }
  // Status_Base is a page the client draws inside Status_Common: it follows the frame wherever that goes.
  if (stCommon && stBase) { const a = placed.get('statusCommon')!, b = placed.get('statusBase')!; b.follow = { id: 'statusCommon', dx: b.view.box.x - a.view.box.x, dy: b.view.box.y - a.view.box.y }; placeOne(a); }
  // Status_Passive is the same kind of page (StatusPassive_MainWnd 56,134 inside the frame)
  if (stCommon && stPassive) { const a = placed.get('statusCommon')!, b = placed.get('statusPassive')!; b.follow = { id: 'statusCommon', dx: b.view.box.x - a.view.box.x, dy: b.view.box.y - a.view.box.y }; placeOne(a); }
  closeOn(stCommon, ['CUIButton-close'], 'character');
  if (stCommon) {
    stCommon.checked('CUIOption-1', true);
    // Combat (StCo, view 0x1e) and Bonuses (StPa, view 0x1f) have no page here yet
    // (Upgrade, LUOp -> view 0x21, is enabled by the items module once the Upgrade window exists: ../items/index.ts)
    for (const n of ['CUIOption-2', 'CUIOption-3', 'CUIButton-0']) stCommon.disabled(n, true);
    if (!stPassive) stCommon.disabled('CUIOption-4', true);
    // the tabs (0x620f1160): Base (StBa) opens view 0x1d, Abilities (StBo) 0x20, closing the others
    stCommon.onClick('CUIOption-1', () => showStatusPage('base'));
    stCommon.onClick('CUIOption-4', () => showStatusPage('abilities'));
  }
  if (stBase) for (const a of STATUS_BASE_ATTRIBUTES) stBase.node(a.widget)?.el.classList.add('uia-tip');
  function renderCharacter() {
    if (!stBase || !isVisible('statusBase')) return;
    const s = state.self, bg = state.margin?.background;
    const rawStr = (id: number) => L.strings.get(id >>> 0);
    stBase.text('StatusBase_HandleText', s.name || '—');
    stBase.text('StatusBase_NameText', (bg ? `${bg.firstName} ${bg.lastName}` : `${s.first} ${s.last}`).trim());
    stBase.text('StatusBase_LevelText', s.level ? s.level.toLocaleString('en-US') : '');
    // ViewStatusBase (client.dll 0x620f1e74): "cur/next" (0x8000003e) or "XP at Maximum" (0x0200014d) at cap.
    stBase.text('StatusBase_ExperienceText', statusExperienceText(rawStr, state.exp));
    stBase.text('StatusBase_InfoText', state.info.toLocaleString('en-US'));
    // ViewStatusBase::SetAttribute (client.dll 0x620f1a90): plain integer total, buff/debuff colour, Base/Bonus tooltip.
    for (const a of STATUS_BASE_ATTRIBUTES) {
      const d = statusAttributeDisplay(rawStr, a, state.attributes.get(a.id));
      stBase.text(a.widget, d.text, d.color);
      const el = stBase.node(a.widget)?.el;
      if (el) el.title = d.tooltip;
    }
    // The original draws your 3D character here (src/game/character-preview.ts puts a canvas in this widget); the
    // margin's background details, which have no widget of their own, are its tooltip.
    const ph = stBase.node('StatusBase_CharacterRenderPlaceholder');
    if (ph) {
      const lines: string[] = [];
      if (bg) {
        lines.push(`CQ points ${bg.cq} · trait ${bg.trait} · ${bg.inWorld ? 'in world' : 'Loading Area'}`, 'Reputation');
        for (const [k, v] of Object.entries(bg.reputation)) lines.push(`  ${k}: ${v}`);
        if (bg.background) lines.push('Background', bg.background);
      }
      lines.push(`${state.margin?.hardlines.length ?? 0} hardlines, ${state.margin?.recipes.length ?? 0} recipes · character ${s.charId}`);
      ph.el.title = lines.join('\n');
      ph.el.classList.add('uia-char-preview');
    }
  }
  let statusPage: 'base' | 'abilities' = 'base';
  const statusPageId = () => (statusPage === 'abilities' && stPassive ? 'statusPassive' : 'statusBase');
  function showStatusPage(p: 'base' | 'abilities') {
    statusPage = p;
    stCommon?.checked('CUIOption-1', p === 'base');
    stCommon?.checked('CUIOption-4', p === 'abilities');
    if (!isVisible('statusCommon')) return;
    setVisible('statusBase', statusPageId() === 'statusBase');
    if (stPassive) setVisible('statusPassive', statusPageId() === 'statusPassive');
    renderCharacter(); renderStatusPassive();
  }
  // ---- Status_Passive.uia: the loaded abilities by discipline (client.dll 0x620fb020; ./status-passive.ts)
  let passiveKey = '';
  function renderStatusPassive() {
    if (!stPassive || !isVisible('statusPassive')) return;
    const list = stPassive.content('StatusPassive_AbilityTree', 'uia-list')!;
    if (!list.classList.contains('uia-noscrollbar')) stPassive.bindScroll('Slider', list);
    const loaded = [...state.loaded.entries()].sort((a, b) => a[0] - b[0]).map(([, a]) => a);
    const pending: number[] = [];
    const deps: SP.PassiveDeps = {
      fields: (id) => { const f = abFields(id); if (!f) pending.push(id); return f; },
      name: (id) => named('ability', id).name,
      str: (id) => data.str(id),
    };
    const groups = SP.statusPassiveGroups(loaded, deps);
    if (pending.length) void Promise.all(pending.map((id) => data.abilityFields(id))).then(() => { passiveKey = ''; renderStatusPassive(); });
    const key = JSON.stringify(groups) + groups.map((g) => named('ability', g.discipline).icon ?? '').join();
    if (key === passiveKey && list.childElementCount) return;
    passiveKey = key;
    const head = color('Text_List_Header', '#9cf'), normal = color('Text_Normal', '#fff'), disabled = color('Text_Disabled', '#888');
    const out: HTMLElement[] = [];
    for (const g of groups) {
      const icon = h('i', { class: 'uia-icon uia-sp-icon' });
      const n = named('ability', g.discipline);
      if (n.icon) icon.style.backgroundImage = `url("${n.icon}")`;
      out.push(h('div', { class: 'uia-row uia-sp-node', 'data-discipline': String(g.discipline), 'data-label': g.label, 'data-partial': g.partial ? '1' : '0', 'data-color': head }, icon, txt(g.label, head)));
      for (const r of g.rows) {
        const ab = named('ability', r.id);
        const ic = h('i', { class: 'uia-icon uia-sp-icon' });
        if (ab.icon) ic.style.backgroundImage = `url("${ab.icon}")`;
        const row = h('div', { class: 'uia-row uia-sp-row', 'data-ability': String(r.id), 'data-level-text': r.levelText, 'data-rank2': r.rank2 ? '1' : '0' },
          ic, h('span', { class: 'uia-sp-name' }, txt(r.name, normal)), h('span', { class: 'uia-sp-level' }, txt(r.levelText, r.rank2 ? disabled : normal)));
        // the row's tooltip: FormatTooltip's ability record (0x620fb0a0), in MouseText.uia
        row.title = formatAbilityTooltip({ name: r.name, level: r.level, fields: abFields(r.id), str: strRaw });
        setMouseText(row, abilityMouseText({ name: r.name, level: r.level, fields: abFields(r.id), str: strRaw, icon: ab.icon }));
        out.push(row);
      }
    }
    list.replaceChildren(...out);
  }
  windows.character = {
    ids: ['statusCommon', 'statusBase', ...(stPassive ? ['statusPassive'] : [])],
    toggle(open) {
      const show = open ?? !isVisible('statusCommon');
      if (!stCommon) { state.sys('The character layout is not available in this install (use ?hud=css).'); state.changed(); return; }
      setVisible('statusCommon', show);
      setVisible('statusBase', show && statusPageId() === 'statusBase');
      if (stPassive) setVisible('statusPassive', show && statusPageId() === 'statusPassive');
      if (show) { renderCharacter(); renderStatusPassive(); }
    },
    render: () => { renderCharacter(); renderStatusPassive(); },
  };

  // Abilities (InGame_Abilities.uia, the loadout and memory) is a window module: src/ui/items/abilities.ts.

  await yieldNow();
  // ================================================================ feature modules (./modules.ts: Stage 8 missions, items …)
  const host: UiaModuleHost = {
    core, ctx, art: L.art, fonts, strings: L.strings,
    layout: (key) => L.extra[key] ?? L.layouts[key as HudLayoutKey],
    mount: ((l: UiaLayout | string, roots?: (string | UiaWidget)[], o: Partial<MountOptions> = {}) => {
      // By key: a module layout or one of the HUD's own (undefined when this install lacks it).
      const layout = typeof l === 'string' ? L.extra[l] ?? L.layouts[l as HudLayoutKey] : l;
      if (!layout) return undefined;
      return mountLayout(layout, roots, o.visible ?? false, o.id ?? (typeof l === 'string' ? l : layout.roots[0]?.name ?? 'module'), o.movable ?? true, o.follow);
    }) as UiaModuleHost['mount'],
    view: (id) => placed.get(id)?.view,
    setVisible, isVisible,
    place: (id) => { const p = placed.get(id); if (p) placeOne(p); },
    front: (id) => { const p = placed.get(id); if (p && p.view.el.nextSibling) screen.append(p.view.el); },
    txt, line, button: artButton, color, toggle: (n, o) => toggle(n, o),
    str: (id, ...args) => { const t = L.strings.get(id >>> 0); return t === undefined ? undefined : args.length ? fillParams(t, ...args) : t; },
  };
  const mods: UiaModuleInstance[] = [];
  for (const m of uiaModules()) {
    try { const inst = m.build(host); mods.push(inst); Object.assign(windows, inst.windows ?? {}); }
    catch (e) { console.warn(`[hud] module ${m.id}:`, e); }
    await yieldNow();
  }

  await yieldNow();
  // ================================================================ toggling, render loop
  function toggle(name: ModuleWindowName, open?: boolean) {
    const w = windows[name];
    if (w?.toggle) { w.toggle(open); return; }
    const ids = w ? w.ids.filter((id) => placed.has(id)) : [];
    if (!ids.length) { state.sys(`The ${name} layout is not available in this install (use ?hud=css).`); state.changed(); return; }
    const show = open ?? !ids.some(isVisible);
    if (w.onToggle?.(show) === false) return;
    for (const id of ids) setVisible(id, show);
    if (show) w.render();
  }

  function renderAll() {
    data.ensure();
    renderVitals(); renderTarget(); renderBar(); renderChat(); renderCompass(); renderBuddy(); renderLag();
    for (const w of Object.values(windows)) w.render();
    for (const m of mods) m.render?.();
  }
  const off = core.onChange(renderAll);
  const timer = setInterval(() => { renderTarget(); renderBar(); renderInterlock(); renderCompass(); renderMap(); renderPopup(); for (const m of mods) m.tick?.(); }, 250);
  const keyO = (e: KeyboardEvent) => { if (e.code === 'KeyO' && !(e.target as HTMLElement).matches?.('input, select, textarea')) toggleOptions(); };
  addEventListener('keydown', keyO);

  // ================================================================ other modules' panels, in the client's frame
  /** The frame other panels borrow: MiniGroup's window (a small nine-slice frame), else the inventory base. */
  const frameLayout = L.layouts.team ?? L.layouts.inventory;
  const frameSource: UiaWidget | undefined = frameLayout?.roots[0];
  const extra = new Map<string, Placed>();
  const skin: HudSkin = {
    color: (name, fallback = '#fff') => color(name, fallback),
    button: (label, onclick, w = 104, hh = 25) => artButton(label, onclick, w, hh),
    sprite(el, rid, src, w, hh) {
      const tex = L.art.get(rid);
      if (!tex) { L.art.load(rid).then((t) => { if (t) skin.sprite(el, rid, src, w, hh); }); return false; }
      const st = spriteStyle(tex, src, w, hh);
      Object.assign(el.style, { backgroundImage: `url("${tex.url}")`, backgroundSize: st.size, backgroundPosition: st.position, backgroundRepeat: 'no-repeat' });
      return true;
    },
    font: { tiny: UIA_FONT[1].px, small: UIA_FONT[0].px, medium: UIA_FONT[2].px, large: UIA_FONT[3].px, family: '"Franklin Gothic Medium", "Arial Narrow", Arial, sans-serif' },
    text: (el, text, o = {}) => {
      if (!fonts) { el.textContent = text; if (o.color) el.style.color = o.color; return; }
      const cls = o.size === 'tiny' ? 1 : o.size === 'medium' ? 2 : o.size === 'large' ? 3 : 0;
      el.replaceChildren();
      el.classList.add(o.wrap ? 'uia-bblock' : 'uia-bspan');
      new BitmapText(fonts, el, { font: cls, color: o.color ?? '#fff', hAlign: 1, vAlign: 5, shadow: o.shadow }, o.wrap ? { wrapWidth: 0 } : 'auto').set(text);
    },
    ctx, // [s8social] other modules' .uia windows render with the HUD's art, fonts and colours
  };
  function addPanel(id: string, el: HTMLElement, opts: PanelOptions) {
    removePanel(id);
    const r = opts.rect;
    const framed = !!((opts.frame ?? !!opts.title) && frameSource && frameLayout);
    const name = 'Panel_' + id;
    // A frameless panel is an empty StaticImage; a framed one borrows the frame widget's nine-slice images.
    const base: UiaWidget = framed ? frameSource! : { ...(frameSource ?? ({} as UiaWidget)), classId: 7, className: 'StaticImage', images: [] };
    const w: UiaWidget = { ...base, name, x: r.x, y: r.y, w: r.w, h: r.h, children: [], parent: undefined, action: opts.title ? 'Move' : 'NoOp', textId: 0, styles: base.styles ?? [], snapTL: 0, snapBR: 0 };
    const view = new UiaView(frameLayout ?? ({ roots: [], widgets: [] } as any), ctx, [w], 'panel-' + id);
    const node = view.node(name)!;
    if (opts.title) {
      if (fonts) {
        const t = h('span', { class: 'uia-text uia-text-b' });
        Object.assign(t.style, { inset: 'auto', left: '8px', top: '4px', width: r.w - 16 + 'px', height: '15px' });
        node.el.append(t);
        new BitmapText(fonts, t, { font: 0, color: color('Text_TitleBar'), hAlign: 1, vAlign: 7 }, { w: r.w - 16, h: 15 }).set(opts.title);
      } else {
        view.text(name, opts.title, color('Text_TitleBar'));
        Object.assign(node.text!.style, { alignItems: 'flex-start', justifyContent: 'flex-start', padding: '4px 8px', bottom: 'auto', height: '22px' });
      }
    }
    const body = h('div', { class: 'uia-panel-body' });
    Object.assign(body.style, opts.title ? { inset: '24px 6px 6px 6px' } : { inset: '0' });
    body.append(el);
    node.el.append(body);
    screen.append(view.el);
    const key = 'panel-' + id;
    const saved = prefs.prefs.windows[key];
    // Panels keep their design rect relative to the screen point their rect is nearest (no SnapTo of their own).
    const home = { snap: snapForPoint(r.x + r.w / 2, r.y + r.h / 2, 800, 600), x: r.x, y: r.y, w: r.w, h: r.h };
    const p: Placed = { key, view, visible: true, snap: saved?.snap ?? home.snap, design: saved ? { x: saved.x, y: saved.y } : { x: r.x, y: r.y }, home, at: { x: 0, y: 0 }, saveId: opts.title || opts.grip ? key : undefined };
    extra.set(id, p);
    placed.set(p.key, p);
    registerFrame(p, opts.title);
    // Dragging by the title, like the layouts' own "Move" bars.
    if (opts.title) dragBy(p, (t) => !t.closest('.uia-panel-body'), node.el);
    else if (opts.grip) dragBy(p, (t) => !!t.closest(opts.grip!) && !t.closest('input, .uia-st'), node.el); // [s8social]
    view.el.addEventListener('pointerdown', () => { if (view.el.nextSibling) screen.append(view.el); }, true);
    placeOne(p);
  }
  function removePanel(id: string) {
    const p = extra.get(id);
    if (!p) return;
    p.view.destroy();
    extra.delete(id);
    placed.delete(p.key); frames.delete(p.key);
  }

  await yieldNow();
  // ================================================================ the options window (Tabs.uia's options button, O)
  let gfx: SettingsPanel | undefined;
  let optionsBuilt = false;
  const optionsEl = h('div', { class: 'uia-options' });
  function buildOptions() {
    optionsBuilt = true;
    const p = prefs.prefs;
    const check = (label: string, on: boolean, set: (v: boolean) => void, tip: string) => {
      const cb = h('input', { type: 'checkbox', checked: on }) as HTMLInputElement;
      cb.addEventListener('change', () => set(cb.checked));
      return h('label', { class: 'uia-opt', title: tip }, cb, txt(label, color('Text_Normal')));
    };
    const head = (t: string) => h('div', { class: 'uia-opt-head' }, txt(t, color('Status_Headers', '#9cf'), 2));
    const s = uiScale();
    optionsEl.replaceChildren(
      head('Interface'),
      check('Client bitmap fonts (.ffa)', p.bitmapFonts, (v) => prefs.set({ bitmapFonts: v }), 'Draw text with the original FranklinGothic bitmap fonts; off: the system font'),
      check('Second hotbar row', p.secondHotbar, (v) => prefs.set({ secondHotbar: v }), 'The toolbar\'s second row (abilities 11-20 of the pane)'),
      check('Interlock tactics bar', p.combatTacticsBar, (v) => prefs.set({ combatTacticsBar: v }), 'Speed, Power, Grab, Block and Withdraw buttons in close combat (the client\'s CombatUINoTacticsBar 0; off in the stock client)'),
      line(`HUD scale ${s.toFixed(2)} (Graphics > Resolution > HUD scale; 0 = automatic). Windows keep to the screen edge or corner they belong to.`, '', { color: color('Text_Disabled') }),
      h('div', { class: 'uia-opt-row' },
        h('button', { type: 'button', onclick: () => { toggleOptions(false); root.dispatchEvent(new Event('hud-layout')); } }, 'Edit HUD Layout'),
        // the web's panels, whose floating launchers would cover the lag meter and this tab (PARITY-GAPS #19)
        h('button', { type: 'button', 'data-opens': 'readability', onclick: () => { toggleOptions(false); openLauncher('.mxo-readability-launch'); } }, 'Readability'),
        h('button', { type: 'button', 'data-opens': 'hotbars', onclick: () => { toggleOptions(false); openLauncher('.mxo-hotbar-launch'); } }, 'Hotbars')),
      h('div', { class: 'uia-opt-row' },
        artButton('Reset windows', () => resetWindows(), 104, 22),
        artButton('Reset interface', () => { prefs.reset(); resetWindows(); if (prefs.prefs.chatSize === undefined) sizeChat(273, 229, false); rebuildChat(); }, 104, 22)),
    );
    optionsEl.append(head('Chat'), tools.el);
    if (game.settings) {
      const g = h('div', { class: 'uia-opt-gfx' });
      optionsEl.append(head('Graphics'), g);
      gfx = new SettingsPanel(game.settings, { embedded: true, parent: g, chain: game.chain });
    }
  }
  addPanel('hud-options', optionsEl, { rect: { x: 230, y: 60, w: 340, h: 470 }, title: 'Options' });
  setVisible('panel-hud-options', false);
  function toggleOptions(open?: boolean) {
    const v = open ?? !isVisible('panel-hud-options');
    if (v && !optionsBuilt) buildOptions();
    setVisible('panel-hud-options', v);
    if (v && document.pointerLockElement) document.exitPointerLock();
  }

  // ================================================================ the cursor tooltip (MouseText.uia, ./mouse-text.ts)
  const mtFrame = L.layouts.mouseText?.roots.find((r) => r.name === 'MT_Frame');
  const mtView = mtFrame ? new UiaView(L.layouts.mouseText!, ctx, [mtFrame], 'mouseText') : undefined;
  if (mtView) screen.append(mtView.el);
  const mouseText = mtView ? new MouseTextController({ view: mtView, root, screen, fonts, str: strRaw, scale: uiScale }) : undefined;
  if (mouseText) cleanups.push(() => mouseText.destroy());

  await yieldNow();
  renderAll();
  screen.style.visibility = '';
  (window as any).mxoUia = { placed, layouts: L, toggle, toggleOptions, optionsMenu, sizeChat, prefs, fonts, setFlipBooksInCanvas, inputs, statusFx, mouseText };
  if (L.errors.length) console.warn('[hud] uia:', L.errors.join('; '));

  return {
    kind: 'uia',
    toggle,
    skin,
    addPanel,
    removePanel,
    layoutFrames: () => [...frames.values()],
    focusChat() { if (!isVisible('chat')) minimize(false); input.focus(); },
    // [parity] #22 Reply Chat (`ChRe`, client.dll 0x62069b90: the newest Tell line's sender) and Send Tell To Selected
    // (`ChTT`, 0x62069d50: the target's name) open the "Tell %s>" prompt
    replyChat() {
      const who = [...state.chat].reverse().find((e) => e.line.channel === 'tell' && !e.mine && e.line.from)?.line.from;
      if (who) tellTo(who);
    },
    tellSelected() {
      const t = state.target != null ? state.entities.get(state.target) : undefined;
      if (t && t.kind === 'player' && t.name) tellTo(t.name);
    },
    barAbility: (i) => barAt(0, i)?.[1].id,
    hotbar: { get pane() { return pane; }, setPane: (n) => { pane = ((Math.floor(n) % PANES) + PANES) % PANES; renderBar(); }, step, cast: castAt },
    openWindows: () => [...placed.values()].filter((p) => p.visible && !['player', 'target', 'toolbar', 'chat', 'compass', 'tabs', 'lag', 'optionsMenu', 'combatPicker'].includes(p.key)).map((p) => p.key),
    restoreWindows(ids) {
      for (const id of ids) {
        if (id === 'panel-hud-options') { toggleOptions(true); continue; }
        const win = Object.entries(windows).find(([, w]) => w.ids.includes(id));
        if (win) toggle(win[0], true); else setVisible(id, true);
      }
    },
    close(keepArt) {
      off(); clearInterval(timer); clearInterval(pingTimer); removeEventListener('keydown', keyO);
      for (const f of cleanups) f();
      for (const m of mods) try { m.close?.(); } catch { /* a module that failed to close must not keep the HUD up */ }
      gfx?.dispose();
      for (const p of placed.values()) p.view.destroy();
      if (!keepArt && !L.shared) L.art.destroy();
      root.innerHTML = ''; root.classList.remove('mxo-hud', 'mxo-hud-uia');
    },
    destroy() { (this as UiaHudView).close(false); },
  };
}

const HUD_UIA_CSS = `
.mxo-hud-uia { position: fixed; inset: 0; pointer-events: none; z-index: 10; font: 11px "Franklin Gothic Medium", "Arial Narrow", Arial, sans-serif; color: #fff; zoom: var(--mxo-ui-scale, 1); }
.uia-screen { position: absolute; inset: 0; overflow: hidden; }
.uia-line { padding: 0 3px; line-height: 13px; text-shadow: 0 0 2px #000; word-wrap: break-word; }
.uia-line.uia-bblock { padding: 0; text-shadow: none; line-height: normal; }
.uia-chatlines { padding: 1px 2px; font-size: 11px; overflow-y: auto !important; scrollbar-width: thin; scrollbar-color: #2b6 transparent; }
.uia-list { overflow-x: hidden !important; padding: 2px; font-size: 11px; scrollbar-width: thin; scrollbar-color: #2b6 transparent; }
.uia-row { display: flex; align-items: center; gap: 4px; justify-content: space-between; padding: 1px 3px; cursor: pointer; text-shadow: 0 0 2px #000; }
.uia-row:hover { background: rgba(64, 255, 64, .12); }
.uia-row.sel { background: rgba(64, 255, 64, .25); }
.uia-target-clear { background: none !important; pointer-events: none !important; }
.uia-target-clear > :not(.uia-nearby) { display: none !important; }
.uia-nearby { position: absolute; left: 4px; top: 80px; width: 160px; max-height: 170px; overflow: hidden auto; pointer-events: auto; background: rgba(0, 0, 0, .55); border: 1px solid rgba(64, 255, 64, .25); font-size: 10px; scrollbar-width: thin; }
.uia-grid { display: grid; grid-template-columns: repeat(4, 34px); gap: 2px; padding: 2px; overflow: hidden !important; }
.uia-cell { position: relative; width: 34px; height: 34px; border: 1px solid rgba(64, 255, 64, .22); background: rgba(0, 0, 0, .35) center / 32px 32px no-repeat; cursor: pointer; }
.uia-cell:hover { border-color: rgba(64, 255, 64, .7); }
.uia-cell.sel { border-color: #ffe070; }
.uia-cell b, .uia-cell .uia-count { position: absolute !important; right: 1px; bottom: 0; font-size: 9px; font-weight: normal; text-shadow: 0 0 2px #000; }
.uia-celltxt { position: absolute; inset: 1px; font-size: 7px; line-height: 8px; overflow: hidden; }
.uia-icon { width: 20px; height: 20px; flex: none; background: center / 100% 100% no-repeat; display: inline-block; }
/* Status_Passive's tree (0x620fb020): rows 37 px (0x25), the icon, then the name and the level columns */
.uia-sp-node, .uia-sp-row { height: 37px; justify-content: flex-start; gap: 6px; }
.uia-sp-row { padding-left: 18px; }
.uia-sp-icon { width: 32px; height: 32px; }
.uia-sp-name { flex: 1 1 auto; min-width: 0; }
.uia-sp-level { flex: none; width: 96px; }
.uia-ablist { padding: 4px 6px; }
.uia-tabpage { inset: 30px 8px 8px 8px !important; }
.uia-map { position: absolute; inset: 0; width: 100%; height: 100%; }
.uia-onwhite .uia-line { color: #1d2a24 !important; text-shadow: none; }
.uia-respawn { position: absolute !important; left: 40px; top: 66px; }
.uia-co-swatch { position: absolute; inset: 3px 4px; pointer-events: none; border: 1px solid rgba(0, 0, 0, .6); }
.uia-co-mark { position: absolute; top: 0; bottom: 0; width: 6px; background: #cfe; box-shadow: 0 0 3px #000; pointer-events: none; }
.uia-co-select { position: absolute; inset: 0; width: calc(100% - 16px); height: 100%; background: rgba(0, 0, 0, .6); color: #cfe; border: 0; font: 11px ui-sans-serif, system-ui, sans-serif; pointer-events: auto; }
.uia-invite { position: relative !important; display: block; height: 16px !important; margin-top: 3px; background: rgba(0, 0, 0, .4) !important; border: 1px solid rgba(64, 255, 64, .3) !important; }
.uia-cd-wipe { position: absolute; inset: 0; pointer-events: none; }
.uia-tactic-grey { filter: grayscale(1) brightness(.65); }
.uia-cp-grid { position: absolute; inset: 0; display: grid; grid-template-columns: repeat(2, 32px); grid-auto-rows: 32px; pointer-events: auto; }
.uia-cp-adv { grid-template-columns: repeat(8, 32px); gap: 2px; padding: 4px; overflow: auto; }
.uia-cp-cell { width: 32px; height: 32px; background: center / 32px 32px no-repeat; cursor: pointer; box-sizing: border-box; }
.uia-cp-cell:hover:not(.uia-cp-empty) { outline: 1px solid rgba(110, 255, 140, .85); outline-offset: -1px; }
.uia-cp-cell[data-selected="1"] { outline: 1px solid #ffe070; outline-offset: -1px; }
.uia-cp-cell.uia-cp-empty { cursor: default; }
.uia-conds { display: flex; gap: 2px; overflow: hidden !important; pointer-events: auto; }
.uia-cond { flex: none; width: 22px; height: 22px; background: center / 100% 100% no-repeat; }
.uia-panel-body { position: absolute; overflow: auto; pointer-events: auto; color: #fff; font: 11px "Franklin Gothic Medium", "Arial Narrow", Arial, sans-serif; text-shadow: 0 0 2px #000; }
.uia-panel-body:has(> .mxo-cp.cbar) { overflow: visible; }
.uia-artbtn .uia-text { position: absolute; justify-content: center; align-items: center; }
.uia-w.uia-tip { pointer-events: auto; }
.uia-notext > .uia-text { display: none; }
.uia-prompt { position: absolute; left: 3px; top: 3px; pointer-events: none; z-index: 1; }
.uia-popup-btns { position: absolute; right: 8px; bottom: 4px; pointer-events: auto; }
.uia-listitem { position: relative !important; transform: none !important; display: block; }
.uia-fx-pulse { animation: uia-fx-pulse 1s ease-in-out infinite; box-shadow: 0 0 6px 2px rgba(80, 255, 120, .8); border-radius: 4px; }
@keyframes uia-fx-pulse { 50% { box-shadow: 0 0 1px 0 rgba(80, 255, 120, .1); } }
.uia-options { padding: 2px 4px; background: rgba(0, 0, 0, .55); min-height: 100%; }
/* The options window (Tabs.uia, O) hosts the graphics panel, and Tabs sits where the floating gear button is. */
body:has(.mxo-hud-uia) > .mxo-gfx-btn { display: none; }
/* PARITY-GAPS #19: the corner is the lag meter's and the Options tab's; these open from the Options window. */
body:has(.mxo-hud-uia) > :is(.mxo-readability-launch, .mxo-hotbar-launch, .hud-layout-launch) { display: none !important; }
.mxo-hud-uia .uia-options .mxo-chat-tools { position: static; max-width: none; }
.uia-opt { display: flex; align-items: center; gap: 6px; margin: 3px 0; cursor: pointer; }
.uia-opt input { accent-color: #40c040; margin: 0; }
.uia-opt-head { margin: 8px 0 3px; border-bottom: 1px solid rgba(64, 255, 64, .25); }
.uia-opt-row { display: flex; gap: 4px; margin: 6px 0; }
.uia-opt-gfx .mxo-gfx { font-size: 11px; }
.uia-optmenu-list { padding: 0; overflow: hidden !important; }
.uia-optmenu-row { height: 22px; box-sizing: border-box; padding: 0 6px; }
.uia-optmenu-disabled { cursor: default; opacity: .75; }
.uia-optmenu-disabled:hover { background: none; }
.uia-chatmenu-list { overflow-y: auto !important; }
.uia-chatmenu-more { flex: none; width: 10px; height: 10px; display: inline-flex; align-items: center; justify-content: center; font-size: 9px; color: #9cf; }
.uia-chat-divider { pointer-events: auto !important; cursor: ns-resize; z-index: 2; }
`;

export type { Rect };

/**
 * The compass ring drawn into a canvas child of Compass_BG (the widget's own background cleared): `draw(angle)` paints
 * the ring's texels rotated about the centre. Null when the widget or its art isn't there (the CSS rotate stays).
 */
function compassRing(view: UiaView, art: UiArt): { draw(angle: number): void } | null {
  const n = view.node('Compass_BG');
  const im = n?.w.images.find((i) => i.state === 0 && i.rid);
  const tex = im && art.get(im.rid);
  if (!n || !im || !tex || typeof document === 'undefined') return null;
  const W = n.w.w, H = n.w.h, k = 2; // twice the design size: crisp at the usual HUD scales
  const cv = document.createElement('canvas');
  cv.className = 'uia-piece uia-compass-ring';
  cv.width = W * k; cv.height = H * k;
  Object.assign(cv.style, { left: '0', top: '0', width: W + 'px', height: H + 'px' });
  const g = cv.getContext('2d');
  if (!g) return null;
  n.el.style.backgroundImage = 'none';
  n.el.prepend(cv);
  return {
    draw(angle: number) {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, cv.width, cv.height);
      g.setTransform(k, 0, 0, k, (W * k) / 2, (H * k) / 2);
      g.rotate(angle);
      g.drawImage(tex.canvas, im.src.x, im.src.y, im.src.w, im.src.h, -W / 2, -H / 2, W, H);
    },
  };
}
