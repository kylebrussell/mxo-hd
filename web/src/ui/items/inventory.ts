/**
 * The inventory window (Inventory.uia, `Inventory_Base`): the paper doll's worn slots (Inventory_Hat … Inventory_Wep_Slot,
 * Inventory_Hack_Slot = server slots 0x61–0x6a), six bags of 16 (`Inventory_Option_Bag1..6`, server slots 1–96),
 * the selected item's name, Information, and the recycle button.
 *
 * Actions (all server-confirmed; the HUD state only follows the server's 65 / 5e / 5f / 69 records):
 *  - drag an item, or click it then click a target: bag → bag moves (65), bag → doll equips (63), doll → bag unequips (64),
 *    onto a stack of the same item merges (67);
 *  - double-click: a pill is used through the cast path (80 b9 with its slot), clothing and guns are equipped (63 auto),
 *    a worn item is taken off (64);
 *  - right-click a stack: the stock PopupMenu.uia "Split Quantity...", "Choose Amount" (DepositWithdraw.uia), then the
 *    amount rides the cursor until a bag slot or the page's empty space is clicked (68; ./split.ts, ./split-window.ts).
 *    Shift-click opens "Choose Amount" directly (ours, for a mouse without a right button);
 *  - the recycle button (Inventory_Button_Recycle): recycle the selected item (5d) after a second click.
 */
import type { ModuleWindow, UiaModuleHost } from '../uia/modules';
import { BAGS, bagSlots, EQUIP, PILLS, isWorn, type EquipName } from '../../net/items';
/** [parity] #27 the GoldenTicketRule flag (../install/gob-fields.ts STRING_FLAG_FIELDS). */
export const isTicket = (f: Record<string, number>) => !!(f['Info/GoldenTicketRule'] || f.GoldenTicketRule);
import type { ItemsContext } from './context';
import { h } from '../dom';
import { buildSplit } from './split-window';
import { canSplit } from './split';
import { bagOccupancy, bagTabFallback, bagTabStyle, inventoryInfoText, inventoryShortName } from './inventory-view';
import type { InfoPanelWindow } from './info-panel';
import { buildInventoryMenuItems, getVendorMenuBridge } from './item-menu';
import { itemMouseText } from './item-mousetext';
import { setMouseText } from '../uia/mouse-text';
import { abilityMouseText } from '../uia/toolbar-tooltips';

/** Paper doll widgets → worn slots. */
export const DOLL: Record<string, EquipName> = {
  Inventory_Hat: 'hat', Inventory_Glasses: 'glasses', Inventory_Shirt: 'shirt', Inventory_Gloves: 'gloves', Inventory_Coat: 'coat',
  Inventory_Pants: 'pants', Inventory_Leggings: 'leggings', Inventory_Shoes: 'shoes', Inventory_Wep_Slot: 'weapon', Inventory_Hack_Slot: 'hack',
};

