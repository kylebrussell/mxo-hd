/**
 * The stock hardline windows (docs/PARITY-GAPS.md #10), over ./hardline-model.ts. They replace the custom HTML booth
 * menu and destination picker play.ts had (src/game/session-panel.ts keeps only the jack-out countdown and elevators):
 *
 *   PopupMenu.uia (Popup_Frame)                     the booth menu: Marketplace, Loading Area, Hardlines, Upload,
 *                                                   Abilities, Exit
 *   InGame_HardlineSelection.uia (Frame)            Hardlines from a booth: the tree, the district map, Teleport (81 8e)
 *   LoadingArea_HardlineSelection.uia               the Loading Area's tree and map (Hardline_Image_ListBG / _MapBG)
 *   LoadingArea_CentralStorage_Common.uia           the Loading Area's tabs (options_group: Hardlines, Abilities,
 *                                                   Marketplace) and "Jack into the Matrix" (CS_Common_Button_Enter, 80 ff)
 *   MessageBox.uia                                  the exit prompt on 80 fb (Yes 80 fc, No cancels)
 *
 * They live as long as the HUD (play.ts mounts them with it), so the Loading Area has them before any world loaded.
 */
import type { AssetStore } from '../../assets';
import type { UiaLayout } from '../../formats/uia';
import type { Hud } from '../index';
import type { UiaCtx } from '../uia/render';
import { worldToPage, type AtlasPage } from '../install/atlas';
import { S8_CSS, Win, colorOf, layoutLoader, listIn, ownCtx, row, type WinHost } from '../s8social/win';
import { confirmBox } from '../s8social/dialogs';
import { layoutByRid } from './mount';
import { BOOTH_MENU, DISTRICT_PAGE, HL_STR, HardlineSelection, exitPromptText, type BoothAction, type HlDistrict, type HlRef } from './hardline-model';

export const HARDLINE_LAYOUTS = {
  popup: { rid: 0x020000a1, root: 'Popup_Frame' },
  inGame: { rid: 0xb2000040, root: 'Frame' },
  loadingArea: { rid: 0x0200001b, root: 'Hardline_Image_ListBG' },
  laCommon: { rid: 0x0200004a, root: 'options_group' },
} as const;
type LayoutKey = keyof typeof HARDLINE_LAYOUTS;

const CSS = `
.hl-row-district { opacity: .95; }
.hl-row-hardline { padding-left: 14px; }
.hl-map { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: auto; cursor: crosshair; }
`;
let cssDone = false;

export interface BoothMenuOptions { name: string; from: HlRef; act(a: BoothAction): void }
export interface SelectionOptions { districts: HlDistrict[]; from: HlRef; fromName: string; teleport(to: HlRef): void }
export interface LoadingAreaOptions { districts: HlDistrict[]; current?: HlRef | null; enter(to: HlRef): void; marketplace(): void; abilities(): void }

export class HardlineWindows {
  readonly host: WinHost;
  readonly model = new HardlineSelection();
  menu: Win | null = null;
  inGame: Win | null = null;
  la: Win | null = null;
  laTabs: Win | null = null;
  laEnter: Win | null = null;
  prompt: Win | null = null;
  /** What is showing, and the options it was opened with (redrawn after a css -> uia swap). */
  private booth: BoothMenuOptions | null = null;
  private sel: SelectionOptions | null = null;
  private laOpts: LoadingAreaOptions | null = null;
  private layouts: Record<LayoutKey, () => Promise<UiaLayout | null>>;
  private mapCanvas: HTMLCanvasElement | null = null;
  private mapImg: { rid: number; img?: HTMLCanvasElement } | null = null;
  private offs: (() => void)[] = [];
  /** The last prompt's answer is ignored once the session moved on (closeAll). */
  private promptGen = 0;

