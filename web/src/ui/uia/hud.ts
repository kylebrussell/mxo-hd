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
import { parseUia, UIA_SNAP, UIA_FONT, type UiaLayout, type UiaWidget } from '../../formats/uia';
import * as G from '../../net/game';
import { hexAttrUint } from '../../net/attrs';
import { h } from '../dom';
import { worldToPage } from '../install/atlas';
import { parseColormap, cssColor, COLORMAP_PATH, type ColorEntry } from '../install/colormap';
import { parseSta, STA } from '../install/sta';
import type { HudCore, WindowName } from '../core';
import type { HudView, HudSkin, PanelOptions } from '../css';
import { hudPrefs, uiScale, onUiScaleChange, CHAT_STREAMS, type WindowPos } from '../prefs';
import { levelProgress, MAX_LEVEL } from '../social';
import { UiArt, spriteStyle, openUiArtCache, type Rect } from './art';
import { UiFonts, BitmapText, redrawAllText, FONT_CSS } from './font';
import { UIA_CSS, renderUia, layoutTextures, richText, UiaView, type UiaCtx } from './render';
import { SettingsPanel } from '../../render/settings-panel';

/** The layouts the HUD uses: rezmap rids (resource/interface/GUI/layouts/800x600/<name>.uia) and the root each must have. */
export const HUD_LAYOUTS = {
  player: { rid: 0x280000b1, file: 'Player', root: 'Player_Window', required: true },
  target: { rid: 0x280000b3, file: 'Target', root: 'Target_Window', required: true },
  toolbar: { rid: 0x280000b4, file: 'ToolBar', root: 'ToolBar_Background', required: true },
  chat: { rid: 0x0200008c, file: 'Chat_Text', root: 'Chat_Window_Main', required: true },
  chatToolbar: { rid: 0x0200008a, file: 'Chat_Toolbar', root: 'ChatTBar_Chat_Bkgd', required: false },
  buddy: { rid: 0x0200008b, file: 'Chat_BuddyList', root: 'Chat_Window_BuddyList', required: false },
  streams: { rid: 0x5a00000b, file: 'Chat_Streams', root: 'Chat_Base', required: false },
  streamItem: { rid: 0x5a00000c, file: 'ChatStreamListItem', root: 'Window', required: false },
  casting: { rid: 0x5a00000f, file: 'Casting', root: 'Casting_BG', required: false },
  inventory: { rid: 0x02000003, file: 'Inventory', root: 'Inventory_Base', required: false },
  missionSelect: { rid: 0x02000008, file: 'MissionSelection', root: 'Msn_Base', required: false },
  missionStatus: { rid: 0x02000009, file: 'MissionStatus', root: 'Msn_Base', required: false },
  team: { rid: 0x60000039, file: 'MiniGroup', root: 'MiniObj_Frame', required: false },
  crew: { rid: 0x02000004, file: 'Crew', root: 'Crew_Base', required: false },
  map: { rid: 0x02000028, file: 'Map', root: 'Map_Base', required: false },
  statusCommon: { rid: 0xb2001648, file: 'Status_Common', root: 'CUIWindow-frame', required: false },
  statusBase: { rid: 0xb2001649, file: 'Status_Base', root: 'Status_MainWnd', required: false },
  abilities: { rid: 0xb2000041, file: 'InGame_Abilities', root: 'Frame', required: false },
  compass: { rid: 0x02000071, file: 'Compass', root: 'Compass_ButtonHide', required: false },
  tabs: { rid: 0x280000b2, file: 'Tabs', root: 'Tab_Parent', required: false },
  lag: { rid: 0x28001238, file: 'LagMeter', root: 'CUIWindow-0', required: false },
} as const;
export type HudLayoutKey = keyof typeof HUD_LAYOUTS;

export interface HudLayouts {
  layouts: Partial<Record<HudLayoutKey, UiaLayout>>;
  errors: string[];
  art: UiArt;
  fonts?: UiFonts;
  colors: Map<string, ColorEntry>;
  strings: Map<number, string>;
  timings: Record<string, number>;
}

/** Reads, decodes and checks the HUD's layouts, preloads their art and the bitmap fonts. Throws if a required layout is unusable. */
export async function loadHudLayouts(store: AssetStore): Promise<HudLayouts> {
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
  const tLayouts = performance.now() - t0;
  let colors = new Map<string, ColorEntry>();
  const [colorBytes, staBytes, cache] = await Promise.all([store.readPath(COLORMAP_PATH).catch((e: Error) => e), store.read(STA.client), openUiArtCache(store)]);
  if (colorBytes instanceof Error) errors.push('colormap.xml: ' + colorBytes.message);
  else try { colors = parseColormap(new TextDecoder().decode(colorBytes)); } catch (e) { errors.push('colormap.xml: ' + (e as Error).message); }
  const strings = parseSta(staBytes);
  const t1 = performance.now();
  const art = new UiArt(store, cache);
  await art.preload(Object.values(layouts).flatMap((l) => layoutTextures(l!)));
  if (art.failed.size) errors.push(`${art.failed.size} UI textures unavailable: ${[...art.failed].map((r) => r.toString(16)).join(', ')}`);
  const tArt = performance.now() - t1;
  const fonts = await UiFonts.load(store, art);
  if (!fonts) errors.push('bitmap fonts unavailable (system font used)');
  return {
    layouts, errors, art, fonts, colors, strings,
    timings: { layouts: Math.round(tLayouts), art: Math.round(tArt), fonts: Math.round(performance.now() - t1 - tArt), total: Math.round(performance.now() - t0), cacheHits: art.cacheHits, cacheMisses: art.cacheMisses },
  };
}

let cssInjected = false;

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
}

/** The SnapTo value for a point on the screen, by thirds (left/centre/right × top/middle/bottom). */
export function snapForPoint(x: number, y: number, sw: number, sh: number): number {
  const hc = x < sw / 3 ? 0 : x > (2 * sw) / 3 ? 2 : 1, vc = y < sh / 3 ? 0 : y > (2 * sh) / 3 ? 2 : 1;
  return [[9, 7, 10], [5, 13, 6], [11, 8, 12]][vc][hc];
}
/** Screen position (design px of the zoomed HUD) of a design-space point kept relative to a SnapTo point. */
export function anchorPoint(snap: number, x: number, y: number, sw: number, sh: number): { x: number; y: number } {
  const a = UIA_SNAP[snap] ?? UIA_SNAP[0];
  return {
    x: a.h === 'r' ? sw - (800 - x) : a.h === 'c' ? sw / 2 + (x - 400) : x,
    y: a.v === 'b' ? sh - (600 - y) : a.v === 'm' ? sh / 2 + (y - 300) : y,
  };
}
/** The inverse of anchorPoint: the design-space point that lands at screen (x, y) for a SnapTo value. */
export function designPoint(snap: number, x: number, y: number, sw: number, sh: number): { x: number; y: number } {
  const a = UIA_SNAP[snap] ?? UIA_SNAP[0];
  return {
    x: a.h === 'r' ? x - sw + 800 : a.h === 'c' ? x - sw / 2 + 400 : x,
    y: a.v === 'b' ? y - sh + 600 : a.v === 'm' ? y - sh / 2 + 300 : y,
  };
}

interface UiaHudView extends HudView {
  openWindows(): string[];
  restoreWindows(ids: string[]): void;
  barAbility(i: number): number | undefined;
  hotbar: UiaHotbar;
  close(keepArt: boolean): void;
}

/** [world8 hotbar] The tool bar's panes for the input layer's Bar 1-10 / next / previous / row-2 slot actions. */
export interface UiaHotbar { readonly pane: number; setPane(n: number): void; step(d: number): void; cast(row: 0 | 1, i: number): void }