export function buildInventory(host: UiaModuleHost, cx: ItemsContext, infoPanel?: InfoPanelWindow) {
  const { core } = cx;
  const { state, named } = core;
  const view = host.mount('inventory', ['Inventory_Base']);
  if (!view) return undefined;
  let bag = 0, sel: number | null = null, recycleArmed = 0, pinned = false;
  const dragType = 'application/x-mxo-slot';
  const select = (s: number | null) => { sel = s; recycleArmed = 0; render(); };

  /** Moving `from` onto `to`: merge onto the same item, else move / equip / unequip. */
  function drop(from: number, to: number) {
    if (from === to) return;
    const a = state.inventory.get(from), b = state.inventory.get(to);
    if (a && b && a.goid === b.goid && !isWorn(to) && !isWorn(from)) cx.send.merge(from, to);
    else if (b && !isWorn(to) && !isWorn(from)) { cx.notice = { text: 'That slot is taken (the server moves into free slots only).', until: performance.now() + 4000 }; render(); }
    else cx.send.move(from, to);
    select(null);
  }
  async function activate(s: number) {
    const it = state.inventory.get(s);
    if (!it) return;
    // [parity] #27 client.dll 0x621ed550 asks first whether the item is a mission ticket (GoldenTicketRule): 59 <slot>
    if (!isWorn(s) && isTicket(await cx.itemFields(it.goid).catch(() => ({})))) {
      if (state.inventory.get(s)?.goid === it.goid) cx.send.ticket(s);
      return;
    }
    if (isWorn(s)) cx.send.unequip(s);
    else if (PILLS[it.goid] || it.ability) cx.send.use(s);
    else cx.send.equip(s);
  }
  function bindSlot(el: HTMLElement, s: number) {
    el.draggable = true;
    el.dataset.slot = String(s);
    el.addEventListener('dragstart', (e) => { if (!state.inventory.has(s) || split?.carry) { e.preventDefault(); return; } e.dataTransfer!.setData(dragType, String(s)); e.dataTransfer!.effectAllowed = 'move'; });
    el.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes(dragType)) { e.preventDefault(); el.classList.add('uia-dropover'); } });
    el.addEventListener('dragleave', () => el.classList.remove('uia-dropover'));
    el.addEventListener('drop', (e) => { e.preventDefault(); el.classList.remove('uia-dropover'); const f = Number(e.dataTransfer!.getData(dragType)); if (f) drop(f, s); });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const it = state.inventory.get(s);
      if (!it) return;
      select(null);
      const vb = getVendorMenuBridge();
      const specs = buildInventoryMenuItems(s, it, {
        vendorOpen: !!vb?.isOpen,
        fields: cx.itemFieldsNow(it.goid),
      });
      if (!specs.length) return;
      const entries = specs.map((spec) => ({
        action: spec.action,
        fourcc: spec.fourcc,
        text: host.str(spec.stringId) ?? spec.fallback,
        onClick: () => {
          switch (spec.action) {
            case 'split': split?.choose(s); break;
            case 'unequip': cx.send.unequip(s); break;
            case 'details':
              if (it.ability) void infoPanel?.openAbility(it.ability.id, { level: it.ability.level });
              else void infoPanel?.openItem(it.goid, { slot: s, count: it.count });
              break;
            case 'recycle': cx.send.recycle(s); break;
            case 'appraise': vb?.appraise(s); break;
            case 'sell': vb?.sell(s); break;
            case 'activate': cx.send.use(s); break;
          }
        },
      }));
      if (!split?.openEntries(entries, { x: e.clientX, y: e.clientY }) && canSplit(s, it)) {
        split?.choose(s);
      }
    });
    el.addEventListener('click', (e) => {
      if (split?.dropOnSlot(s)) { e.stopPropagation(); return; }
      const it = state.inventory.get(s);
      if (e.shiftKey && canSplit(s, it)) { select(null); split?.choose(s); return; }
      if (sel != null && sel !== s && (state.inventory.has(sel))) drop(sel, s);
      else select(it ? (sel === s ? null : s) : null);
    });
    el.addEventListener('dblclick', () => activate(s));
  }

  const win: ModuleWindow = { ids: ['inventory'], render: () => render() };
  // The stock split: PopupMenu.uia → Choose Amount → the amount on the cursor → a slot or the page (68).
  const split = buildSplit(host, cx, { view, page: () => bagSlots(bag), render: () => render(), icon: (s) => itemName(s)?.icon });
  // A click on the page's empty space (between and around the cells) while a split rides the cursor.
  const list = view.node('Inventory_List')?.el;
  list?.addEventListener('click', (e) => { if (!(e.target as HTMLElement).closest('.uia-cell')) split.dropOnPage(); });
  view.onClick('Inventory_Button_Close', () => host.toggle('inventory', false));
  for (let b = 1; b <= BAGS; b++) view.onClick('Inventory_Option_Bag' + b, () => { bag = b - 1; render(); });
  const recycle = view.node('Inventory_Button_Recycle');
  if (recycle) recycle.el.title = 'Recycle the selected item (click twice)';
  view.onClick('Inventory_Button_Recycle', () => {
    if (sel == null || isWorn(sel)) return;
    if (recycleArmed && performance.now() - recycleArmed < 3000) { cx.send.recycle(sel); select(null); return; }
    recycleArmed = performance.now();
    cx.notice = { text: 'Click recycle again to turn it into Information.', until: recycleArmed + 3000 };
    render();
  });
  const pin = view.node('Inventory_Check_Pin');
  if (pin) {
    pin.el.title = 'Pin inventory window';
    view.onClick('Inventory_Check_Pin', () => { pinned = !pinned; render(); });
  }

  // Worn slots on the paper doll.
  const doll = new Map<number, HTMLElement>();
  for (const [w, name] of Object.entries(DOLL)) {
    const n = view.node(w);
    if (!n) continue;
    n.el.classList.add('uia-doll', 'uia-hit');
    n.el.style.pointerEvents = 'auto';
    bindSlot(n.el, EQUIP[name]);
    doll.set(EQUIP[name], n.el);
  }

  const itemName = (s: number) => {
    const it = state.inventory.get(s);
    return it ? (it.ability ? named('ability', it.ability.id) : named('item', it.goid)) : undefined;
  };
  const tipDeps = { str: (id: number) => host.str(id), abilityName: (id: number) => named('ability', id).name };
  function slotMouseText(it: NonNullable<ReturnType<typeof state.inventory.get>>, n: { name: string; icon?: string }) {
    if (it.ability) return abilityMouseText({ name: n.name, level: it.ability.level, fields: cx.fieldsNow(it.ability.id), str: tipDeps.str, icon: n.icon });
    return itemMouseText({ name: n.name, icon: n.icon, fields: cx.itemFieldsNow(it.goid), count: it.count, purityByte: it.purity, deps: tipDeps });
  }
  function paint(el: HTMLElement, s: number) {
    const it = state.inventory.get(s);
    const n = itemName(s);
    el.classList.toggle('sel', sel === s);
    el.classList.toggle('split-src', split.carry?.source === s);
    el.classList.toggle('uia-filled', !!it);
    el.title = n ? `${n.name}${it!.count > 1 ? ' ×' + it!.count : ''}${n.description ? '\n' + n.description : ''}\n${isWorn(s) ? 'double-click: take off' : PILLS[it!.goid] ? 'double-click: use' : 'double-click: equip'}` : isWorn(s) ? `${Object.entries(EQUIP).find(([, v]) => v === s)?.[0]} (empty)` : '';
    // MouseText.uia: the slot's stock tooltip record (viewinventory.cpp 0x620bee00 -> FormatTooltip 0x621eea70)
    setMouseText(el, it && n ? slotMouseText(it, n) : undefined);
    el.style.backgroundImage = n?.icon ? `url("${n.icon}")` : '';
    el.style.backgroundSize = '100% 100%';
    const key = `${it?.goid ?? 0}:${it?.count ?? 0}:${n?.icon ? 1 : 0}`;
    if (el.dataset.key === key) return;
    el.dataset.key = key;
    el.querySelectorAll(':scope > .uia-count, :scope > .uia-celltxt').forEach((x) => x.remove());
    if (it && !n?.icon) el.append(h('span', { class: 'uia-celltxt' }, n?.name ?? String(it.goid)));
    if (it && it.count > 1) { const c = host.txt(String(it.count), '#fff', 1); c.classList.add('uia-count'); el.append(c); }
  }

  const cells: HTMLElement[] = [];
  function render() {
    if (!host.isVisible('inventory')) return;
    // ViewInventory::UpdateBagColors (0x620be4b0): empty/partial/full heading colours on unchecked bags,
    // Inventory_Bucket_Pressed on the active bag (./inventory-view.ts).
    for (let b = 1; b <= BAGS; b++) {
      const name = 'Inventory_Option_Bag' + b;
      const active = b - 1 === bag;
      const occ = bagOccupancy(b - 1, state.inventory.keys());
      const style = bagTabStyle(occ.state, active);
      const css = host.color(style, bagTabFallback(occ.state, active));
      view!.checked(name, active);
      view!.text(name, String(b), css);
      const el = view!.node(name)?.el;
      if (el) {
        el.dataset.bagCount = String(occ.count);
        el.dataset.bagState = occ.state;
        el.dataset.bagStyle = style;
        el.dataset.color = css;
      }
    }
    view!.checked('Inventory_Check_Pin', pinned);
    const pinEl = view!.node('Inventory_Check_Pin')?.el;
    if (pinEl) pinEl.dataset.pinned = pinned ? '1' : '0';
    const grid = view!.content('Inventory_List', 'uia-grid')!;
    const slots = bagSlots(bag);
    if (cells.length !== slots.length || cells[0]?.dataset.slot !== String(slots[0])) {
      grid.innerHTML = ''; cells.length = 0;
      for (const s of slots) { const c = h('div', { class: 'uia-cell' }); bindSlot(c, s); cells.push(c); grid.append(c); }
    }
    slots.forEach((s, i) => paint(cells[i], s));
    for (const [s, el] of doll) paint(el, s);
    const n = sel != null ? itemName(sel) : undefined;
    const it = sel != null ? state.inventory.get(sel) : undefined;
    const notice = cx.notice && cx.notice.until > performance.now() ? cx.notice.text : '';
    const sn = inventoryShortName(it ? n?.name : undefined, notice);
    view!.text('Inventory_ShortName', sn.text, sn.isNotice ? host.color('Text_Chat_System_Important', '#fd4') : host.color('Text_Normal', '#fff'));
    view!.disabled('Inventory_Button_Recycle', sel == null || isWorn(sel));
    view!.text('Inventory_Info_Label', inventoryInfoText((id) => core.data.str(id), state.info));
  }
  return { win, render, view, split, select: (s: number | null) => select(s), drop, activate, bag: (b: number) => { bag = b; render(); }, page: () => bag, pinned: () => pinned };
}