  constructor(readonly hud: Hud, store: () => AssetStore | undefined, private log: (s: string) => void = () => {}) {
    if (!cssDone && typeof document !== 'undefined') { const s = document.createElement('style'); s.textContent = S8_CSS + CSS; document.head.append(s); cssDone = true; }
    let own: UiaCtx | null = null;
    let s8: ReturnType<typeof layoutLoader> | null = null;
    this.host = {
      hud, get store() { return store()!; },
      ctx: () => hud.skin?.ctx ?? (own ??= ownCtx(store()!, (id) => hud.data.str(id))),
      layout: (k) => { const st = store(); if (!st) return Promise.resolve(null); s8 ??= layoutLoader(st); return s8(k); },
    };
    this.layouts = {
      popup: layoutByRid(store, HARDLINE_LAYOUTS.popup), inGame: layoutByRid(store, HARDLINE_LAYOUTS.inGame),
      loadingArea: layoutByRid(store, HARDLINE_LAYOUTS.loadingArea), laCommon: layoutByRid(store, HARDLINE_LAYOUTS.laCommon),
    };
    this.offs.push(hud.onViewChange(() => this.redraw()));
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && this.menu?.isOpen) this.closeMenu(); };
    const outside = (e: PointerEvent) => { if (this.menu?.isOpen && !this.menu.view.el.contains(e.target as Node)) this.closeMenu(); };
    addEventListener('keydown', esc, true);
    addEventListener('pointerdown', outside, true);
    this.offs.push(() => { removeEventListener('keydown', esc, true); removeEventListener('pointerdown', outside, true); });
  }

  private str(id: number, fallback: string) { return this.hud.data.str(id) ?? fallback; }
  /** Which windows show, for checks. */
  get showing() {
    return { menu: !!this.menu?.isOpen, inGame: !!this.inGame?.isOpen, loadingArea: !!this.la?.isOpen, prompt: !!this.prompt?.isOpen };
  }

  // ---------------------------------------------------------------- the booth menu
  /** Opens the booth menu; false when the install has no PopupMenu.uia (the caller falls back). */
  async openBooth(o: BoothMenuOptions): Promise<boolean> {
    const l = await this.layouts.popup();
    if (!l) return false;
    this.booth = o;
    if (!this.menu) {
      this.menu = new Win(this.host, 'hardline-menu', l, [HARDLINE_LAYOUTS.popup.root]);
      this.menu.view.show('Popup_Icon_More', false);
    }
    const list = this.menu.view.content('Popup_List', 'uia-list s8-list')!;
    list.replaceChildren(...BOOTH_MENU.map((m) => {
      const r = row(this.hud, this.str(m.str, m.fallback), { onclick: () => { this.closeMenu(); this.log(`hardline menu: ${m.action} at ${o.name}`); o.act(m.action); } });
      r.dataset.action = m.action;
      return r;
    }));
    this.menu.view.el.title = o.name;
    this.menu.show(true);
    return true;
  }
  closeMenu() { this.menu?.show(false); this.booth = null; }
  /** The menu's rows (labels in order), for checks. */
  menuRows() { return [...(this.menu?.view.node('Popup_List')?.el.querySelectorAll<HTMLElement>('.s8-row') ?? [])].map((r) => ({ action: r.dataset.action, text: r.textContent?.trim() ?? '' })); }
  menuRow(a: BoothAction) { return this.menu?.view.node('Popup_List')?.el.querySelector<HTMLElement>(`.s8-row[data-action="${a}"]`) ?? null; }

  // ---------------------------------------------------------------- InGame_HardlineSelection.uia
  async openSelection(o: SelectionOptions): Promise<boolean> {
    const l = await this.layouts.inGame();
    if (!l) return false;
    this.closeMenu(); // the menu's Hardlines, or the hardline.travel action straight from the booth
    this.sel = o;
    this.model.set(o.districts, o.from);
    if (!this.inGame) {
      const w = (this.inGame = new Win(this.host, 'hardline-select', l, [HARDLINE_LAYOUTS.inGame.root]));
      for (const b of ['close', 'Button_Close']) w.view.onClick(b, () => this.closeSelection());
      w.view.onClick('teleport', () => this.teleport());
      this.bindTree(w);
    }
    this.inGame.show(true);
    this.render();
    return true;
  }
  closeSelection() { this.inGame?.show(false); this.sel = null; }
  /** Teleport: as client.dll's 'IGHt' (the hardline you stand at stays, with its line). */
  teleport() {
    const r = this.model.teleport();
    if (!r.ok) {
      if (r.why === 'same') { this.hud.state.sys(this.str(HL_STR.alreadyThere, 'You are already at that hardline.')); this.hud.state.changed(); }
      return r;
    }
    const o = this.sel;
    this.closeSelection();
    o?.teleport(r.to);
    return r;
  }

  // ---------------------------------------------------------------- the Loading Area
  async openLoadingArea(o: LoadingAreaOptions): Promise<boolean> {
    const [l, c] = await Promise.all([this.layouts.loadingArea(), this.layouts.laCommon()]);
    if (!l || !c) return false;
    this.laOpts = o;
    this.model.set(o.districts, null, o.current?.logical);
    if (o.current) this.model.select(o.current.logical, o.current.hardline);
    if (!this.la) {
      const w = (this.la = new Win(this.host, 'hardline-la', l, ['Hardline_Image_ListBG', 'Hardline_Image_MapBG']));
      this.bindTree(w);
    }
    if (!this.laTabs) {
      const t = (this.laTabs = new Win(this.host, 'hardline-la-tabs', c, ['metal_frame_options', 'options_group']));
      const tabs: [string, string, (() => void) | null][] = [
        ['CS_Common_Option_Summary', 'Summary', null], ['CS_Common_Option_Hardlines', 'Hardlines', () => void this.openLoadingArea(this.laOpts!)],
        ['CS_Common_Option_Cinematics', 'Cinematics', null], ['CS_Common_Option_Equipment', 'Equipment', null],
        ['CS_Common_Option_Abilities', 'Abilities', () => this.laOpts?.abilities()], ['CS_Common_Option_Marketplace', 'Marketplace', () => this.laOpts?.marketplace()],
        ['CS_Common_Option_Hovercraft', 'Hovercraft', null],
      ];
      for (const [n, title, f] of tabs) {
        const el = t.view.node(n)?.el;
        if (el) el.title = title;
        if (f) t.view.onClick(n, f); else t.view.disabled(n, true);
      }
      t.view.checked('CS_Common_Option_Hardlines', true);
    }
    if (!this.laEnter) {
      const e = (this.laEnter = new Win(this.host, 'hardline-la-enter', c, ['metal_frame_jackin', 'CS_Common_Button_Enter']));
      e.view.onClick('CS_Common_Button_Enter', () => this.enter());
    }
    this.la.show(true); this.laTabs.show(true); this.laEnter.show(true);
    this.render();
    return true;
  }
  /** "Jack into the Matrix": 80 ff for the selected hardline. */
  enter() {
    const s = this.model.selected, o = this.laOpts;
    if (!s || !o) return false;
    this.closeLoadingArea();
    o.enter(s);
    return true;
  }
  closeLoadingArea() { this.la?.show(false); this.laTabs?.show(false); this.laEnter?.show(false); this.laOpts = null; }

  // ---------------------------------------------------------------- the exit prompt (80 fb)
  /** The stock Yes/No box; false when the install has no MessageBox.uia (the caller falls back). */
  async exitPrompt(toLoadingArea: boolean, yes: () => void, no: () => void): Promise<boolean> {
    if (!(await this.host.layout('messageBox'))) return false;
    const { title, text } = exitPromptText(toLoadingArea, (id) => this.hud.data.str(id));
    this.prompt?.show(false);
    const gen = ++this.promptGen;
    void confirmBox(this.host, title, text, false, { onOpen: (w) => { this.prompt = w; } }).then((v) => {
      if (gen !== this.promptGen) return; // closed by the session (a new world, another prompt)
      this.prompt = null;
      if (v) yes(); else no();
    });
    return true;
  }
  closePrompt() { this.promptGen++; this.prompt?.show(false); this.prompt = null; }

  closeAll() { this.closeMenu(); this.closeSelection(); this.closeLoadingArea(); this.closePrompt(); }

  // ---------------------------------------------------------------- the tree, the map and the description (both layouts)
  private active(): Win | null { return this.inGame?.isOpen ? this.inGame : this.la?.isOpen ? this.la : null; }

  private bindTree(w: Win) {
    for (const [n, dx, dy] of [['Hardline_Button_MapNavWest', -1, 0], ['Hardline_Button_MapNavEast', 1, 0], ['Hardline_Button_MapNavNorth', 0, -1], ['Hardline_Button_MapNavSouth', 0, 1]] as const) {
      w.view.onClick(n, () => { this.model.pan(dx, dy); this.drawMap(); });
    }
    w.view.onClick('Hardline_Button_MapNavZoomIn', () => { this.model.zoom(1); this.drawMap(); });
    w.view.onClick('Hardline_Button_MapNavZoomOut', () => { this.model.zoom(-1); this.drawMap(); });
  }

  render() {
    const w = this.active();
    if (!w) return;
    const m = this.model, hud = this.hud;
    const tree = listIn(w, 'Hardline_TreeList', 'Hardline_Slider');
    tree.replaceChildren(...m.rows().map((r) => {
      if (r.kind === 'district') {
        // The city's own name (its atlas.xml page header: Richland, Downtown, International)
        const p = this.page(r.logical), name = (p && hud.data.str(p.header)) || r.name;
        const el = row(hud, `${r.open ? '-' : '+'} ${name}`, { color: colorOf(hud, 'Text_TitleBar', '#9cf'), onclick: () => { m.toggle(r.logical); this.render(); } });
        el.classList.add('hl-row-district');
        el.dataset.logical = String(r.logical);
        return el;
      }
      const el = row(hud, r.name, { selected: r.selected, color: r.here ? colorOf(hud, 'Text_Disabled', '#999') : undefined, title: `${r.name} (${r.id})`, onclick: () => { m.select(r.logical, r.id); this.render(); } });
      el.classList.add('hl-row-hardline');
      el.dataset.logical = String(r.logical);
      el.dataset.hardline = String(r.id);
      return el;
    }));
    const label = w === this.inGame ? (this.sel?.fromName ?? '') : (m.entry(m.selected)?.name ?? '');
    w.view.text('Hardline_Label_Hardline', label);
    if (w === this.la) this.laEnter?.view.disabled('CS_Common_Button_Enter', !m.selected);
    const page = this.page(m.map.logical);
    const desc = listIn(w, 'CS_Common_Text_Desc', 'CS_Common_Slider_Desc');
    const d = m.district(m.map.logical);
    desc.replaceChildren(row(hud, `${(page && hud.data.str(page.header)) ?? d?.name ?? ''}`, { color: colorOf(hud, 'Text_TitleBar', '#9cf') }));
    const body = page ? hud.data.str(page.description) : undefined;
    if (body) { const p = document.createElement('div'); p.className = 'uia-row s8-row'; p.style.whiteSpace = 'normal'; p.textContent = body; desc.append(p); }
    this.drawMap();
  }

  private page(logical: number): AtlasPage | undefined { return this.hud.data.atlas.find((p) => p.mapId === DISTRICT_PAGE[logical]); }

  /** Hardline_Image_Map: the district's atlas page with its hardlines (selected yellow, where you stand green). */
  drawMap() {
    const w = this.active();
    const node = w?.view.node('Hardline_Image_Map');
    if (!w || !node) return;
    const W = node.w.w, H = node.w.h;
    let c = node.el.querySelector<HTMLCanvasElement>(':scope > canvas.hl-map');
    if (!c) {
      c = document.createElement('canvas');
      c.className = 'hl-map';
      c.width = W; c.height = H;
      c.addEventListener('click', (e) => this.mapClick(e, c!));
      node.el.append(c);
    }
    this.mapCanvas = c;
    const g = c.getContext('2d');
    if (!g) return;
    g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    const m = this.model, page = this.page(m.map.logical);
    if (!page) return;
    if (this.mapImg?.rid !== page.imageId) {
      const rid = page.imageId;
      this.mapImg = { rid };
      void this.hud.data.image(rid).then((img) => { if (this.mapImg?.rid === rid) { this.mapImg.img = img; this.drawMap(); } });
    }
    const [u0, v0, span] = m.view();
    const img = this.mapImg?.img;
    if (img) g.drawImage(img, u0 * img.width, v0 * img.height, span * img.width, span * img.height, 0, 0, W, H);
    for (const p of this.dots()) {
      g.fillStyle = p.here ? '#40ff40' : p.selected ? '#ffe070' : '#cfe';
      g.strokeStyle = '#000';
      const s = p.selected || p.here ? 7 : 5;
      g.fillRect(p.x - s / 2, p.y - s / 2, s, s); g.strokeRect(p.x - s / 2, p.y - s / 2, s, s);
    }
  }
  /** The map's hardline markers in canvas pixels. */
  dots() {
    const m = this.model, page = this.page(m.map.logical), d = m.district(m.map.logical), node = this.active()?.view.node('Hardline_Image_Map');
    if (!page || !d || !node) return [];
    const [u0, v0, span] = m.view();
    return d.hardlines.filter((h) => h.pos).map((h) => {
      const [u, v] = worldToPage(page, h.pos![0], h.pos![2]);
      return { id: h.id, x: ((u - u0) / span) * node.w.w, y: ((v - v0) / span) * node.w.h, selected: m.selected?.logical === d.logical && m.selected.hardline === h.id, here: m.from?.logical === d.logical && m.from.hardline === h.id };
    });
  }
  private mapClick(e: MouseEvent, c: HTMLCanvasElement) {
    const r = c.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * c.width, y = ((e.clientY - r.top) / r.height) * c.height;
    const best = this.dots().map((p) => ({ p, d: Math.hypot(p.x - x, p.y - y) })).sort((a, b) => a.d - b.d)[0];
    if (best && best.d <= 8) { this.model.select(this.model.map.logical, best.p.id); this.render(); }
  }

  /** After the HUD's view changed (css -> uia): the windows are drawn again with its context. */
  private redraw() {
    const booth = this.booth, sel = this.sel, la = this.laOpts, model = { selected: this.model.selected, open: [...this.model.open], map: { ...this.model.map } };
    for (const w of [this.menu, this.inGame, this.la, this.laTabs, this.laEnter]) w?.show(false);
    this.menu = this.inGame = this.la = this.laTabs = this.laEnter = null;
    this.mapCanvas = null;
    const restore = () => { this.model.selected = model.selected; for (const l of model.open) this.model.open.add(l); this.model.map = model.map; this.render(); };
    if (booth) void this.openBooth(booth);
    if (sel) void this.openSelection(sel).then(restore);
    if (la) void this.openLoadingArea(la).then(restore);
  }

  destroy() { this.closeAll(); for (const f of this.offs) f(); this.offs = []; }
}

export type { BoothAction, HlDistrict, HlRef };