/**
 * Mounts the .uia HUD. Switching the bitmap fonts on or off rebuilds it in place (panels from other modules and the
 * open windows survive).
 */
export function mountUiaHud(root: HTMLElement, core: HudCore, L: HudLayouts): HudView & { barAbility(i: number): number | undefined; hotbar: UiaHotbar } {
  const prefs = hudPrefs();
  const panels = new Map<string, { el: HTMLElement; opts: PanelOptions }>();
  let fontsOn = prefs.prefs.bitmapFonts, secondOn = prefs.prefs.secondHotbar;
  let inner = buildUiaHud(root, core, L);
  const off = prefs.subscribe((p) => {
    if (p.bitmapFonts === fontsOn && p.secondHotbar === secondOn) return;
    fontsOn = p.bitmapFonts; secondOn = p.secondHotbar;
    const open = inner.openWindows();
    for (const id of panels.keys()) inner.removePanel(id);
    inner.close(true);
    inner = buildUiaHud(root, core, L);
    for (const [id, pn] of panels) inner.addPanel(id, pn.el, pn.opts);
    inner.restoreWindows(open);
  });
  return {
    kind: 'uia',
    toggle: (w, o) => inner.toggle(w, o),
    focusChat: () => inner.focusChat(),
    get skin() { return inner.skin; },
    addPanel(id, el, o) { panels.set(id, { el, opts: o }); inner.addPanel(id, el, o); },
    removePanel(id) { panels.delete(id); inner.removePanel(id); },
    barAbility: (i) => inner.barAbility(i),
    hotbar: { get pane() { return inner.hotbar.pane; }, setPane: (n) => inner.hotbar.setPane(n), step: (d) => inner.hotbar.step(d), cast: (r, i) => inner.hotbar.cast(r, i) },
    destroy() { off(); inner.close(false); },
  };
}

