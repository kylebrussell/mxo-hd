/**
 * The bag's split path in the client's own windows (./split.ts has the rules and their client.dll addresses):
 * right-click a stack → PopupMenu.uia "Split Quantity..." → "Choose Amount" (DepositWithdraw.uia) → OK puts the amount
 * on the cursor → click a bag slot, or the bag page's empty space, to send 68. Escape, a right click or a click outside
 * the inventory drops the split back (nothing is sent).
 */
import type { UiaModuleHost } from '../uia/modules';
import type { UiaView } from '../uia/render';
import type { ItemsContext } from './context';
import { h } from '../dom';
import { AmountEntry, CHOOSE_AMOUNT_LAYOUT, ITEM_MENU_LAYOUT, SPLIT_FALLBACK, SPLIT_STR, canSplit, pageDropTarget, slotDropTarget, type SplitCarry } from './split';

const CSS = `
.split-rows { padding: 2px; }
.split-row { display: flex; align-items: center; padding: 1px 4px; cursor: pointer; text-shadow: 0 0 2px #000; }
.split-row:hover { background: rgba(64, 255, 64, .12); }
.split-carry { position: fixed; z-index: 50; width: 32px; height: 32px; pointer-events: none; transform: translate(-50%, -50%);
  background: center / 100% 100% no-repeat; outline: 1px solid rgba(255, 224, 112, .8); zoom: var(--mxo-ui-scale, 1); }
.split-carry .uia-count { position: absolute; right: 1px; bottom: 0; }
.uia-cell.split-src { outline: 1px dashed #ffe070 !important; }
`;
let cssDone = false;

export interface SplitInventory {
  /** The bag page showing (0-based) and its slots. */
  page(): readonly number[];
  /** The inventory's placed view (clicks outside it drop the split back). */
  view: UiaView;
  render(): void;
  icon(slot: number): string | undefined;
}

export interface PopupMenuEntry {
  action: string;
  text: string;
  fourcc?: string;
  onClick(): void;
}

