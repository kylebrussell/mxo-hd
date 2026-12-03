/**
 * The 3D world right-click `PopupMenu.uia` window (`client.dll 0x620a28a0` / `0x620a18e0`), backed by the install's
 * own `PopupMenu.uia` (`Popup_Frame`, rid `0x020000a1`).
 */
import type { AssetStore } from '../../assets';
import type { UiaLayout } from '../../formats/uia';
import type { Hud } from '../index';
import type { UiaCtx } from '../uia/render';
import { S8_CSS, Win, colorOf, layoutLoader, ownCtx, row, type WinHost } from '../s8social/win';
import { layoutTextures } from '../uia/render';
import { layoutByRid } from './mount';
import {
  WORLD_MENU_LAYOUT,
  placeWorldMenu,
  worldMenuFrameSize,
  type WorldMenuAction,
  type WorldMenuItem,
  type WorldMenuTarget,
} from './world-menu';

const CSS = `
.wmenu-list { display: flex; flex-direction: column; gap: 0; overflow: hidden !important; }
.wmenu-row { height: 22px; min-height: 22px; box-sizing: border-box; padding: 0 8px; display: flex; align-items: center; cursor: pointer; }
.wmenu-row:hover { background: rgba(140, 210, 175, 0.22); }
.wmenu-disabled { opacity: 0.55; cursor: default; }
.wmenu-disabled:hover { background: transparent; }
`;
let cssDone = false;

export interface WorldMenuEntryInfo {
  action: WorldMenuAction;
  fourcc: string;
  text: string;
  enabled: boolean;
}

export class WorldMenuWindow {
  readonly host: WinHost;
  private menu: Win | null = null;
  private layout: () => Promise<UiaLayout | null>;
  private offs: (() => void)[] = [];
  private currentTarget: WorldMenuTarget | null = null;
  private currentItems: WorldMenuEntryInfo[] = [];

  constructor(readonly hud: Hud, store: () => AssetStore | undefined) {
    if (!cssDone && typeof document !== 'undefined') {
      const s = document.createElement('style');
      s.textContent = S8_CSS + CSS;
      document.head.append(s);
      cssDone = true;
    }
    let own: UiaCtx | null = null;
    let s8: ReturnType<typeof layoutLoader> | null = null;
    this.host = {
      hud,
      get store() { return store()!; },
      ctx: () => hud.skin?.ctx ?? (own ??= ownCtx(store()!, (id) => hud.data.str(id))),
      layout: (k) => { const st = store(); if (!st) return Promise.resolve(null); s8 ??= layoutLoader(st); return s8(k); },
    };
    this.layout = layoutByRid(store, WORLD_MENU_LAYOUT);
    this.offs.push(hud.onViewChange(() => { this.close(); this.menu = null; }));
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && this.open) {
        e.preventDefault();
        e.stopImmediatePropagation();
        this.close();
      }
    };
    const outside = (e: PointerEvent) => {
      if (!this.open || !this.menu) return;
      const t = e.target as Node | null;
      if (t && this.menu.view.el.contains(t)) return;
      this.close();
    };
    addEventListener('keydown', esc, true);
    addEventListener('pointerdown', outside, true);
    this.offs.push(() => {
      removeEventListener('keydown', esc, true);
      removeEventListener('pointerdown', outside, true);
    });
  }

  get open(): boolean { return !!this.menu?.isOpen; }
  get target(): WorldMenuTarget | null { return this.open ? this.currentTarget : null; }
  get view() { return this.menu?.view ?? null; }

  items(): WorldMenuEntryInfo[] {
    return this.open ? this.currentItems.map((x) => ({ ...x })) : [];
  }

  async openAt(
    target: WorldMenuTarget,
    items: readonly WorldMenuItem[],
    cursor: { x: number; y: number },
    onPick: (item: WorldMenuItem) => void,
  ): Promise<boolean> {
    if (!items.length) { this.close(); return false; }
    const l = await this.layout();
    if (!l) return false;
    if (!this.menu) {
      await this.host.ctx().art.preload(layoutTextures(l));
      this.menu = new Win(this.host, 'world-context-menu', l, [WORLD_MENU_LAYOUT.root]);
      this.menu.view.show('Popup_Icon_More', false);
    }
    if (this.menu.isOpen) this.menu.show(false);
    const resolved = items.map((item) => ({
      item,
      label: this.hud.data.str(item.str) ?? item.fallback,
    }));
    const size = worldMenuFrameSize(resolved.map((x) => x.label));
    if (this.menu.view.box.w !== size.w || this.menu.view.box.h !== size.h) {
      this.menu.view.resize('Popup_Frame', size.w, size.h);
      this.menu.view.el.style.width = size.w + 'px';
      this.menu.view.el.style.height = size.h + 'px';
    }
    const pos = placeWorldMenu(cursor, size, { w: window.innerWidth, h: window.innerHeight });
    this.menu.view.box.x = pos.x;
    this.menu.view.box.y = pos.y;
    this.menu.view.box.w = size.w;
    this.menu.view.box.h = size.h;
    const list = this.menu.view.content('Popup_List', 'uia-list wmenu-list')!;
    list.replaceChildren(...resolved.map(({ item, label }) => {
      const r = row(this.hud, label, {
        color: colorOf(this.hud, item.enabled ? 'Text_Normal' : 'Text_Disabled', item.enabled ? '#e8f4ec' : '#888'),
        onclick: item.enabled ? () => { this.close(); onPick(item); } : undefined,
      });
      r.classList.add('wmenu-row');
      if (!item.enabled) {
        r.classList.add('wmenu-disabled');
        r.setAttribute('aria-disabled', 'true');
      }
      r.dataset.action = item.action;
      r.dataset.fourcc = item.fourcc;
      r.dataset.label = label;
      r.setAttribute('aria-label', label);
      return r;
    }));
    this.currentTarget = target;
    this.currentItems = resolved.map(({ item, label }) => ({
      action: item.action, fourcc: item.fourcc, text: label, enabled: item.enabled,
    }));
    this.menu.view.el.title = target.name;
    this.menu.show(true);
    // Position the outer HUD panel wrapper at exact viewport cursor pixels (client.dll 0x620a28f2).
    const panelEl = this.menu.view.el.parentElement?.closest<HTMLElement>('.uia-view');
    if (panelEl) {
      panelEl.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
      panelEl.style.left = '0px';
      panelEl.style.top = '0px';
    }
    return true;
  }

  /** Clicks a row by action id (returns true if found and enabled). */
  clickAction(action: WorldMenuAction): boolean {
    if (!this.open || !this.menu) return false;
    const el = this.menu.view.el.querySelector<HTMLElement>(`.wmenu-row[data-action="${action}"]`);
    if (!el || el.getAttribute('aria-disabled') === 'true') return false;
    el.click();
    return true;
  }

  close() {
    this.currentTarget = null;
    this.currentItems = [];
    this.menu?.show(false);
  }

  destroy() {
    this.close();
    for (const f of this.offs) f();
    this.offs = [];
    this.menu = null;
  }
}
