/**
 * The HUD in the client's own UI: its .uia layouts (Player, Target, ToolBar, Casting, Chat, Inventory, MissionSelection /
 * MissionStatus, MiniGroup + Crew, Map, Status_Common + Status_Base, InGame_Abilities, Compass, Chat_Toolbar), drawn
 * with its own UI textures and colormap.xml colours, all read from the user's install at runtime. Every panel's data
 * comes from the shared HudCore (server traffic only), exactly as in the CSS view (../css.ts).
 *
 * Placement: the layouts are authored at 800×600 with absolute rects and carry no screen anchors, so each root keeps
 * its design rect, scaled by min(width/800, height/600) (clamped, ?hudscale= to override), and sticks to the screen
 * edge it sits nearest in the design (left/centre/right thirds, top/middle/bottom thirds). Windows with a "Move"
 * title bar can be dragged.
 */
import type { AssetStore } from '../../assets';
import { parseUia, type UiaLayout } from '../../formats/uia';
import * as G from '../../net/game';
import { ATTRIBUTE_NAMES } from '../../net/margin';
import { h } from '../dom';
import { worldToPage } from '../install/atlas';
import { parseColormap, cssColor, COLORMAP_PATH, type ColorEntry } from '../install/colormap';
import { parseSta, STA } from '../install/sta';
import type { HudCore, WindowName } from '../core';
import type { HudView, HudSkin, PanelOptions } from '../css';
import { UiArt, spriteStyle } from './art';
import { UIA_CSS, renderUia, layoutTextures, UiaView, type UiaCtx } from './render';
import { UIA_FONT, type UiaWidget } from '../../formats/uia';

/** The layouts the HUD uses: rezmap rids (resource/interface/GUI/layouts/800x600/<name>.uia) and the root each must have. */
export const HUD_LAYOUTS = {
  player: { rid: 0x280000b1, file: 'Player', root: 'Player_Window', required: true },
  target: { rid: 0x280000b3, file: 'Target', root: 'Target_Window', required: true },
  toolbar: { rid: 0x280000b4, file: 'ToolBar', root: 'ToolBar_Background', required: true },
  chat: { rid: 0x02000000, file: 'Chat', root: 'Chat_Root', required: true },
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
  chatToolbar: { rid: 0x0200008a, file: 'Chat_Toolbar', root: 'ChatTBar_Chat_Bkgd', required: false },
} as const;
export type HudLayoutKey = keyof typeof HUD_LAYOUTS;

export interface HudLayouts {
  layouts: Partial<Record<HudLayoutKey, UiaLayout>>;
  errors: string[];
  art: UiArt;
  colors: Map<string, ColorEntry>;
  strings: Map<number, string>;
  timings: Record<string, number>;
}

/** Reads, decodes and checks the HUD's layouts and preloads their art. Throws if a required layout is unusable. */
export async function loadHudLayouts(store: AssetStore): Promise<HudLayouts> {
  const t0 = performance.now();
  const errors: string[] = [];
  const layouts: HudLayouts['layouts'] = {};
  for (const [key, d] of Object.entries(HUD_LAYOUTS) as [HudLayoutKey, (typeof HUD_LAYOUTS)[HudLayoutKey]][]) {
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
  }
  const tLayouts = performance.now() - t0;
  let colors = new Map<string, ColorEntry>();
  try { colors = parseColormap(new TextDecoder().decode(await store.readPath(COLORMAP_PATH))); } catch (e) { errors.push('colormap.xml: ' + (e as Error).message); }
  const strings = parseSta(await store.read(STA.client));
  const art = new UiArt(store);
  const t1 = performance.now();
  await art.preload(Object.values(layouts).flatMap((l) => layoutTextures(l!)));
  if (art.failed.size) errors.push(`${art.failed.size} UI textures unavailable: ${[...art.failed].map((r) => r.toString(16)).join(', ')}`);
  return { layouts, errors, art, colors, strings, timings: { layouts: Math.round(tLayouts), art: Math.round(performance.now() - t1), total: Math.round(performance.now() - t0) } };
}

let cssInjected = false;

interface Placed { key: string; view: UiaView; visible: boolean; pos?: { x: number; y: number }; design?: { x: number; y: number } }