export function buildSplit(host: UiaModuleHost, cx: ItemsContext, inv: SplitInventory) {
  if (!cssDone) { document.head.append(h('style', {}, CSS)); cssDone = true; }
  const { state } = cx.core;
  const S = (k: 'menu' | 'title' | 'total' | 'amount') => host.str(SPLIT_STR[k]) ?? SPLIT_FALLBACK[k];
  const mountIf = (key: string, root: string, id: string, movable: boolean) => {
    const l = host.layout(key);
    if (!l) return undefined;
    try { return host.mount(l, [root], { id, visible: false, movable }); } catch (e) { console.warn('[split]', id, e); return undefined; }
  };
  const menuV = mountIf(ITEM_MENU_LAYOUT.key, ITEM_MENU_LAYOUT.root, 'itemMenu', false);
  const amountV = mountIf(CHOOSE_AMOUNT_LAYOUT.key, CHOOSE_AMOUNT_LAYOUT.root, 'chooseAmount', true);
  menuV?.show('Popup_Icon_More', false);

  let menuSlot: number | null = null;
  let menuActive = false;
  let currentEntries: { action: string; text: string; fourcc?: string }[] = [];
  let entry: AmountEntry | null = null;
  let entrySlot: number | null = null;
  let carry: SplitCarry | null = null;
  let carryEl: HTMLElement | null = null;
  const sent: { source: number; dest: number; amount: number; at: number }[] = [];

  // ---------------------------------------------------------------- PopupMenu.uia
  function openEntries(entries: PopupMenuEntry[], at?: { x: number; y: number }): boolean {
    if (!entries.length || !menuV) return false;
    cancel();
    menuActive = true;
    menuSlot = null;
    currentEntries = entries.map((e) => ({ action: e.action, text: e.text, fourcc: e.fourcc }));
    const list = menuV.content('Popup_List', 'uia-list split-rows')!;
    const rows = entries.map((item) => {
      const r = h('div', {
        class: 'split-row',
        onclick: () => { closeMenu(); item.onClick(); },
      });
      r.dataset.action = item.action;
      if (item.fourcc) r.dataset.fourcc = item.fourcc;
      r.append(host.txt(item.text, host.color('Text_Normal', '#fff')));
      return r;
    });
    list.replaceChildren(...rows);
    menuV.show('Popup_Icon_More', false);
    // Size Popup_Frame/Popup_BG/Popup_List to fit the entry count (client.dll 0x6207bcce: 22 px per row).
    const rowH = 22;
    const listH = Math.max(rowH, entries.length * rowH + 4);
    const frameH = listH + 14;
    const frame = menuV.node('Popup_Frame')?.el;
    const bg = menuV.node('Popup_BG')?.el;
    const listNode = menuV.node('Popup_List')?.el;
    if (frame) frame.style.height = frameH + 'px';
    if (bg) bg.style.height = (frameH - 6) + 'px';
    if (listNode) listNode.style.height = listH + 'px';
    menuV.el.style.height = frameH + 'px';
    host.setVisible('itemMenu', true);
    host.front('itemMenu');
    if (at) placeAt(menuV.el, at);
    return true;
  }
  function openMenu(slot: number, at?: { x: number; y: number }) {
    const it = state.inventory.get(slot);
    if (!canSplit(slot, it)) return false;
    cancel();
    if (!menuV) return choose(slot); // no PopupMenu.uia in this install: straight to the amount
    menuSlot = slot;
    return openEntries([{ action: 'split', fourcc: 'Insq', text: S('menu'), onClick: () => choose(slot) }], at);
  }
  function closeMenu() { menuSlot = null; menuActive = false; currentEntries = []; host.setVisible('itemMenu', false); }
  /** The stock menu opens at the mouse (0x6207c790 gets the click's position). */
  function placeAt(el: HTMLElement, at: { x: number; y: number }) {
    const parent = el.parentElement;
    if (!parent) return;
    const r = parent.getBoundingClientRect();
    const s = parent.offsetWidth ? r.width / parent.offsetWidth : 1;
    const w = el.offsetWidth, hh = el.offsetHeight;
    const x = Math.max(0, Math.min((at.x - r.left) / s, parent.offsetWidth - w));
    const y = Math.max(0, Math.min((at.y - r.top) / s, parent.offsetHeight - hh));
    el.style.transform = `translate(${x}px, ${y}px)`;
  }

  // ---------------------------------------------------------------- Choose Amount (DepositWithdraw.uia)
  function choose(slot: number) {
    const it = state.inventory.get(slot);
    if (!canSplit(slot, it)) return false;
    entry = new AmountEntry(it!.count);
    entrySlot = slot;
    if (!amountV) return false;
    amountV.text('Bank_Title', S('title'), host.color('Text_TitleBar', '#9cf'));
    amountV.text('Bank_Label_Balance', S('total'));
    amountV.text('Bank_Label_Deposit', S('amount'));
    renderAmount();
    host.setVisible('chooseAmount', true);
    host.front('chooseAmount');
    const input = amountV.node('Bank_Edit_DepositAmount')?.input;
    setTimeout(() => { input?.focus(); input?.select(); }, 0);
    return true;
  }
  const count = (n: number) => host.str(SPLIT_STR.count, n) ?? n.toLocaleString();
  function renderAmount() {
    if (!amountV || !entry) return;
    amountV.text('Bank_Label_BalanceAmount', count(entry.total));
    const input = amountV.node('Bank_Edit_DepositAmount')?.input;
    if (input && input.value !== String(entry.amount)) input.value = String(entry.amount);
    amountV.disabled('Bank_Button_OK', entry.amount > entry.total);
  }
  function closeAmount() { entry = null; entrySlot = null; host.setVisible('chooseAmount', false); }
  /** OK (CICQ): the amount goes on the cursor; 0 puts nothing there. */
  function ok() {
    if (!entry || entrySlot == null) return false;
    const it = state.inventory.get(entrySlot);
    const amount = entry.amount, source = entrySlot;
    closeAmount();
    if (!amount || !it) return false;
    startCarry({ source, amount, goid: it.goid });
    return true;
  }
  if (amountV) {
    amountV.onClick('Bank_Button_OK', () => ok());
    for (const b of ['Bank_Button_Cancel', 'Bank_Button_Close']) amountV.onClick(b, () => closeAmount());
    amountV.onClick('Bank_Button_Up', (e) => { entry?.up(e.shiftKey, e.ctrlKey); renderAmount(); });
    amountV.onClick('Bank_Button_Down', (e) => { entry?.down(e.shiftKey, e.ctrlKey); renderAmount(); });
    const input = amountV.node('Bank_Edit_DepositAmount')?.input;
    if (input) {
      input.inputMode = 'numeric';
      input.addEventListener('input', () => { entry?.typed(input.value); renderAmount(); });
      input.addEventListener('keydown', (e) => {
        e.stopPropagation(); // typing digits must not move the character
        if (e.key === 'Enter') ok();
        else if (e.key === 'Escape') closeAmount();
        else if (e.key === 'ArrowUp') { e.preventDefault(); entry?.up(e.shiftKey, e.ctrlKey); renderAmount(); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); entry?.down(e.shiftKey, e.ctrlKey); renderAmount(); }
      });
    }
  }

  // ---------------------------------------------------------------- the split on the cursor
  const follow = (e: PointerEvent) => { if (carryEl) { carryEl.style.left = e.clientX / zoom() + 'px'; carryEl.style.top = e.clientY / zoom() + 'px'; } };
  const zoom = () => Number(getComputedStyle(document.documentElement).getPropertyValue('--mxo-ui-scale')) || 1;
  const outside = (e: PointerEvent) => {
    if (menuActive && menuV && !menuV.el.contains(e.target as Node)) closeMenu();
    if (carry && !inv.view.el.contains(e.target as Node)) cancel();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    if (carry) cancel();
    if (menuActive) { e.preventDefault(); e.stopImmediatePropagation(); closeMenu(); }
  };
  const rightClick = (e: MouseEvent) => { if (carry) { e.preventDefault(); e.stopPropagation(); cancel(); } };
  addEventListener('pointermove', follow, true);
  addEventListener('pointerdown', outside, true);
  addEventListener('keydown', key, true);
  addEventListener('contextmenu', rightClick, true);

  function startCarry(c: SplitCarry) {
    carry = c;
    carryEl?.remove();
    carryEl = h('div', { class: 'split-carry' });
    const icon = inv.icon(c.source);
    if (icon) carryEl.style.backgroundImage = `url("${icon}")`;
    const n = host.txt(String(c.amount), '#fff', 1);
    n.classList.add('uia-count');
    carryEl.append(n);
    const r = inv.view.el.getBoundingClientRect();
    carryEl.style.left = (r.left + r.width / 2) / zoom() + 'px';
    carryEl.style.top = (r.top + r.height / 2) / zoom() + 'px';
    document.body.append(carryEl);
    inv.render();
  }
  function cancel() { carry = null; carryEl?.remove(); carryEl = null; inv.render(); }
  function send(dest: number) {
    const c = carry!;
    cancel();
    sent.push({ source: c.source, dest, amount: c.amount, at: performance.now() });
    cx.send.split(c.source, c.amount, dest);
  }
  /** A click on a bag or paper-doll slot while carrying: true when the click was ours. */
  function dropOnSlot(slot: number) {
    if (!carry) return false;
    const d = slotDropTarget(slot, carry.source);
    if (d == null) cancel(); else send(d);
    return true;
  }
  /** A click on the bag page's empty space while carrying. */
  function dropOnPage() {
    if (!carry) return false;
    const d = pageDropTarget(inv.page(), carry.source, (s) => state.inventory.get(s));
    if (d == null) cancel(); else send(d);
    return true;
  }

  return {
    openMenu, openEntries, closeMenu, choose, ok, cancel, dropOnSlot, dropOnPage,
    get carry() { return carry; },
    get entry() { return entry; },
    get menuOpen() { return menuActive; },
    menuItems: () => currentEntries.slice(),
    get amountOpen() { return entry != null; },
    menuView: menuV, amountView: amountV,
    /** The 68s this window sent (for checks). */
    sent,
    renderAmount,
    dispose() {
      removeEventListener('pointermove', follow, true); removeEventListener('pointerdown', outside, true);
      removeEventListener('keydown', key, true); removeEventListener('contextmenu', rightClick, true);
      carryEl?.remove();
    },
  };
}
export type SplitWindow = ReturnType<typeof buildSplit>;
