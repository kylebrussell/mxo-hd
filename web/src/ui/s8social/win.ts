/**
 * Lane C windows: the client's own .uia layouts (Vendor, Trading, Compile, Crew, CrewCreate, Faction, FactionCreate,
 * MissionTeamManagement, DepositWithdraw, TextEntry_Dialog, MessageBox, Quantity), rendered with the HUD's art and
 * fonts (`hud.skin.ctx`) and placed through `hud.addPanel` (dragged by their own Move bars). Layout rids are fixed,
 * as for the HUD's own layouts (rezmap.lta paths in docs/STAGE8-SOCIAL.md), and checked by their root name.
 */
import type { AssetStore } from '../../assets';
import { parseUia, type UiaLayout } from '../../formats/uia';
import type { Hud } from '../index';
import { UiArt } from '../uia/art';
import { UIA_CSS, layoutTextures, renderUia, type UiaCtx, type UiaView } from '../uia/render';

export const S8_LAYOUTS = {
  vendor: { rid: 0x60000036, root: 'Vendor_Base' },
  trading: { rid: 0x02000023, root: 'Trading_Window' },
  compile: { rid: 0x5e000022, root: 'Crafting_BG' },
  crew: { rid: 0x02000004, root: 'Crew_Base' },
  crewCreate: { rid: 0x0200001e, root: 'Crew_Base' },
  faction: { rid: 0x0200000a, root: 'Faction_Base' },
  factionCreate: { rid: 0x02000073, root: 'Faction_Base' },
  factionMembers: { rid: 0x02000021, root: 'Faction_Window_RightBase' },
  team: { rid: 0x02000022, root: 'MissionBase_Base' },
  bank: { rid: 0x02000074, root: 'Bank_Base' },
  textEntry: { rid: 0x02000072, root: 'TextEntry_Base' },
  messageBox: { rid: 0x02000098, root: 'MB_BG' },
  quantity: { rid: 0x60000049, root: 'MiniObj_Frame' },
} as const;
export type S8Layout = keyof typeof S8_LAYOUTS;

export interface WinHost {
  hud: Hud;
  store: AssetStore;
  /** The .uia context: the HUD's when its uia view is up, else our own (art without the bitmap fonts). */
  ctx(): UiaCtx;
  layout(key: S8Layout): Promise<UiaLayout | null>;
}

let cssInjected = false;
/** Our own context for the CSS HUD (the uia view brings its own). */
export function ownCtx(store: AssetStore, str: (id: number) => string | undefined): UiaCtx {
  if (!cssInjected && typeof document !== 'undefined') { const s = document.createElement('style'); s.textContent = UIA_CSS + S8_CSS; document.head.append(s); cssInjected = true; }
  return { art: new UiArt(store, null), str, color: () => undefined };
}

export function layoutLoader(store: AssetStore) {
  const cache = new Map<S8Layout, Promise<UiaLayout | null>>();
  return (key: S8Layout) => {
    let p = cache.get(key);
    if (!p) {
      const d = S8_LAYOUTS[key];
      p = (async () => {
        if (!store.has(d.rid)) return null;
        const l = parseUia(await store.read(d.rid));
        return l.roots.some((r) => r.name === d.root) ? l : null;
      })().catch(() => null);
      cache.set(key, p);
    }
    return p;
  };
}

/** One placed window over a layout. */
export class Win {
  view: UiaView;
  isOpen = false;
  private remove: (() => void) | null = null;
  onClose?: () => void;
  constructor(readonly host: WinHost, readonly id: string, layout: UiaLayout, roots?: string[]) {
    const ctx = host.ctx();
    void ctx.art.preload(layoutTextures(layout)).then(() => this.redrawArt?.());
    this.view = renderUia(layout, ctx, 's8-' + id, roots);
    this.view.el.classList.add('s8-win');
  }
  /** Re-render hook once late art arrives (set by windows that need it). */
  redrawArt?: () => void;
  show(v = true) {
    if (v === this.isOpen) return;
    this.isOpen = v;
    if (v) {
      this.remove = this.host.hud.addPanel('s8-' + this.id, this.view.el, { rect: this.view.box, frame: false, grip: '.uia-move' });
      // Layout children may reach past their root's rect (Trading's Clear/Cancel bar): no scrollbars, let them show.
      const body = this.view.el.parentElement;
      if (body) { body.style.overflow = 'visible'; body.style.pointerEvents = 'none'; }
      if (document.pointerLockElement) document.exitPointerLock();
    } else { this.remove?.(); this.remove = null; this.onClose?.(); }
  }
  toggle() { this.show(!this.isOpen); }
  /** Close buttons and any other widgets that just close. */
  closeOn(...names: string[]) { for (const n of names) this.view.onClick(n, () => this.show(false)); }
}

/** A list row: text in the client's font when the HUD has it, an optional icon, selection and clicks. */
export function row(hud: Hud, text: string, o: { color?: string; selected?: boolean; icon?: string; right?: string; onclick?: () => void; ondblclick?: () => void; title?: string } = {}): HTMLElement {
  const r = document.createElement('div');
  r.className = 'uia-row s8-row' + (o.selected ? ' sel' : '');
  if (o.title) r.title = o.title;
  if (o.icon) { const i = document.createElement('span'); i.className = 'uia-icon'; i.style.backgroundImage = `url("${o.icon}")`; r.append(i); }
  const t = document.createElement('span');
  t.className = 's8-grow';
  writeText(hud, t, text, o.color);
  r.append(t);
  if (o.right) { const x = document.createElement('span'); writeText(hud, x, o.right, o.color); r.append(x); }
  if (o.onclick) r.addEventListener('click', o.onclick);
  if (o.ondblclick) r.addEventListener('dblclick', o.ondblclick);
  return r;
}
export function writeText(hud: Hud, el: HTMLElement, text: string, color?: string) {
  const skin = hud.skin;
  if (skin?.text) skin.text(el, text, { color: color ?? skin.color('Text_Normal', '#fff') });
  else { el.textContent = text; if (color) el.style.color = color; }
}
export const colorOf = (hud: Hud, name: string, fallback = '#fff') => hud.skin?.color(name, fallback) ?? fallback;

/** A list widget's content element, scrolled by its layout slider when there is one. */
export function listIn(w: Win, list: string, slider?: string): HTMLElement {
  const el = w.view.content(list, 'uia-list s8-list')!;
  if (slider && !el.dataset.bound) { el.dataset.bound = '1'; w.view.bindScroll(slider, el); }
  return el;
}

/** Number formatting as the client shows information amounts. */
export const fmtInfo = (n: number) => Math.round(n).toLocaleString('en-US');

export const S8_CSS = `
.s8-row { min-height: 16px; }
.s8-row .s8-grow { flex: 1; min-width: 0; overflow: hidden; }
.s8-list { padding: 2px; }
.s8-head { padding: 3px 3px 1px; opacity: .85; }
.s8-win .uia-input { pointer-events: auto; }
.s8-actions { display: flex; gap: 2px; padding: 1px 3px 3px 12px; pointer-events: auto; }
.s8-actions .uia-artbtn { margin: 0 !important; }
.s8-emotes { display: flex; flex-wrap: wrap; gap: 2px; padding: 3px; }
.s8-emotes .s8-chip { padding: 1px 5px; border: 1px solid rgba(64, 255, 64, .3); background: rgba(0, 0, 0, .45); cursor: pointer; }
.s8-emotes .s8-chip:hover { border-color: rgba(64, 255, 64, .8); }
`;