export function mountUiaHud(root: HTMLElement, core: HudCore, L: HudLayouts): HudView {
  if (!cssInjected) { document.head.append(h('style', {}, UIA_CSS + HUD_UIA_CSS)); cssInjected = true; }
  const { state, data, send, named, game } = core;
  root.innerHTML = '';
  root.classList.add('mxo-hud', 'mxo-hud-uia');
  const screen = h('div', { class: 'uia-screen' });
  root.append(screen);
  const ctx: UiaCtx = {
    art: L.art,
    str: (id) => L.strings.get(id >>> 0),
    color: (name) => { const c = L.colors.get(name.toLowerCase()); return c ? cssColor(c.argb) : undefined; },
  };
  const color = (name: string, fallback = '#fff') => ctx.color(name) ?? fallback;
  const placed = new Map<string, Placed>();
  const scaleParam = Number(new URLSearchParams(location.search).get('hudscale'));

  function mount(key: HudLayoutKey, roots: string[] | undefined, visible = true, id: string = key): UiaView | undefined {
    const l = L.layouts[key];
    if (!l) return undefined;
    const view = renderUia(l, ctx, id, roots);
    screen.append(view.el);
    const p: Placed = { key: id, view, visible };
    placed.set(id, p);
    view.el.classList.toggle('uia-hidden', !visible);
    // Dragging by the layout's own "Move" widgets (title bars).
    view.el.addEventListener('pointerdown', (e) => {
      const t = e.target as HTMLElement;
      if (!t.closest('.uia-move') || t.closest('input, .uia-st')) return;
      e.preventDefault();
      const r = view.el.getBoundingClientRect();
      const dx = e.clientX - r.left, dy = e.clientY - r.top;
      const move = (m: PointerEvent) => { p.pos = { x: m.clientX - dx, y: m.clientY - dy }; placeOne(p); };
      const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
      addEventListener('pointermove', move); addEventListener('pointerup', up);
    });
    // Bring a clicked window to the front.
    view.el.addEventListener('pointerdown', () => { if (p.view.el.nextSibling) screen.append(p.view.el); }, true);
    placeOne(p);
    return view;
  }

  const scale = () => (scaleParam > 0 ? scaleParam : Math.max(1, Math.min(2, Math.min(innerWidth / 800, innerHeight / 600))));
  function placeOne(p: Placed) {
    const s = scale();
    const b = { ...p.view.box, ...p.design };
    let x: number, y: number;
    if (p.pos) ({ x, y } = p.pos);
    else {
      const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
      x = cx < 800 / 3 ? b.x * s : cx > 1600 / 3 ? innerWidth - (800 - b.x) * s : innerWidth / 2 + (b.x - 400) * s;
      y = cy < 600 / 3 ? b.y * s : cy > 1200 / 3 ? innerHeight - (600 - b.y) * s : innerHeight / 2 + (b.y - 300) * s;
    }
    p.view.el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) scale(${s})`;
  }
  const placeAll = () => { for (const p of placed.values()) placeOne(p); };
  addEventListener('resize', placeAll);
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
    b.append(h('span', { class: 'uia-text', style: { fontSize: '10px', color: color('Text_Btn_V2_Normal') } }, label));
    return b;
  }
  const line = (text: string, cls = '', style: Record<string, string> = {}) => h('div', { class: 'uia-line ' + cls, style }, text);

  // ================================================================ vitals (Player.uia)
  const player = mount('player', ['Player_Window'])!;
  for (let i = 1; i <= 10; i++) player.show('Exp_' + i, false);
  player.show('Player_PVP_Flag', false);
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
    const hp = player.node('Player_Window')!.el;
    hp.title = `Health ${s.health} / ${s.maxHealth} · Inner Strength ${s.is} / ${s.isMax} · Info ${state.info.toLocaleString()} · Exp ${state.exp.toLocaleString()}`;
    player.progress('Player_Progress_Experience', 0);
    respawn.classList.toggle('uia-hidden', !(s.isDead || (s.maxHealth > 0 && !s.health)));
  }

  // ================================================================ target (Target.uia) and the nearby list
  const target = mount('target', ['Target_Window'])!;
  // Design rect (0,0): the client places it at runtime; here it sits under the vitals window.
  placed.get('target')!.design = { x: 610, y: 66 };
  placeOne(placed.get('target')!);
  for (const n of ['chevron01_weakling', 'chevron02_tough', 'chevron03_boss']) target.show(n, false);
  const nearbyEl = h('div', { class: 'uia-nearby' });
  target.node('Target_Window')!.el.append(nearbyEl);
  function renderTarget() {
    const en = state.target != null ? state.entities.get(state.target) : undefined;
    const f = game.position();
    target.text('Target_Label_Name', en ? en.name : 'No target', en ? color(en.kind === 'npc' ? 'Text_Chat_System_Combat_Dmg_Other' : 'Text_Normal') : color('Text_Disabled'));
    target.text('Target_Label_Level', en?.level != null ? String(en.level) : '');
    target.progress('Target_Progress_Health', en?.maxHealth ? (en.health ?? 0) / en.maxHealth : 0);
    const tw = target.node('Target_Window')!.el;
    tw.title = en ? `${en.kind} · view ${en.view} · goid ${en.goid}${en.maxHealth ? ` · health ${en.health} / ${en.maxHealth}` : ''}${f && en.pos ? ` · ${(Math.hypot(en.pos[0] - f[0], en.pos[2] - f[2]) / 100).toFixed(1)} m` : ''}` : 'Tab: next target';
    nearbyEl.innerHTML = '';
    for (const e of core.nearby().slice(0, 12)) {
      const row = h('div', { class: 'uia-row' + (e.view === state.target ? ' sel' : ''), onclick: () => send.target(e.view) },
        h('span', { style: { color: e.kind === 'npc' ? color('Text_Chat_System_Combat_Dmg_Other', '#f97') : e.kind === 'player' ? color('Text_Chat_Team', '#8cf') : color('Text_Disabled') } }, e.name),
        h('span', { style: { color: color('Text_Disabled') } }, Number.isFinite(e.d) ? e.d.toFixed(0) + ' m' : ''));
      nearbyEl.append(row);
    }
  }

  // ================================================================ ability bar (ToolBar.uia) and cast bar (Casting.uia)
  const toolbar = mount('toolbar', ['ToolBar_Background'])!;
  toolbar.show('Image_ToolBar_alt', false);
  toolbar.text('Text_ToolBar_Pane', '1');
  for (let i = 1; i <= 10; i++) toolbar.onClick('Button_Item' + i, () => { const a = core.barAbilities()[i - 1]; if (a) send.cast(a[1].id); });
  const casting = mount('casting', ['Casting_BG'], false);
  function renderBar() {
    const now = performance.now();
    const bar = core.barAbilities();
    for (let i = 1; i <= 10; i++) {
      const a = bar[i - 1];
      const n = a ? named('ability', a[1].id) : undefined;
      toolbar.icon('Image_Icon' + i, n?.icon);
      toolbar.show('Image_IconStatic_' + i, !a);
      const btn = toolbar.node('Button_Item' + i);
      if (btn) {
        btn.el.title = n ? `${n.name} (level ${a![1].level})${n.description ? '\n' + n.description : ''}` : '';
        const cd = a ? state.cooldowns.get(a[1].id) : undefined;
        const left = cd ? (cd.until - now) / 1000 : 0;
        toolbar.text('Button_Item' + i, left > 0 ? left.toFixed(0) : '', '#ffd');
        btn.el.classList.toggle('uia-cooldown', left > 0);
      }
    }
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

  // ================================================================ chat (Chat.uia)
  const chat = mount('chat', ['Chat_Root'])!;
  // The buddy list and channel list windows have no data source yet; the OK button is for system prompts.
  for (const n of ['Chat_Button_System_OK', 'Chat_Button_System_Decline', 'Chat_Button_System_Accept', 'Chat_Window_BuddyList', 'Chat_Window_Channels']) chat.show(n, false);
  type Tab = 'all' | 'area' | 'team' | 'crew' | 'faction' | 'tell' | 'system';
  const CHAT_BUTTONS: [string, Tab][] = [['Chat_Button_Broadcast', 'area'], ['Chat_Button_Team', 'team'], ['Chat_Button_Crew', 'crew'], ['Chat_Button_Faction', 'faction'], ['Chat_Button_Directed', 'tell'], ['Chat_Button_System', 'system'], ['Chat_Button_Admin', 'all'], ['Chat_Button_BuddyList', 'all']];
  let tab: Tab = 'all';
  let sendChannel = 'area';
  const lines = chat.content('Chat_List_Anchor', 'uia-chatlines')!;
  let shown = 0;
  const tabTitle = () => (tab === 'all' ? 'Chat' : `Chat — ${tab}`) + (tab !== 'system' ? `  ·  sending to ${sendChannel}` : '');
  for (const [name, t] of CHAT_BUTTONS) {
    chat.onClick(name, () => {
      tab = tab === t ? 'all' : t;
      if (['area', 'team', 'crew', 'faction'].includes(t)) sendChannel = t;
      for (const [n2, t2] of CHAT_BUTTONS) chat.checked(n2, tab !== 'all' && t2 === tab);
      lines.innerHTML = ''; shown = 0; renderChat();
    });
    chat.node(name)!.el.title = t;
  }
  chat.onClick('Chat_Button_Minimize', () => { const m = chat.node('Chat_Window_Main')!; m.el.classList.toggle('uia-collapsed'); });
  const input = chat.node('Chat_Text_Input')!.input!;
  input.placeholder = 'Enter: chat · ?command · /t Name text · /team · /crew';
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); const v = input.value; input.value = ''; core.submitChat(v, sendChannel); input.blur(); }
    else if (e.key === 'Escape') input.blur();
  });
  const CH_STYLE: Record<string, string> = {
    area: 'Text_Chat_Area', team: 'Text_Chat_Team', crew: 'Text_Chat_Crew', faction: 'Text_Chat_Faction', tell: 'Text_Chat_Directed_Matrix',
    system: 'Text_Chat_System', broadcast: 'Text_Chat_System_Important', modal: 'Text_Chat_System_Important', self: 'Text_Chat_Self', ability: 'Text_Chat_System_Ability',
  };
  const match = (c: string) => tab === 'all' || (tab === 'system' ? ['system', 'broadcast', 'modal', 'self', 'ability'].includes(c) : c === tab);
  function renderChat() {
    chat.text('Chat_Text_Title', tabTitle());
    const stick = lines.scrollTop + lines.clientHeight >= lines.scrollHeight - 4;
    for (; shown < state.chat.length; shown++) {
      const { line, at } = state.chat[shown];
      if (!match(line.channel)) continue;
      const time = new Date(Date.now() - (performance.now() - at)).toTimeString().slice(0, 5);
      const text = line.stringId ? core.clientString(line.stringId, line.text) : line.text;
      const who = line.kind === 'player' ? `[${line.channel}] ${line.from}: ` : '';
      lines.append(h('div', { class: 'uia-line', style: { color: color(CH_STYLE[line.channel] ?? 'Text_Chat_System') } }, h('span', { style: { color: color('Text_Disabled') } }, time + ' '), who + text));
    }
    if (stick) lines.scrollTop = lines.scrollHeight;
    // Team invites use the window's own Accept / Decline buttons.
    const inv = state.invites[0];
    chat.show('Chat_Button_System_Accept', !!inv);
    chat.show('Chat_Button_System_Decline', !!inv);
    if (inv) chat.text('Chat_Text_Title', `${inv.inviter} invites you to ${inv.team || 'a team'}`);
  }
  chat.onClick('Chat_Button_System_Accept', () => { const i = state.invites[0]; if (i) send.answerInvite(i.inviter, true); });
  chat.onClick('Chat_Button_System_Decline', () => { const i = state.invites[0]; if (i) send.answerInvite(i.inviter, false); });

  // ================================================================ decorative HUD with buttons: compass, chat toolbar
  const compass = mount('compass', ['Compass_ButtonHide']);
  if (compass) {
    compass.onClick('Compass_Button_Character', () => toggle('character'));
    compass.onClick('Compass_Button_Mission', () => toggle('missions'));
    compass.onClick('Compass_ButtonHide', () => {});
    for (const n of ['Compass_PVP_Indicator', 'Compass_Mission_Indicator', 'AccessNode_Meter']) compass.show(n, false);
  }
  const chatTb = mount('chatToolbar', undefined);
  if (chatTb) {
    chatTb.onClick('ChatTBar_Btn_Chat', () => input.focus());
    chatTb.onClick('ChatTBar_Btn_Comm', () => toggle('team'));
  }
  function renderCompass() {
    if (!compass) return;
    const bg = compass.node('Compass_BG');
    if (bg) bg.el.style.transform = `rotate(${-game.yaw()}rad)`;
  }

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
        if (it.count > 1) cell.append(h('b', {}, String(it.count)));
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
      tree.innerHTML = '';
      if (o) for (const m of o.list) tree.append(h('div', { class: 'uia-row' + (state.missionInfo?.index === m.index ? ' sel' : ''), onclick: () => send.missionInfo(o.txn, m.index, m.org) }, h('span', {}, m.title), h('span', { style: { color: color('Text_Disabled') } }, '#' + m.index)));
      else tree.append(h('div', { class: 'uia-row', onclick: () => send.missions(org) }, `Ask ${G.MISSION_ORGS[org]} for missions`));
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
      if (mTab === 'objectives') for (const [id, ob] of active.objectives) list.append(line(`${ob.state ? '☐' : '·'} ${ob.text}`, '', { color: color(ob.state ? 'Text_Normal' : 'Text_Disabled') }), line(`objective #${id}, state ${ob.state}`, '', { color: color('Text_Disabled') }));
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
      if (state.team) for (const [id, handle] of state.team.members) out.push(line(`${id === state.team.leader ? '★ ' : ''}${handle}`, '', { color: color('Text_Chat_Team', '#8cf') }));
      else out.push(line('Not in a team.', '', { color: color('Text_Disabled') }));
      for (const i of state.invites) {
        const r = h('div', { class: 'uia-line' }, `${i.inviter} invites you `);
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
    map.text('Map_Label_Zoom', `zoom ×${zoom}`);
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
  const stBase = mount('statusBase', ['Status_MainWnd'], false);
  closeOn(stCommon, ['CUIButton-close'], 'character');
  if (stCommon) {
    stCommon.checked('CUIOption-1', true);
    for (const n of ['CUIOption-2', 'CUIOption-3', 'CUIOption-4', 'CUIButton-0']) stCommon.disabled(n, true);
  }
  // Status_Base draws inside Status_Common's layout marker: keep it on top of the frame when both move.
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
      if (bg) {
        c.append(line(`CQ points ${bg.cq} · trait ${bg.trait} · ${bg.inWorld ? 'in world' : 'Loading Area'}`), line('Reputation', '', { color: color('Status_Headers', '#9cf') }));
        for (const [k, v] of Object.entries(bg.reputation)) c.append(line(`${k}: ${v}`));
        if (bg.background) c.append(line('Background', '', { color: color('Status_Headers', '#9cf') }), line(bg.background));
      }
      c.append(line(`${state.margin?.hardlines.length ?? 0} hardlines, ${state.margin?.recipes.length ?? 0} recipes · character ${s.charId}`, '', { color: color('Text_Disabled') }));
      void ATTRIBUTE_NAMES;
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
      row.append(ic, h('span', { style: { flex: '1', color: color(slot != null ? 'Text_Equipped' : 'Text_Normal', slot != null ? '#7f7' : '#fff') } }, n.name), h('span', { style: { color: color('Text_Disabled') } }, `Lv ${a.level}`),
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
    renderVitals(); renderTarget(); renderBar(); renderChat(); renderCompass();
    for (const w of Object.values(windows)) w.render();
  }
  const off = core.onChange(renderAll);
  const timer = setInterval(() => { renderTarget(); renderBar(); renderCompass(); renderMap(); }, 250);
  renderAll();
  (window as any).mxoUia = { placed, layouts: L, toggle };
  if (L.errors.length) console.warn('[hud] uia:', L.errors.join('; '));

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
  };
  function addPanel(id: string, el: HTMLElement, opts: PanelOptions) {
    removePanel(id);
    const r = opts.rect;
    const framed = !!((opts.frame ?? !!opts.title) && frameSource && frameLayout);
    const name = 'Panel_' + id;
    // A frameless panel is an empty StaticImage; a framed one borrows the frame widget's nine-slice images.
    const base: UiaWidget = framed ? frameSource! : { ...(frameSource ?? ({} as UiaWidget)), classId: 7, className: 'StaticImage', images: [] };
    const w: UiaWidget = { ...base, name, x: r.x, y: r.y, w: r.w, h: r.h, children: [], parent: undefined, action: opts.title ? 'Move' : 'NoOp', textId: 0, styles: base.styles ?? [] };
    const view = new UiaView(frameLayout ?? ({ roots: [], widgets: [] } as any), ctx, [w], 'panel-' + id);
    const node = view.node(name)!;
    if (opts.title) {
      view.text(name, opts.title, color('Text_TitleBar'));
      Object.assign(node.text!.style, { alignItems: 'flex-start', justifyContent: 'flex-start', padding: '4px 8px', bottom: 'auto', height: '22px' });
    }
    const body = h('div', { class: 'uia-panel-body' });
    Object.assign(body.style, opts.title ? { inset: '24px 6px 6px 6px' } : { inset: '0' });
    body.append(el);
    node.el.append(body);
    screen.append(view.el);
    const p: Placed = { key: 'panel-' + id, view, visible: true };
    extra.set(id, p);
    placed.set(p.key, p);
    // Dragging by the title, like the layouts' own "Move" bars.
    if (opts.title) node.el.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('.uia-panel-body')) return;
      const rr = view.el.getBoundingClientRect();
      const dx = e.clientX - rr.left, dy = e.clientY - rr.top;
      const move = (m: PointerEvent) => { p.pos = { x: m.clientX - dx, y: m.clientY - dy }; placeOne(p); };
      const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
      addEventListener('pointermove', move); addEventListener('pointerup', up);
    });
    placeOne(p);
  }
  function removePanel(id: string) {
    const p = extra.get(id);
    if (!p) return;
    p.view.destroy();
    extra.delete(id);
    placed.delete(p.key);
  }

  return {
    kind: 'uia',
    toggle,
    skin,
    addPanel,
    removePanel,
    focusChat() { input.focus(); },
    destroy() {
      off(); clearInterval(timer); removeEventListener('resize', placeAll);
      for (const p of placed.values()) p.view.destroy();
      L.art.destroy();
      root.innerHTML = ''; root.classList.remove('mxo-hud', 'mxo-hud-uia');
    },
  };
}