function buildUiaHud(root: HTMLElement, core: HudCore, L: HudLayouts): UiaHudView {
  if (!cssInjected) { document.head.append(h('style', {}, UIA_CSS + FONT_CSS + HUD_UIA_CSS)); cssInjected = true; }
  const prefs = hudPrefs();
  const { state, data, send, named, game } = core;
  root.innerHTML = '';
  root.classList.add('mxo-hud', 'mxo-hud-uia');
  const screen = h('div', { class: 'uia-screen' });
  root.append(screen);
  const fonts = prefs.prefs.bitmapFonts ? L.fonts : undefined;
  const ctx: UiaCtx = {
    art: L.art,
    fonts,
    str: (id) => L.strings.get(id >>> 0),
    color: (name) => { const c = L.colors.get(name.toLowerCase()); return c ? cssColor(c.argb) : undefined; },
  };
  const color = (name: string, fallback = '#fff') => ctx.color(name) ?? fallback;
  /** RRGGBB of a CSS colour (for {c:…} markup). */
  const hex6 = (c: string) => { const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c); return m ? [m[1], m[2], m[3]].map((v) => (+v).toString(16).padStart(2, '0')).join('') : c.replace('#', '').slice(0, 6); };
  const placed = new Map<string, Placed>();
  const cleanups: (() => void)[] = [];

  // ================================================================ text helpers (bitmap font, else system font)
  /** An inline text in the client's font (auto width). */
  function txt(text: string, col = '#fff', font = 0): HTMLElement {
    if (!fonts) return h('span', { style: { color: col } }, text);
    const el = h('span', { class: 'uia-bspan' });
    new BitmapText(fonts, el, { font, color: col, hAlign: 1, vAlign: 5 }, 'auto').set(text);
    return el;
  }
  /** A block of text that wraps to its container's width. */
  const line = (text: string, cls = '', style: Record<string, string> = {}) => {
    if (!fonts) return h('div', { class: 'uia-line ' + cls, style }, ...richText(text));
    const el = h('div', { class: 'uia-line uia-bblock ' + cls });
    new BitmapText(fonts, el, { font: 0, color: style.color || '#fff', hAlign: 1, vAlign: 5, pad: 3 }, { wrapWidth: 0 }).set(text);
    return el;
  };

  // ================================================================ placement
  const scr = () => { const s = uiScale(); return { w: innerWidth / s, h: innerHeight / s, s }; };
  /** Offset of a grown window: it grows away from the point it snaps to (a bottom-left chat grows up and right). */
  const growAdj = (p: Placed) => {
    const a = UIA_SNAP[p.snap] ?? UIA_SNAP[0], g = p.grow ?? { w: 0, h: 0 };
    return { x: a.h === 'r' ? g.w : a.h === 'c' ? g.w / 2 : 0, y: a.v === 'b' ? g.h : a.v === 'm' ? g.h / 2 : 0 };
  };
  function placeOne(p: Placed) {
    const { w: sw, h: sh, s } = scr();
    const b = p.view.box;
    let { x, y } = p.follow
      ? (() => { const q = placed.get(p.follow!.id); return q ? { x: q.at.x + p.follow!.dx, y: q.at.y + p.follow!.dy } : { x: b.x, y: b.y }; })()
      : anchorPoint(p.snap, p.design.x, p.design.y, sw, sh);
    if (!p.follow) { const g = growAdj(p); x -= g.x; y -= g.y; }
    // Keep a grip of every window on the screen.
    if (!p.follow) { x = Math.max(Math.min(x, sw - 24), 24 - b.w); y = Math.max(Math.min(y, sh - 16), 0); }
    // Whole device pixels, so the art and text stay crisp.
    const k = s * (devicePixelRatio || 1);
    p.at = { x: Math.round(x * k) / k, y: Math.round(y * k) / k };
    p.view.el.style.transform = `translate(${p.at.x}px, ${p.at.y}px)`;
    for (const q of placed.values()) if (q.follow?.id === p.key) placeOne(q);
  }
  const placeAll = () => { for (const p of placed.values()) if (!p.follow) placeOne(p); };
  cleanups.push(onUiScaleChange(() => { placeAll(); redrawAllText(); }));

  function mount(key: HudLayoutKey, roots: string[] | undefined, visible = true, id: string = key, movable = true): UiaView | undefined {
    const l = L.layouts[key];
    if (!l) return undefined;
    const view = renderUia(l, ctx, id, roots);
    screen.append(view.el);
    const first = roots ? l.roots.find((r) => r.name.toLowerCase() === roots[0].toLowerCase()) : l.roots[0];
    const home = { snap: first?.snapTL ?? 0, x: view.box.x, y: view.box.y, w: view.box.w, h: view.box.h };
    const saved = prefs.prefs.windows[id];
    const p: Placed = { key: id, view, visible, snap: saved?.snap ?? home.snap, design: saved ? { x: saved.x, y: saved.y } : { x: home.x, y: home.y }, home, at: { x: 0, y: 0 }, saveId: movable ? id : undefined };
    placed.set(id, p);
    view.el.classList.toggle('uia-hidden', !visible);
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
        p.snap = snapForPoint(p.at.x + b.w / 2, p.at.y + b.h / 2, sw, sh);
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
    for (const p of placed.values()) { p.snap = p.home.snap; p.design = { x: p.home.x, y: p.home.y }; }
    placeAll();
  }

  const setVisible = (id: string, v: boolean) => { const p = placed.get(id); if (!p) return; p.visible = v; p.view.el.classList.toggle('uia-hidden', !v); if (v) { screen.append(p.view.el); placeOne(p); } };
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

  // ================================================================ vitals (Player.uia)
  const player = mount('player', ['Player_Window'])!;
  player.show('Player_PVP_Flag', false);
  // The numbers over the bars show while the pointer is over the window (retail shows the bars alone).
  player.node('Player_Window')!.el.classList.add('uia-hovernums');
  const respawn = artButton('Respawn', () => send.respawn());
  respawn.classList.add('uia-respawn');
  player.node('Player_Window')!.el.append(respawn);
  /** The client's two-part bars: the filled half grows to the value over the bar's whole width, the empty half fills the rest. */
  function split(view: UiaView, filled: string, empty: string, frac: number) {
    const f = view.node(filled), e = view.node(empty);
    if (!f || !e) return;
    const x0 = f.w.x, total = e.w.x + e.w.w - f.w.x;
    const fw = Math.round(total * Math.max(0, Math.min(1, frac)));
    view.rect(filled, { w: fw });
    view.rect(empty, { x: x0 + fw, w: total - fw });
    const fi = f.w.images[0], ei = e.w.images[0], ft = fi && L.art.get(fi.rid), et = ei && L.art.get(ei.rid);
    if (ft) { const st = spriteStyle(ft, { ...fi.src, w: fw || 1 }, fw || 1, f.w.h); f.el.style.backgroundSize = st.size; f.el.style.backgroundPosition = st.position; }
    if (et) { const st = spriteStyle(et, { ...ei.src, x: ei.src.x + ei.src.w - (total - fw), w: total - fw || 1 }, total - fw || 1, e.w.h); e.el.style.backgroundSize = st.size; e.el.style.backgroundPosition = st.position; }
  }
  function renderVitals() {
    const s = state.self;
    player.text('Player_Label_Name', s.name || '—');
    player.text('Player_Label_Level', s.level ? String(s.level) : '');
    split(player, 'Player_Image_Health_Filled', 'Player_Image_Health_Empty', s.maxHealth ? s.health / s.maxHealth : 0);
    split(player, 'Player_Image_InnerStrength', 'Player_Image_InnerStrength_Committed', s.isMax ? s.is / s.isMax : 0);
    player.text('Player_Label_Health', s.maxHealth ? `${s.health} / ${s.maxHealth}` : '');
    player.text('Player_Label_InnerStrength', s.isMax ? `${s.is} / ${s.isMax}` : '');
    // Experience: the ten pips count tenths of the level (PlayerProgression.cs thresholds), the thin bar fills within one.
    const frac = s.level ? levelProgress(state.exp, s.level) : 0;
    const pips = s.level >= MAX_LEVEL ? 10 : Math.floor(frac * 10);
    for (let i = 1; i <= 10; i++) player.show('Exp_' + i, i <= pips);
    player.progress('Player_Progress_Experience', s.level >= MAX_LEVEL ? 1 : frac * 10 - pips);
    const hp = player.node('Player_Window')!.el;
    hp.title = `Health ${s.health} / ${s.maxHealth} · Inner Strength ${s.is} / ${s.isMax} · Info ${state.info.toLocaleString()} · Exp ${state.exp.toLocaleString()} (${Math.round(frac * 100)}% of level ${s.level || '?'})`;
    respawn.classList.toggle('uia-hidden', !(s.isDead || (s.maxHealth > 0 && !s.health)));
  }

  // ================================================================ target (Target.uia) and the nearby list
  const CHEVRONS = ['chevron01_weakling', 'chevron02_tough', 'chevron03_boss'];
  const target = mount('target', ['Target_Window', ...CHEVRONS])!;
  const nearbyEl = h('div', { class: 'uia-nearby' });
  target.node('Target_Window')!.el.append(nearbyEl);
  let nearbyKey = '';
  function renderTarget() {
    const en = state.target != null ? state.entities.get(state.target) : undefined;
    const f = game.position();
    target.text('Target_Label_Name', en ? en.name : 'No target', en ? color(en.kind === 'npc' ? 'Text_Chat_System_Combat_Dmg_Other' : 'Text_Normal') : color('Text_Disabled'));
    target.text('Target_Label_Level', en?.level != null ? String(en.level) : '');
    target.progress('Target_Progress_Health', en?.maxHealth ? (en.health ?? 0) / en.maxHealth : 0);
    // NPCRank (view attribute; the server sends 1 for mobs, retail 1–3): one, two or three chevrons.
    const rank = en?.kind === 'npc' ? hexAttrUint(en.attrs.NPCRank) ?? 0 : 0;
    CHEVRONS.forEach((c, i) => target.show(c, i < rank));
    const tw = target.node('Target_Window')!.el;
    tw.title = en ? `${en.kind} · view ${en.view} · goid ${en.goid}${rank ? ` · rank ${rank}` : ''}${en.maxHealth ? ` · health ${en.health} / ${en.maxHealth}` : ''}${f && en.pos ? ` · ${(Math.hypot(en.pos[0] - f[0], en.pos[2] - f[2]) / 100).toFixed(1)} m` : ''}` : 'Tab: next target';
    const list = core.nearby().slice(0, 12);
    const key = list.map((e) => `${e.view}:${e.name}:${Number.isFinite(e.d) ? e.d.toFixed(0) : ''}`).join('|') + '#' + state.target;
    if (key === nearbyKey) return;
    nearbyKey = key;
    nearbyEl.replaceChildren(...list.map((e) => h('div', { class: 'uia-row' + (e.view === state.target ? ' sel' : ''), onclick: () => send.target(e.view) },
      txt(e.name, e.kind === 'npc' ? color('Text_Chat_System_Combat_Dmg_Other', '#f97') : e.kind === 'player' ? color('Text_Chat_Team', '#8cf') : color('Text_Disabled'), 1),
      txt(Number.isFinite(e.d) ? e.d.toFixed(0) + ' m' : '', color('Text_Disabled'), 1))));
  }

  // ================================================================ ability bar (ToolBar.uia, both rows) and cast bar (Casting.uia)
  const toolbar = mount('toolbar', ['ToolBar_Background'])!;
  const second = prefs.prefs.secondHotbar;
  toolbar.show('Image_ToolBar_alt', second);
  for (let i = 1; i <= 10; i++) { toolbar.show('Image_Number_Red' + i, false); toolbar.show('Image_Number_Red' + i + '_alt', false); }
  // Toolbar_EmptySlot_REF is the editor's reference copy of an empty slot (off the bar, at 238,180).
  for (const n of ['Toolbar_SpecMoveHit', 'Toolbar_SpecMoveFail', 'Toolbar_EmptySlot_REF']) toolbar.show(n, false);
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
  const casting = mount('casting', ['Casting_BG'], false);
  function renderRow(row: 0 | 1) {
    const sfx = row ? '_alt' : '';
    const now = performance.now();
    toolbar.text('Text_ToolBar_Pane' + sfx, String(((pane + row) % PANES) + 1));
    for (let i = 1; i <= 10; i++) {
      const a = barAt(row, i - 1);
      const n = a ? named('ability', a[1].id) : undefined;
      toolbar.icon('Image_Icon' + i + sfx, n?.icon);
      toolbar.show(row ? `Image_IconStatic_${i}_alt` : 'Image_IconStatic_' + i, !a);
      const btn = toolbar.node('Button_Item' + i + sfx);
      if (btn) {
        btn.el.title = n ? `${n.name} (level ${a![1].level})${n.description ? '\n' + n.description : ''}` : '';
        const cd = a ? state.cooldowns.get(a[1].id) : undefined;
        const left = cd ? (cd.until - now) / 1000 : 0;
        toolbar.text('Button_Item' + i + sfx, left > 0 ? left.toFixed(0) : '', '#ffd');
        btn.el.classList.toggle('uia-cooldown', left > 0);
      }
    }
  }
  function renderBar() {
    const now = performance.now();
    renderRow(0);
    if (second) renderRow(1);
    if (casting) {
      const c = state.casting;
      const on = !!c && now - c.at < c.seconds * 1000;
      setVisible('casting', on);
      if (c && on) {
        casting.progress('Casting_Bar', (now - c.at) / (c.seconds * 1000));
        casting.text('Casting_Text', `${named('ability', c.id).name} ${((c.seconds * 1000 - (now - c.at)) / 1000).toFixed(1)} s`);
      }
    }
  }

  // ================================================================ chat (Chat_Text.uia, Chat_Toolbar.uia, Chat_BuddyList.uia, Chat_Streams.uia)
  const chat = mount('chat', ['Chat_Window_Main'])!;
  const chatTb = mount('chatToolbar', undefined, false, 'chatToolbar', false);
  for (const n of ['Chat_Text_Button_Skip', 'Chat_AOL_Icon', 'Chat_Popup_BG']) chat.show(n, false);
  const CH_STYLE: Record<string, string> = {
    area: 'Text_Chat_Area', team: 'Text_Chat_Team', crew: 'Text_Chat_Crew', faction: 'Text_Chat_Faction', tell: 'Text_Chat_Directed_Matrix',
    system: 'Text_Chat_System', broadcast: 'Text_Chat_System_Important', modal: 'Text_Chat_System_Important', self: 'Text_Chat_Self', ability: 'Text_Chat_System_Ability',
  };
  /** Chat stream of a line's channel (Chat_Streams.uia rows). */
  const streamOf = (ch: string) => (ch === 'modal' ? 'broadcast' : ch === 'self' ? 'system' : CHAT_STREAMS.some((s) => s.id === ch) ? ch : 'system');
  let sendChannel = 'area';
  const sysList = chat.content('Chat_SystemList_Anchor', 'uia-chatlines')!;
  const textList = chat.content('Chat_List_Anchor', 'uia-chatlines')!;
  // The lists stop short of their sliders (the layout puts each slider just right of its list).
  chat.bindScroll('Chat_Slider_System', sysList);
  chat.bindScroll('Chat_Slider_Text', textList);
  let shown = 0;
  const MAX_LINES = 150;
  const minimize = (v: boolean) => { setVisible('chat', !v); if (chatTb) setVisible('chatToolbar', v); if (!v) chatTb?.node('ChatToolbar_FXChat')?.el.classList.remove('uia-fx-pulse'); };
  chat.onClick('Chat_Button_Minimize', () => minimize(true));
  chat.onClick('Chat_Text_Button_Chat', () => minimize(true));
  chat.onClick('Chat_Text_Button_Community', () => toggleBuddy());
  chat.onClick('ChatOptions_SubMenu', () => toggleStreams());
  chatTb?.onClick('ChatTBar_Btn_Chat', () => { minimize(false); input.focus(); });
  chatTb?.onClick('ChatTBar_Btn_Comm', () => toggleBuddy());
  const inputNode = chat.node('Chat_Text_Input')!;
  const input = inputNode.input!;
  const prompt = h('span', { class: 'uia-prompt' });
  inputNode.el.prepend(prompt);
  input.title = 'Enter: chat · ?command · /t Name text · /team, /crew, /faction, /area: switch channel';
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); const v = input.value; input.value = ''; submit(v); input.blur(); }
    else if (e.key === 'Escape') input.blur();
  });
  function submit(v: string) {
    const ch = /^\/(team|crew|faction|say|area)\s*$/i.exec(v.trim());
    if (ch) { sendChannel = ch[1].toLowerCase() === 'say' ? 'area' : ch[1].toLowerCase(); renderChatTitle(); return; }
    core.submitChat(v, sendChannel);
  }
  let promptText = '';
  function renderChatTitle() {
    const name = sendChannel[0].toUpperCase() + sendChannel.slice(1);
    const g = color(CH_STYLE[sendChannel] ?? 'Text_Chat_Area', '#40ff40');
    const hex = hex6(g);
    const inv = state.invites[0];
    chat.text('Chat_Text_Title', inv ? `${inv.inviter} invites you to ${inv.team || 'a team'}` : `System / {c:${hex}}${name}{/c}`);
    if (promptText !== name) {
      promptText = name;
      prompt.replaceChildren(txt(name + '>', g));
      requestAnimationFrame(() => { input.style.paddingLeft = (prompt.offsetWidth + 4) + 'px'; });
    }
  }
  /** Team invites and broadcasts use the window's popup (Chat_Popup_BG). */
  let popupUntil = 0;
  const popupText = chat.node('Chat_Popup_Text');
  const popupBtns = h('div', { class: 'uia-popup-btns' });
  chat.node('Chat_Popup_BG')?.el.append(popupBtns);
  function renderPopup() {
    const inv = state.invites[0];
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
    const streams = prefs.prefs.chatStreams;
    const stickS = sysList.scrollTop + sysList.clientHeight >= sysList.scrollHeight - 4;
    const stickT = textList.scrollTop + textList.clientHeight >= textList.scrollHeight - 4;
    let fresh = 0;
    for (; shown < state.chat.length; shown++) {
      const { line: l, at } = state.chat[shown];
      const st = streams[streamOf(l.channel)] ?? { on: true, panel: 'system' as const };
      if (!st.on) continue;
      const time = new Date(Date.now() - (performance.now() - at)).toTimeString().slice(0, 5);
      const text = l.stringId ? core.clientString(l.stringId, l.text) : l.text;
      const who = l.kind === 'player' ? `[${l.channel}] ${l.from}: ` : '';
      const c = color(CH_STYLE[l.channel] ?? 'Text_Chat_System');
      const list = st.panel === 'system' ? sysList : textList;
      const dis = hex6(color('Text_Disabled', '#888'));
      list.append(line(`{c:${dis}}${time}{/c} ${who}${text}`, '', { color: c }));
      while (list.childElementCount > MAX_LINES) list.firstElementChild!.remove();
      fresh++;
      if (l.channel === 'broadcast' || l.channel === 'modal') { chat.text('Chat_Popup_Text', text); popupUntil = performance.now() + 6000; }
    }
    if (stickS) sysList.scrollTop = sysList.scrollHeight;
    if (stickT) textList.scrollTop = textList.scrollHeight;
    // The minimised chat's FX widget pulses while lines arrive unseen.
    if (fresh && !isVisible('chat')) chatTb?.node('ChatToolbar_FXChat')?.el.classList.add('uia-fx-pulse');
    renderPopup();
  }
  const rebuildChat = () => { sysList.innerHTML = ''; textList.innerHTML = ''; shown = 0; renderChat(); };

  // Resizing (Chat_Window_Main is "Resz"; CUIButton-0 is its RzBR grip): children follow their SnapTo corners.
  function sizeChat(w: number, hh: number, save: boolean) {
    const W = Math.round(Math.max(200, Math.min(900, w))), H = Math.round(Math.max(150, Math.min(700, hh)));
    chat.resize('Chat_Window_Main', W, H);
    const p = placed.get('chat')!;
    p.view.box.w = W; p.view.box.h = H;
    chat.el.style.width = W + 'px'; chat.el.style.height = H + 'px';
    p.grow = { w: W - p.home.w, h: H - p.home.h };
    placeOne(p);
    if (save) prefs.set({ chatSize: { w: W, h: H } });
  }
  const grip = chat.node('CUIButton-0');
  if (grip) grip.el.addEventListener('pointerdown', (e) => {
    e.preventDefault(); e.stopPropagation();
    const s = uiScale();
    const n = chat.node('Chat_Window_Main')!;
    const w0 = n.cur.w, h0 = n.cur.h, m0 = { x: e.clientX, y: e.clientY };
    const move = (m: PointerEvent) => sizeChat(w0 + (m.clientX - m0.x) / s, h0 - (m.clientY - m0.y) / s, false);
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); const c = chat.node('Chat_Window_Main')!.cur; prefs.set({ chatSize: { w: c.w, h: c.h } }); };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  });
  if (prefs.prefs.chatSize) sizeChat(prefs.prefs.chatSize.w, prefs.prefs.chatSize.h, false);

  // ---------------------------------------------------------------- buddy list (Chat_BuddyList.uia; 80 d6 / 80 da, 80 d7 / de / df / db)
  const buddy = mount('buddy', ['Chat_Window_BuddyList'], false);
  const buddyInput = h('input', { class: 'uia-input uia-invite', placeholder: 'add a buddy…', maxLength: 32 }) as HTMLInputElement;
  buddyInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && buddyInput.value.trim()) { send.addBuddy(buddyInput.value.trim()); buddyInput.value = ''; } });
  if (buddy) buddy.onClick('Chat_Button_BuddyListMinimize', () => toggleBuddy(false));
  function toggleBuddy(open?: boolean) { if (!buddy) return; setVisible('buddy', open ?? !isVisible('buddy')); renderBuddy(); }
  let buddyKey = '';
  function renderBuddy() {
    if (!buddy || !isVisible('buddy')) return;
    const list = buddy.content('Chat_Tree_BuddyList', 'uia-list')!;
    if (!list.classList.contains('uia-noscrollbar')) buddy.bindScroll('Chat_Slider_BuddyList', list);
    let rows = list.querySelector(':scope > .uia-rows') as HTMLElement | null;
    if (!rows) { rows = h('div', { class: 'uia-rows' }); list.append(rows, buddyInput); }
    const key = [...state.buddies].map(([k, v]) => k + v.online).join('|');
    if (key === buddyKey && rows.childElementCount) return;
    buddyKey = key;
    const all = [...state.buddies].sort((a, b) => Number(b[1].online) - Number(a[1].online) || a[0].localeCompare(b[0]));
    rows.replaceChildren(...(all.length ? all.map(([handle, b]) => h('div', { class: 'uia-row', title: b.online ? 'online · double-click: tell' : 'offline', ondblclick: () => { minimize(false); input.value = `/t ${handle} `; input.focus(); } },
      txt(handle, b.online ? color('Text_Chat_Team', '#8cf') : color('Text_Disabled', '#888')),
      h('span', { class: 'uia-x', title: 'remove', onclick: (e: MouseEvent) => { e.stopPropagation(); send.removeBuddy(handle); } }, '×'))) : [line('No buddies yet.', '', { color: color('Text_Disabled') })]));
  }

  // ---------------------------------------------------------------- chat streams (Chat_Streams.uia, rows from ChatStreamListItem.uia)
  const streams = mount('streams', ['Chat_Base'], false);
  let draft = { ...prefs.prefs.chatStreams };
  function toggleStreams(open?: boolean) { if (!streams) return; const v = open ?? !isVisible('streams'); draft = { ...prefs.prefs.chatStreams }; setVisible('streams', v); if (v) renderStreams(); }
  if (streams) {
    streams.text('Chat_Label_Name', 'Chat Streams');
    streams.onClick('Chat_Button_Close', () => toggleStreams(false));
    streams.onClick('Chat_Button_Accept', () => { prefs.set({ chatStreams: draft }); toggleStreams(false); rebuildChat(); });
    streams.onClick('Chat_Button_Default', () => { draft = Object.fromEntries(CHAT_STREAMS.map((s) => [s.id, { on: true, panel: s.panel }])); renderStreams(); });
  }
  function renderStreams() {
    if (!streams || !isVisible('streams') || !L.layouts.streamItem) return;
    const list = streams.content('Chat_List_Streams', 'uia-list')!;
    if (!list.classList.contains('uia-noscrollbar')) streams.bindScroll('Chat_Slider_Streams', list);
    list.innerHTML = '';
    const member: Record<string, boolean> = { team: !!state.team || !!state.self.teamId, crew: !!state.self.crewId || !!state.crew?.crewId, faction: !!state.self.factionId };
    for (const s of CHAT_STREAMS) {
      const row = renderUia(L.layouts.streamItem, ctx, 'stream-' + s.id);
      row.el.classList.add('uia-listitem');
      const d = draft[s.id];
      row.checked('Check_Subscribe', d.on);
      row.text('Label_Stream', s.name + (s.id in member && !member[s.id] ? ' (none)' : ''), color(s.id in member && !member[s.id] ? 'Text_Disabled' : CH_STYLE[s.id] ?? 'Text_Normal'));
      row.text('Label_Panel', d.panel === 'system' ? 'System' : 'Text');
      row.onClick('Check_Subscribe', () => { draft = { ...draft, [s.id]: { ...d, on: !d.on } }; renderStreams(); });
      row.onClick('Label_Panel', () => { draft = { ...draft, [s.id]: { ...d, panel: d.panel === 'system' ? 'text' : 'system' } }; renderStreams(); });
      list.append(row.el);
    }
  }

  // ================================================================ decorative HUD with buttons: compass, tabs, lag meter
  const compass = mount('compass', ['Compass_ButtonHide'], true, 'compass', false);
  if (compass) {
    compass.onClick('Compass_Button_Character', () => toggle('character'));
    compass.onClick('Compass_Button_Mission', () => toggle('missions'));
    compass.onClick('Compass_ButtonHide', () => {});
    for (const n of ['Compass_PVP_Indicator', 'Compass_Mission_Indicator', 'AccessNode_Meter']) compass.show(n, false);
  }
  function renderCompass() {
    if (!compass) return;
    const bg = compass.node('Compass_BG');
    if (bg) bg.el.style.transform = `rotate(${-game.yaw()}rad)`;
  }
  const tabs = mount('tabs', ['Tab_Parent'], true, 'tabs', false);
  tabs?.onClick('Tab_Button_Options', () => toggleOptions());
  if (tabs) tabs.node('Tab_Button_Options')!.el.title = 'Options (O)';
  const lag = mount('lag', ['CUIWindow-0'], true, 'lag', false);
  function renderLag() {
    if (!lag) return;
    const l = state.latency;
    // Fill: 0 at 0 ms, full at 500 ms; the client's art is a green-to-orange meter.
    lag.progress('Lag', l ? Math.min(1, l.ms / 500) : 0);
    lag.node('CUIWindow-0')!.el.title = l ? `Latency ${l.ms.toFixed(0)} ms (81 4d echo through the proxy)` : 'Latency: measuring…';
  }
  const pingTimer = setInterval(() => send.ping(), 3000);
  send.ping();

  // ================================================================ windows
  const windows: Record<WindowName, { ids: string[]; render: () => void }> = {} as any;
  const closeOn = (view: UiaView | undefined, names: string[], win: WindowName) => { if (view) for (const n of names) view.onClick(n, () => toggle(win, false)); };

  // ---------------------------------------------------------------- inventory (Inventory.uia)
  const inv = mount('inventory', ['Inventory_Base'], false);
  let bag = 0, selSlot: number | null = null;
  const BAG = 16;
  if (inv) {
    closeOn(inv, ['Inventory_Button_Close'], 'inventory');
    for (let b = 1; b <= 6; b++) inv.onClick('Inventory_Option_Bag' + b, () => { bag = b - 1; renderInventory(); });
    inv.onClick('Inventory_Button_Recycle', () => { if (selSlot != null) send.useItem(selSlot); });
    inv.node('Inventory_Button_Recycle')!.el.title = 'Use the selected item (80 c6)';
  }
  function renderInventory() {
    if (!inv || !isVisible('inventory')) return;
    for (let b = 1; b <= 6; b++) inv.checked('Inventory_Option_Bag' + b, b - 1 === bag);
    const grid = inv.content('Inventory_List', 'uia-grid')!;
    grid.innerHTML = '';
    for (let s = bag * BAG; s < (bag + 1) * BAG; s++) {
      const it = state.inventory.get(s);
      const cell = h('div', { class: 'uia-cell' + (selSlot === s ? ' sel' : '') });
      cell.addEventListener('click', () => {
        if (it) selSlot = selSlot === s ? null : s;
        else if (selSlot != null) { send.moveItem(selSlot, s); selSlot = null; }
        renderInventory();
      });
      cell.addEventListener('dblclick', () => { if (it) send.useItem(s); });
      if (it) {
        const n = it.ability ? named('ability', it.ability.id) : named('item', it.goid);
        cell.title = n.name + (n.description ? '\n' + n.description : '');
        if (n.icon) cell.style.backgroundImage = `url("${n.icon}")`;
        else cell.append(h('span', { class: 'uia-celltxt' }, n.name));
        if (it.count > 1) { const c = txt(String(it.count), '#fff', 1); c.classList.add('uia-count'); cell.append(c); }
      }
      grid.append(cell);
    }
    const sel = selSlot != null ? state.inventory.get(selSlot) : undefined;
    const sn = sel ? (sel.ability ? named('ability', sel.ability.id) : named('item', sel.goid)) : undefined;
    inv.text('Inventory_ShortName', sn ? `${sn.name}${sel!.count > 1 ? ' ×' + sel!.count : ''}` : `${state.inventory.size} items`);
    inv.disabled('Inventory_Button_Recycle', !sel);
    // "Information: %U": the client's own label, with its parameter filled.
    inv.textParams('Inventory_Info_Label', state.info.toLocaleString());
  }
  windows.inventory = { ids: ['inventory'], render: renderInventory };

  // ---------------------------------------------------------------- missions (MissionSelection.uia / MissionStatus.uia)
  const msel = mount('missionSelect', ['Msn_Base'], false, 'missionSelect');
  const mstat = mount('missionStatus', ['Msn_Base'], false, 'missionStatus');
  let org = 1;
  for (const v of [msel, mstat]) closeOn(v, ['Msn_Button_Close', 'CUICheck-3'], 'missions');
  if (msel) {
    msel.onClick('Msn_Button_ChangeContact', () => { org = (org % 3) + 1; send.missions(org); });
    msel.onClick('Msn_Button_Download', () => send.acceptMission());
    for (const n of ['Msn_Button_Difficulty_Up', 'Msn_Button_Difficulty_Down', 'Msn_Button_Size_Up', 'Msn_Button_Size_Down']) msel.disabled(n, true);
  }
  let mTab: 'status' | 'objectives' | 'log' = 'objectives';
  if (mstat) {
    mstat.onClick('MissionInfo_Option_Status', () => { mTab = 'status'; renderMissions(); });
    mstat.onClick('MissionInfo_Option_Objectives', () => { mTab = 'objectives'; renderMissions(); });
    mstat.onClick('MissionInfo_Option_Log', () => { mTab = 'log'; renderMissions(); });
    mstat.disabled('MissionInfo_Button_Abort', true);
    mstat.show('MissionInfo_Check_ObjMini', false);
    for (const n of ['MissionInfo_List_Status', 'MissionInfo_List_Log', 'MissionInfo_List_Objectives']) mstat.show(n, false);
  }
  let missionsOpen = false;
  function renderMissions() {
    const active = state.mission;
    if (msel) setVisible('missionSelect', missionsOpen && !active);
    if (mstat) setVisible('missionStatus', missionsOpen && !!active);
    if (!missionsOpen) return;
    if (!active && msel) {
      const o = [...state.offers.values()].reverse()[0];
      msel.text('Msn_Label_ContactName', o ? (data.str(o.nameId) ?? 'Contact ' + o.contact) : `${G.MISSION_ORGS[org]}: ask for missions →`);
      msel.text('Msn_Label_ContactText', o ? `${o.list.length} missions offered${o.done ? '' : '…'}` : 'Use the arrow to ask a contact of the next organisation (Zion, Machines, Merovingian).');
      const tree = msel.content('Msn_Tree_Missions', 'uia-list')!;
      if (!tree.classList.contains('uia-noscrollbar')) msel.bindScroll('Msn_Slider_Missions', tree);
      tree.innerHTML = '';
      if (o) for (const m of o.list) tree.append(h('div', { class: 'uia-row' + (state.missionInfo?.index === m.index ? ' sel' : ''), onclick: () => send.missionInfo(o.txn, m.index, m.org) }, txt(m.title), txt('#' + m.index, color('Text_Disabled'))));
      else tree.append(h('div', { class: 'uia-row', onclick: () => send.missions(org) }, txt(`Ask ${G.MISSION_ORGS[org]} for missions`)));
      const mi = state.missionInfo;
      const title = mi && o ? o.list.find((m) => m.index === mi.index)?.title : undefined;
      msel.textParams('Msn_Label_SelectedMission', title ?? '—');
      msel.text('Msn_Label_Details', mi ? mi.description || '(no description)' : '');
      msel.disabled('Msn_Button_Download', !mi);
    }
    if (active && mstat) {
      mstat.textParams('Msn_Label_SelectedMission', active.title);
      mstat.text('Msn_Label_ContactText', active.description ?? '');
      for (const [n, t] of [['MissionInfo_Option_Status', 'status'], ['MissionInfo_Option_Objectives', 'objectives'], ['MissionInfo_Option_Log', 'log']] as const) mstat.checked(n, mTab === t);
      const list = mstat.content('Msn_Frame_Tabs', 'uia-list uia-tabpage')!;
      list.innerHTML = '';
      if (mTab === 'objectives') for (const [id, ob] of active.objectives) list.append(line(`${ob.state ? '[ ]' : '·'} ${ob.text}`, '', { color: color(ob.state ? 'Text_Normal' : 'Text_Disabled') }), line(`objective #${id}, state ${ob.state}`, '', { color: color('Text_Disabled') }));
      if (mTab === 'status') for (const [i, p] of active.locations) list.append(line(`Location ${i}: ${p.map((v) => v.toFixed(0)).join(', ')}`));
      if (mTab === 'log') list.append(line(active.accepted ? 'Mission accepted.' : 'Mission offered.'));
    }
  }
  windows.missions = { ids: ['missionSelect', 'missionStatus'], render: renderMissions };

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
      if (state.team) for (const [id, handle] of state.team.members) out.push(line(`${id === state.team.leader ? '* ' : ''}${handle}`, '', { color: color('Text_Chat_Team', '#8cf') }));
      else out.push(line('Not in a team.', '', { color: color('Text_Disabled') }));
      for (const i of state.invites) {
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
    const hood = data.neighbourhoodAt(f[0], f[2], page).map((p) => data.str(p.header)).filter(Boolean);
    map.text('Map_Label_Location', `${data.str(page.header) ?? 'district'}${hood.length ? ' · ' + hood.join(' / ') : ''}`);
    map.text('Map_Label_Coords', showCoords ? `${f[0].toFixed(0)}, ${f[2].toFixed(0)}` + (state.serverPos ? `  (server ${state.serverPos.pos[0].toFixed(0)}, ${state.serverPos.pos[2].toFixed(0)})` : '') : '');
    mapCanvas.dataset.marker = `${x.toFixed(0)},${y.toFixed(0)}`;
  }
  windows.map = { ids: ['map'], render: renderMap };

  // ---------------------------------------------------------------- character (Status_Common.uia + Status_Base.uia)
  const stCommon = mount('statusCommon', ['CUIWindow-frame'], false);
  const stBase = mount('statusBase', ['Status_MainWnd'], false, 'statusBase', false);
  // Status_Base is a page the client draws inside Status_Common: it follows the frame wherever that goes.
  if (stCommon && stBase) { const a = placed.get('statusCommon')!, b = placed.get('statusBase')!; b.follow = { id: 'statusCommon', dx: b.view.box.x - a.view.box.x, dy: b.view.box.y - a.view.box.y }; placeOne(a); }
  closeOn(stCommon, ['CUIButton-close'], 'character');
  if (stCommon) {
    stCommon.checked('CUIOption-1', true);
    for (const n of ['CUIOption-2', 'CUIOption-3', 'CUIOption-4', 'CUIButton-0']) stCommon.disabled(n, true);
  }
  function renderCharacter() {
    if (!stBase || !isVisible('statusBase')) return;
    const s = state.self, bg = state.margin?.background;
    stBase.text('StatusBase_HandleText', s.name || '—');
    stBase.text('StatusBase_NameText', bg ? `${bg.firstName} ${bg.lastName}` : `${s.first} ${s.last}`.trim());
    stBase.text('StatusBase_LevelText', String(s.level || ''));
    stBase.text('StatusBase_ExperienceText', state.exp.toLocaleString());
    stBase.text('StatusBase_InfoText', state.info.toLocaleString());
    const attr: Record<string, number> = { Belief: 0x52, Perception: 0x4f, Reason: 0x51, Focus: 0x4e, Vitality: 0x54 };
    for (const [nm, id] of Object.entries(attr)) {
      const spent = bg?.spent.get(id);
      stBase.text(`StatusBase_${nm}Text`, `${state.attributes.get(id) ?? '?'}${spent ? `  (${spent} spent)` : ''}`);
    }
    const ph = stBase.node('StatusBase_CharacterRenderPlaceholder');
    if (ph) {
      const c = stBase.content('StatusBase_CharacterRenderPlaceholder', 'uia-list')!;
      c.innerHTML = '';
      c.classList.add('uia-onwhite');
      const dark = '#1d2a24';
      if (bg) {
        c.append(line(`CQ points ${bg.cq} · trait ${bg.trait} · ${bg.inWorld ? 'in world' : 'Loading Area'}`, '', { color: dark }), line('Reputation', '', { color: color('Status_Headers', '#9cf') }));
        for (const [k, v] of Object.entries(bg.reputation)) c.append(line(`${k}: ${v}`, '', { color: dark }));
        if (bg.background) c.append(line('Background', '', { color: color('Status_Headers', '#9cf') }), line(bg.background, '', { color: dark }));
      }
      c.append(line(`${state.margin?.hardlines.length ?? 0} hardlines, ${state.margin?.recipes.length ?? 0} recipes · character ${s.charId}`, '', { color: '#56635c' }));
    }
  }
  windows.character = { ids: ['statusCommon', 'statusBase'], render: renderCharacter };

  // ---------------------------------------------------------------- abilities (InGame_Abilities.uia)
  const abil = mount('abilities', ['Frame', 'CUIWindow-14', 'Button_Close', 'CUIStaticText-0'], false);
  let selAbility: number | null = null;
  if (abil) {
    closeOn(abil, ['Button_Close', 'close'], 'abilities');
    abil.checked('CS_Abilities_Option_List', true);
    for (const n of ['CS_Abilities_Option_Tree', 'CS_Dsc_Button_Back', 'CS_Abilities_Description_LevelUpButton']) abil.disabled(n, true);
    abil.show('CS_Abilities_MiniTreeFrame', false);
    abil.show('CS_Dsc_Button_Back', false);
    abil.text('CUIStaticText-0', 'Abilities');
  }
  function renderAbilities() {
    if (!abil || !isVisible('abilities')) return;
    const loadedById = new Map([...state.loaded.entries()].map(([slot, a]) => [a.id, slot]));
    abil.text('CS_Abilities_Discipline_Label', `${state.known.length} known · ${state.loaded.size} loaded`);
    abil.progress('CS_Progress_Abilities_Active', state.known.length ? state.loaded.size / state.known.length : 0);
    abil.text('CS_MemCost_Numeric_Status', `${state.loaded.size} loaded (margin 06 + 80 b2/b3)`);
    const list = abil.content('CS_Abilities_Discipline_BG', 'uia-list uia-ablist')!;
    const top = list.scrollTop;
    list.innerHTML = '';
    const seen = new Set<number>();
    for (const a of state.known) {
      if (seen.has(a.id)) continue;
      seen.add(a.id);
      const n = named('ability', a.id);
      const slot = loadedById.get(a.id);
      const row = h('div', { class: 'uia-row' + (selAbility === a.id ? ' sel' : ''), onclick: () => { selAbility = a.id; renderAbilities(); } });
      const ic = h('i', { class: 'uia-icon' });
      if (n.icon) ic.style.backgroundImage = `url("${n.icon}")`;
      ic.addEventListener('dblclick', () => send.cast(a.id));
      const nm = txt(n.name, color(slot != null ? 'Text_Equipped' : 'Text_Normal', slot != null ? '#7f7' : '#fff'));
      nm.style.flex = '1';
      row.append(ic, nm, txt(`Lv ${a.level}`, color('Text_Disabled')),
        artButton(slot != null ? 'Unload' : 'Load', () => (slot != null ? send.unload(a.id, slot) : send.load(a.id, a.level, a.slot)), 52, 18));
      list.append(row);
    }
    list.scrollTop = top;
    const sel = selAbility != null ? state.known.find((k) => k.id === selAbility) : undefined;
    const n = sel ? named('ability', sel.id) : undefined;
    abil.text('CS_Abilities_Description_Name', n?.name ?? 'Select an ability');
    abil.text('CS_Abilities_Description_Level', sel ? String(sel.level) : '');
    abil.text('CS_Abilities_Description_Info', sel ? (loadedById.has(sel.id) ? 'Loaded' : 'Not loaded') : '');
    abil.text('CS_Abilities_Description_Cost', sel ? `ability ${sel.id}` : '');
    abil.icon('CS_Abilities_Description_Icon', n?.icon);
    const d = abil.content('CS_Abilities_Description_List', 'uia-list')!;
    if (!d.classList.contains('uia-noscrollbar')) abil.bindScroll('CS_Abilities_Description_Slider', d);
    d.innerHTML = '';
    if (n?.description) d.append(line(n.description));
    if (sel) d.append(artButton('Use', () => send.cast(sel.id), 60, 20));
  }
  windows.abilities = { ids: ['abilities'], render: renderAbilities };

  // ================================================================ toggling, render loop
  function toggle(name: WindowName, open?: boolean) {
    const w = windows[name];
    if (name === 'missions') {
      missionsOpen = open ?? !missionsOpen;
      renderMissions();
      if (missionsOpen && !state.offers.size && !state.mission) send.missions(org);
      return;
    }
    const ids = w.ids.filter((id) => placed.has(id));
    if (!ids.length) { state.sys(`The ${name} layout is not available in this install (use ?hud=css).`); state.changed(); return; }
    const show = open ?? !ids.some(isVisible);
    for (const id of ids) setVisible(id, show);
    if (show) w.render();
  }

  function renderAll() {
    data.ensure();
    renderVitals(); renderTarget(); renderBar(); renderChat(); renderCompass(); renderBuddy(); renderLag();
    for (const w of Object.values(windows)) w.render();
  }
  const off = core.onChange(renderAll);
  const timer = setInterval(() => { renderTarget(); renderBar(); renderCompass(); renderMap(); renderPopup(); }, 250);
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
    const p: Placed = { key, view, visible: true, snap: saved?.snap ?? home.snap, design: saved ? { x: saved.x, y: saved.y } : { x: r.x, y: r.y }, home, at: { x: 0, y: 0 }, saveId: opts.title ? key : undefined };
    extra.set(id, p);
    placed.set(p.key, p);
    // Dragging by the title, like the layouts' own "Move" bars.
    if (opts.title) dragBy(p, (t) => !t.closest('.uia-panel-body'), node.el);
    view.el.addEventListener('pointerdown', () => { if (view.el.nextSibling) screen.append(view.el); }, true);
    placeOne(p);
  }
  function removePanel(id: string) {
    const p = extra.get(id);
    if (!p) return;
    p.view.destroy();
    extra.delete(id);
    placed.delete(p.key);
  }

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
      line(`HUD scale ${s.toFixed(2)} (Graphics > Resolution > HUD scale; 0 = automatic). Windows keep to the screen edge or corner they belong to.`, '', { color: color('Text_Disabled') }),
      h('div', { class: 'uia-opt-row' },
        artButton('Reset windows', () => resetWindows(), 104, 22),
        artButton('Reset interface', () => { prefs.reset(); resetWindows(); if (prefs.prefs.chatSize === undefined) sizeChat(273, 229, false); rebuildChat(); }, 104, 22)),
    );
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

  renderAll();
  (window as any).mxoUia = { placed, layouts: L, toggle, toggleOptions, sizeChat, prefs, fonts };
  if (L.errors.length) console.warn('[hud] uia:', L.errors.join('; '));

  return {
    kind: 'uia',
    toggle,
    skin,
    addPanel,
    removePanel,
    focusChat() { if (!isVisible('chat')) minimize(false); input.focus(); },
    barAbility: (i) => barAt(0, i)?.[1].id,
    hotbar: { get pane() { return pane; }, setPane: (n) => { pane = ((Math.floor(n) % PANES) + PANES) % PANES; renderBar(); }, step, cast: castAt },
    openWindows: () => [...placed.values()].filter((p) => p.visible && !['player', 'target', 'toolbar', 'chat', 'compass', 'tabs', 'lag'].includes(p.key)).map((p) => p.key),
    restoreWindows(ids) {
      for (const id of ids) {
        if (id === 'panel-hud-options') { toggleOptions(true); continue; }
        if (id === 'missionSelect' || id === 'missionStatus') { if (!missionsOpen) toggle('missions', true); continue; }
        const win = (Object.entries(windows) as [WindowName, { ids: string[] }][]).find(([, w]) => w.ids.includes(id));
        if (win) toggle(win[0], true); else setVisible(id, true);
      }
    },
    close(keepArt) {
      off(); clearInterval(timer); clearInterval(pingTimer); removeEventListener('keydown', keyO);
      for (const f of cleanups) f();
      gfx?.dispose();
      for (const p of placed.values()) p.view.destroy();
      if (!keepArt) L.art.destroy();
      root.innerHTML = ''; root.classList.remove('mxo-hud', 'mxo-hud-uia');
    },
    destroy() { this.close(false); },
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
.uia-x { color: #f87; padding: 0 3px; cursor: pointer; }
.uia-nearby { position: absolute; left: 4px; top: 56px; width: 160px; max-height: 170px; overflow: hidden auto; pointer-events: auto; background: rgba(0, 0, 0, .55); border: 1px solid rgba(64, 255, 64, .25); font-size: 10px; scrollbar-width: thin; }
.uia-grid { display: grid; grid-template-columns: repeat(4, 34px); gap: 2px; padding: 2px; overflow: hidden !important; }
.uia-cell { position: relative; width: 34px; height: 34px; border: 1px solid rgba(64, 255, 64, .22); background: rgba(0, 0, 0, .35) center / 32px 32px no-repeat; cursor: pointer; }
.uia-cell:hover { border-color: rgba(64, 255, 64, .7); }
.uia-cell.sel { border-color: #ffe070; }
.uia-cell b, .uia-cell .uia-count { position: absolute !important; right: 1px; bottom: 0; font-size: 9px; font-weight: normal; text-shadow: 0 0 2px #000; }
.uia-celltxt { position: absolute; inset: 1px; font-size: 7px; line-height: 8px; overflow: hidden; }
.uia-icon { width: 20px; height: 20px; flex: none; background: center / 100% 100% no-repeat; display: inline-block; }
.uia-ablist { padding: 4px 6px; }
.uia-tabpage { inset: 30px 8px 8px 8px !important; }
.uia-map { position: absolute; inset: 0; width: 100%; height: 100%; }
.uia-onwhite .uia-line { color: #1d2a24 !important; text-shadow: none; }
.uia-respawn { position: absolute !important; left: 40px; top: 66px; }
.uia-invite { position: relative !important; display: block; height: 16px !important; margin-top: 3px; background: rgba(0, 0, 0, .4) !important; border: 1px solid rgba(64, 255, 64, .3) !important; }
.uia-cooldown { filter: brightness(.55); }
.uia-panel-body { position: absolute; overflow: auto; pointer-events: auto; color: #fff; font: 11px "Franklin Gothic Medium", "Arial Narrow", Arial, sans-serif; text-shadow: 0 0 2px #000; }
.uia-artbtn .uia-text { position: absolute; justify-content: center; align-items: center; }
.uia-hovernums [data-name="Player_Label_Health"] > .uia-text, .uia-hovernums [data-name="Player_Label_InnerStrength"] > .uia-text { opacity: 0; transition: opacity .15s; }
.uia-hovernums:hover [data-name="Player_Label_Health"] > .uia-text, .uia-hovernums:hover [data-name="Player_Label_InnerStrength"] > .uia-text { opacity: 1; }
.uia-prompt { position: absolute; left: 3px; top: 3px; pointer-events: none; z-index: 1; }
.uia-popup-btns { position: absolute; right: 8px; bottom: 4px; pointer-events: auto; }
.uia-listitem { position: relative !important; transform: none !important; display: block; }
.uia-fx-pulse { animation: uia-fx-pulse 1s ease-in-out infinite; box-shadow: 0 0 6px 2px rgba(80, 255, 120, .8); border-radius: 4px; }
@keyframes uia-fx-pulse { 50% { box-shadow: 0 0 1px 0 rgba(80, 255, 120, .1); } }
.uia-options { padding: 2px 4px; background: rgba(0, 0, 0, .55); min-height: 100%; }
/* The options window (Tabs.uia, O) hosts the graphics panel, and Tabs sits where the floating gear button is. */
body:has(.mxo-hud-uia) > .mxo-gfx-btn { display: none; }
.uia-opt { display: flex; align-items: center; gap: 6px; margin: 3px 0; cursor: pointer; }
.uia-opt input { accent-color: #40c040; margin: 0; }
.uia-opt-head { margin: 8px 0 3px; border-bottom: 1px solid rgba(64, 255, 64, .25); }
.uia-opt-row { display: flex; gap: 4px; margin: 6px 0; }
.uia-opt-gfx .mxo-gfx { font-size: 11px; }
`;

export type { Rect };
