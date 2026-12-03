/**
 * Stage 8 lane A windows in the client's own UI, registered with the .uia HUD (../uia/modules.ts) on import:
 *  - Inventory (Inventory.uia, with the paper doll): equip / unequip, moves, stacks, pills, recycle (./inventory.ts);
 *  - Abilities (InGame_Abilities.uia): the archive and loadout with the memory meter (./abilities.ts);
 *  - Upgrade (LevelUp.uia): ability upgrades and attribute allocation (./levelup.ts);
 *  - Loot (Container.uia): corpse loot (./loot.ts);
 *  - level-up feedback: the client's "You gain a level" line (already in chat), its advice window (81 8c), and the
 *    character window's Upgrade button (Status_Common `CUIButton-0`, LUOp) which opens the Upgrade window.
 * Everything is driven by server traffic only (./model.ts), and every action is a record from src/net/items.ts.
 */
import { registerUiaModule, type ModuleLayout, type ModuleWindow, type UiaModuleHost, type UiaModuleInstance } from '../uia/modules';
import { createItemsContext, type ItemsContext } from './context';
import { buildInventory } from './inventory';
import { buildAbilities } from './abilities';
import { buildLevelUp } from './levelup';
import { buildLoot } from './loot';
import { buildStorage } from './storage';
import { buildInfoPanel, INFO_PANEL_LAYOUT, type InfoPanelWindow } from './info-panel';
import type { PopupMenuEntry } from './split-window';
import { h } from '../dom';
import { CHOOSE_AMOUNT_LAYOUT, ITEM_MENU_LAYOUT } from './split';

/** Layouts beyond the HUD's own (inventory and abilities are HUD_LAYOUTS keys, mounted by key the same way). */
export const ITEM_LAYOUTS: ModuleLayout[] = [
  { key: 'loot', rid: 0x0200004b, file: 'Container', root: 'Container_BG' },
  { key: 'levelup', rid: 0xb2001642, file: 'LevelUp', root: 'LevelUp_MainFrame' },
  { key: 'levelupItem', rid: 0x020000bf, file: 'LevelUpAbilityListItem', root: 'BG' },
  { key: 'storage', rid: 0x280006aa, file: 'LoadingArea_CentralStorage_Items', root: 'Tan' },
  // The bag's split (./split.ts): the right-click menu and "Choose Amount", plus stock Details (InfoPanel.uia).
  { ...ITEM_MENU_LAYOUT }, { ...CHOOSE_AMOUNT_LAYOUT }, { ...INFO_PANEL_LAYOUT },
];

export interface ItemsWindows {
  cx: ItemsContext;
  inventory?: ReturnType<typeof buildInventory>;
  abilities?: ReturnType<typeof buildAbilities>;
  levelup?: ReturnType<typeof buildLevelUp>;
  loot?: ReturnType<typeof buildLoot>;
  storage?: ReturnType<typeof buildStorage>;
  infoPanel?: InfoPanelWindow;
  /** Opens the shared stock PopupMenu.uia (itemMenu) with custom entries (used by Inventory, Abilities, Loot, Vendor). */
  openItemMenu?: (entries: PopupMenuEntry[], at?: { x: number; y: number }) => boolean;
  closeItemMenu?: () => void;
  toasts: { at: number; text: string }[];
  /** Opens or closes one of the HUD's windows by name (the lane A ones too: storage, upgrade, loot). */
  toggle(name: string, open?: boolean): void;
}

/** The windows of the HUD that is showing (for e2e checks and evidence), or undefined. */
export let currentItems: ItemsWindows | undefined;

const ITEMS_CSS = `
.uia-doll.uia-filled { outline: 1px solid rgba(64, 255, 64, .35); }
.uia-doll.sel, .uia-cell.sel { outline: 1px solid #ffe070 !important; }
.uia-dropover { outline: 1px dashed #ffe070 !important; }
.uia-listitem.sel { background: rgba(64, 255, 64, .2); }
.mxo-items-toast { position: absolute; left: 50%; top: 150px; transform: translateX(-50%); pointer-events: none; text-align: center; padding: 6px 16px; background: rgba(0, 0, 0, .6); border: 1px solid rgba(64, 255, 64, .5); transition: opacity .6s; z-index: 5; max-width: 420px; }
`;
let cssIn = false;