const HUD_UIA_CSS = `
.mxo-hud-uia { position: fixed; inset: 0; pointer-events: none; z-index: 10; font: 11px "Franklin Gothic Medium", "Arial Narrow", Arial, sans-serif; color: #fff; }
.uia-screen { position: absolute; inset: 0; overflow: hidden; }
.uia-line { padding: 0 3px; line-height: 13px; text-shadow: 0 0 2px #000; word-wrap: break-word; }
.uia-chatlines { padding: 1px 2px; font-size: 11px; overflow-y: auto !important; scrollbar-width: thin; scrollbar-color: #2b6 transparent; }
.uia-list { padding: 2px; font-size: 11px; scrollbar-width: thin; scrollbar-color: #2b6 transparent; }
.uia-row { display: flex; align-items: center; gap: 4px; justify-content: space-between; padding: 1px 3px; cursor: pointer; text-shadow: 0 0 2px #000; }
.uia-row:hover { background: rgba(64, 255, 64, .12); }
.uia-row.sel { background: rgba(64, 255, 64, .25); }
.uia-nearby { position: absolute; left: 4px; top: 56px; width: 160px; max-height: 170px; overflow: auto; pointer-events: auto; background: rgba(0, 0, 0, .55); border: 1px solid rgba(64, 255, 64, .25); font-size: 10px; scrollbar-width: thin; }
.uia-grid { display: grid; grid-template-columns: repeat(4, 34px); gap: 2px; padding: 2px; overflow: hidden !important; }
.uia-cell { position: relative; width: 34px; height: 34px; border: 1px solid rgba(64, 255, 64, .22); background: rgba(0, 0, 0, .35) center / 32px 32px no-repeat; cursor: pointer; }
.uia-cell:hover { border-color: rgba(64, 255, 64, .7); }
.uia-cell.sel { border-color: #ffe070; }
.uia-cell b { position: absolute; right: 1px; bottom: 0; font-size: 9px; font-weight: normal; text-shadow: 0 0 2px #000; }
.uia-celltxt { position: absolute; inset: 1px; font-size: 7px; line-height: 8px; overflow: hidden; }
.uia-icon { width: 20px; height: 20px; flex: none; background: center / 100% 100% no-repeat; display: inline-block; }
.uia-ablist { padding: 4px 6px; }
.uia-tabpage { inset: 30px 8px 8px 8px !important; }
.uia-map { position: absolute; inset: 0; width: 100%; height: 100%; }
.uia-onwhite .uia-line { color: #1d2a24 !important; text-shadow: none; }
.uia-respawn { position: absolute !important; left: 40px; top: 66px; }
.uia-invite { position: relative !important; display: block; height: 16px !important; margin-top: 3px; background: rgba(0, 0, 0, .4) !important; border: 1px solid rgba(64, 255, 64, .3) !important; }
.uia-cooldown { filter: brightness(.55); }
.uia-collapsed > :not(.uia-piece):not([data-name="CUIStaticImage-2"]):not([data-name="Chat_Text_Title"]) { display: none; }
.uia-panel-body { position: absolute; overflow: auto; pointer-events: auto; color: #fff; font: 11px "Franklin Gothic Medium", "Arial Narrow", Arial, sans-serif; text-shadow: 0 0 2px #000; }
.uia-artbtn .uia-text { position: absolute; justify-content: center; align-items: center; }
`;