function build(host: UiaModuleHost): UiaModuleInstance {
  if (!cssIn) { document.head.append(h('style', {}, ITEMS_CSS)); cssIn = true; }
  let queued = false;
  // A timer, not rAF: the windows (and the level-up feedback) must follow the server while the page is in the background too.
  const rerender = () => { if (!queued) { queued = true; setTimeout(() => { queued = false; render(); }, 16); } };
  const cx = createItemsContext(host.core, rerender);
  const w: ItemsWindows = { cx, toasts: [], toggle: (n, open) => host.toggle(n, open) };
  w.infoPanel = buildInfoPanel(host, cx);
  w.inventory = buildInventory(host, cx, w.infoPanel);
  const openMenu = (entries: PopupMenuEntry[], at?: { x: number; y: number }) => w.inventory?.split.openEntries(entries, at) ?? false;
  w.openItemMenu = openMenu;
  w.closeItemMenu = () => w.inventory?.split.closeMenu();
  w.levelup = buildLevelUp(host, cx);
  w.abilities = buildAbilities(host, cx, (id) => w.levelup?.open(id), w.infoPanel, openMenu);
  w.loot = buildLoot(host, cx, w.infoPanel, openMenu);
  w.storage = buildStorage(host, cx);
  // The inventory's way to central storage (the Loading Area's Equipment page in retail).
  const invBase = w.inventory?.view.node('Inventory_Info_BG');
  if (invBase && w.storage) {
    const b = host.button('Storage', () => host.toggle('storage'), 44, 16);
    Object.assign(b.style, { position: 'absolute', right: '2px', top: '-18px' });
    b.title = 'Central storage (Loading Area)';
    invBase.el.append(b);
  }

  // The character window's "Upgrade" button (LUOp) opens the Upgrade window.
  const status = host.view('statusCommon');
  if (status && w.levelup) {
    status.disabled('CUIButton-0', false);
    status.onClick('CUIButton-0', () => w.levelup!.open(undefined, 'attributes'));
  }

  // Level-up feedback: a toast over the screen with the client's own text.
  const toast = h('div', { class: 'mxo-items-toast' });
  toast.style.opacity = '0';
  document.querySelector('.mxo-hud-uia .uia-screen')?.append(toast);
  let seenLevels = cx.model.levelUps.length, seenAdvice = cx.model.advice.length, toastUntil = 0;
  const show = (text: string) => {
    w.toasts.push({ at: performance.now(), text });
    toast.replaceChildren(...text.split(/\r?\n/).map((t) => h('div', {}, host.txt(t, host.color('Text_Chat_System_Important', '#fd4')))));
    toast.style.opacity = '1';
    toastUntil = performance.now() + 6000;
  };
  function render() {
    const m = cx.model;
    for (; seenLevels < m.levelUps.length; seenLevels++) {
      const l = m.levelUps[seenLevels];
      const s = host.core.data.str(0x60000089) ?? 'You gain a level.';
      show(`Level ${l.to}\n${s}\n${m.attributePool().free} attribute points to spend (Character → Upgrade).`);
      status?.el.querySelector('[data-name="CUIButton-0"]')?.classList.add('uia-fx-pulse');
    }
    // The advice (81 8c) goes to the stock PDA message box (src/ui/parity/pda-box.ts), as client.dll shows it, not a toast.
    seenAdvice = m.advice.length;
    w.inventory?.render(); w.abilities?.render(); w.levelup?.render(); w.loot?.render(); w.storage?.render(); w.infoPanel?.render();
  }
  currentItems = w;
  (window as any).mxoItems = w;
  // The HUD's toggle (keys, compass buttons, host.toggle) shows and hides these by name.
  const windows: Record<string, ModuleWindow> = {};
  if (w.inventory) windows.inventory = w.inventory.win;
  if (w.abilities) windows.abilities = w.abilities.win;
  if (w.levelup) windows.upgrade = w.levelup.win;
  if (w.loot) windows.loot = w.loot.win;
  if (w.storage) windows.storage = w.storage.win;
  if (w.infoPanel) windows.infoPanel = w.infoPanel.win;
  return {
    windows,
    render,
    tick() {
      if (toastUntil && performance.now() > toastUntil) { toast.style.opacity = '0'; toastUntil = 0; }
      if (cx.notice && cx.notice.until < performance.now()) { cx.notice = null; w.inventory?.render(); }
    },
    close() { cx.dispose(); w.inventory?.split.dispose(); w.infoPanel?.dispose(); toast.remove(); if (currentItems === w) currentItems = undefined; },
  };
}

registerUiaModule({ id: 'items', layouts: ITEM_LAYOUTS, build });
