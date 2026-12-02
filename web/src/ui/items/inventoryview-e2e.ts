/**
 * play.html?e2e=inventoryview: Inventory.uia parity (./inventory-view.ts; client.dll viewinventory.cpp 0x620be4b0,
 * 0x620bea70, 0x620bebb0, 0x620bf710; native 04b-hud-inventory.jpg).
 *
 * Opens Inventory and verifies:
 *  1. Inventory_Info_Label renders comma-grouped Information via stock 0x7a00023f ("%U", no "Information:" prefix).
 *  2. Inventory_ShortName starts blank ("" — no "slots used"), shows the selected item's plain name on click, and
 *     clears back to "" on deselect.
 *  3. Inventory_Check_Pin is visible in the title bar and toggles checked state cleanly on click.
 *  4. Inventory_Option_Bag1..6 colour by occupancy: active tab = Inventory_Bucket_Pressed (#00ffff), unchecked empty
 *     tab = Text_BagHeading_Empty (#ffffff), unchecked non-empty tab = Text_BagHeading (#ffff00). Verifies switching
 *     to Bag 2 highlights Bag 1 yellow, and moving a Bag 1 item to Bag 3 (slot 33) highlights Bag 3 yellow while Bag 1
 *     is active (reproducing native 04b-hud-inventory.jpg), then restores the item to its original slot and closes
 *     Inventory cleanly so the check is rerunnable.
 */
import type { Hud } from '../index';
import { currentItems } from './index';
import { INVENTORY_BAG_STYLES } from './inventory-view';

export interface InventoryViewE2eOptions { hud: Hud; log(s: string): void }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
const widgetText = (name: string) => {
  const w = q(`[data-name="${name}"]`);
  const t = w?.querySelector<HTMLElement>('.uia-text');
  return t?.dataset.src ?? t?.textContent ?? w?.textContent ?? '';
};
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 12000, step = 120): Promise<T> {
  const end = performance.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() > end) throw new Error('timed out waiting for ' + what);
    await sleep(step);
  }
}

function bagInfo(b: number) {
  const el = q(`[data-name="Inventory_Option_Bag${b}"]`);
  return {
    bag: b,
    checked: !!el?.classList.contains('on'),
    count: Number(el?.dataset.bagCount ?? -1),
    state: el?.dataset.bagState ?? '',
    style: el?.dataset.bagStyle ?? '',
    color: el?.dataset.color ?? '',
  };
}

export async function inventoryViewE2e(o: InventoryViewE2eOptions) {
  const { hud, log } = o, st = hud.state;
  const out: Record<string, unknown> = {};
  let movedFrom: number | null = null;
  let movedTo: number | null = null;
  try {
    hud.toggle('inventory', true);
    const items = await until(() => currentItems?.inventory, 'Inventory module mounted', 15000);
    items.bag(0);
    items.select(null);
    const bag1Slots = () => [...st.inventory.keys()].filter((s) => s >= 1 && s <= 16).sort((a, b) => a - b);
    if (!bag1Slots().length) {
      hud.send.chat('?additem 7332');
      await until(() => bag1Slots().length > 0, '?additem 7332 in Bag 1', 12000);
    }
    await until(() => {
      const base = q('[data-name="Inventory_Base"]');
      const bag1 = q('[data-name="Inventory_Option_Bag1"]');
      return !!base && !!bag1?.dataset.bagStyle && bag1Slots().length > 0;
    }, 'Inventory rendered with Bag 1 items', 15000);
    await sleep(250);

    // 1. Inventory_Info_Label: plain comma-formatted number (0x7a00023f "%U"), no "Information:" prefix.
    const wantInfo = st.info.toLocaleString('en-US');
    const gotInfo = widgetText('Inventory_Info_Label');
    const infoOk = gotInfo === wantInfo && !/information/i.test(gotInfo);

    // 2. Inventory_ShortName: blank when nothing is selected, plain item name on select, blank on deselect.
    const shortInitial = widgetText('Inventory_ShortName');
    const firstSlot = [...st.inventory.keys()].filter((s) => s >= 1 && s <= 16).sort((a, b) => a - b)[0];
    const firstItem = st.inventory.get(firstSlot)!;
    const expectedName = firstItem.ability ? hud.core.named('ability', firstItem.ability.id).name : hud.core.named('item', firstItem.goid).name;
    const cellEl = q(`[data-name="Inventory_List"] .uia-cell[data-slot="${firstSlot}"]`);
    if (!cellEl) throw new Error(`missing Bag 1 cell for slot ${firstSlot}`);
    cellEl.click();
    await until(() => widgetText('Inventory_ShortName') === expectedName, 'Inventory_ShortName updated on select', 4000);
    const shortSelected = widgetText('Inventory_ShortName');
    cellEl.click();
    await until(() => widgetText('Inventory_ShortName') === '', 'Inventory_ShortName cleared on deselect', 4000);
    const shortDeselected = widgetText('Inventory_ShortName');
    const shortNameOk = shortInitial === '' && !/slots used/i.test(shortInitial) && shortSelected === expectedName && shortDeselected === '';

    // 3. Inventory_Check_Pin: visible next to Close and toggles checked state.
    const pinEl = q('[data-name="Inventory_Check_Pin"]');
    const pinRect = pinEl?.getBoundingClientRect();
    const pinVisible = !!pinEl && !pinEl.classList.contains('uia-hidden') && !!pinRect && pinRect.width > 0 && pinRect.height > 0;
    const pinBefore = !!pinEl?.classList.contains('on');
    pinEl?.click();
    await until(() => pinEl?.classList.contains('on') !== pinBefore, 'Inventory_Check_Pin toggle on', 3000);
    const pinAfter = !!pinEl?.classList.contains('on');
    pinEl?.click();
    await until(() => pinEl?.classList.contains('on') === pinBefore, 'Inventory_Check_Pin toggle off', 3000);
    const pinRestored = !!pinEl?.classList.contains('on');
    const pinOk = pinVisible && !pinBefore && pinAfter && !pinRestored;

    // 4a. Bag 1 active (checked -> Inventory_Bucket_Pressed); switch to an empty bag so Bag 1 turns yellow (Text_BagHeading).
    const initialBags = [1, 2, 3, 4, 5, 6].map(bagInfo);
    const emptyBag = [2, 3, 4, 5, 6].find((b) => bagInfo(b).count === 0);
    if (!emptyBag) throw new Error('no empty bag tab available for occupancy colour check');
    const bag1Initial = initialBags[0];
    const emptyBagInitial = initialBags[emptyBag - 1];
    q(`[data-name="Inventory_Option_Bag${emptyBag}"]`)?.click();
    await until(() => bagInfo(emptyBag).checked && bagInfo(1).style === INVENTORY_BAG_STYLES.partial, 'Bag 1 turns yellow on switching to empty bag', 4000);
    const bag1Unchecked = bagInfo(1);
    const emptyBagActive = bagInfo(emptyBag);

    // 4b. Move one Bag 1 item into an empty bag (prefer Bag 3 like 04b-hud-inventory.jpg) via real server move (65),
    //     switch back to Bag 1, confirm the destination bag tab shows Text_BagHeading (yellow), then move it back.
    const targetBag = bagInfo(3).count === 0 ? 3 : emptyBag;
    const targetSlot = (targetBag - 1) * 16 + 1;
    q('[data-name="Inventory_Option_Bag1"]')?.click();
    await until(() => bagInfo(1).checked, 'Bag 1 re-selected', 4000);
    items.drop(firstSlot, targetSlot);
    movedFrom = firstSlot;
    movedTo = targetSlot;
    await until(() => st.inventory.has(targetSlot) && !st.inventory.has(firstSlot), `item moved from slot ${firstSlot} to ${targetSlot}`, 10000);
    await until(() => bagInfo(targetBag).style === INVENTORY_BAG_STYLES.partial, `Bag ${targetBag} turned yellow`, 4000);
    const targetBagYellow = bagInfo(targetBag);

    // Restore item back to original Bag 1 slot.
    items.drop(targetSlot, firstSlot);
    await until(() => st.inventory.has(firstSlot) && !st.inventory.has(targetSlot), `item restored to slot ${firstSlot}`, 10000);
    movedFrom = null;
    movedTo = null;
    await until(() => bagInfo(targetBag).style === INVENTORY_BAG_STYLES.empty, `Bag ${targetBag} returned to empty style`, 4000);
    const targetBagRestored = bagInfo(targetBag);

    const bagsOk =
      bag1Initial.checked && bag1Initial.style === INVENTORY_BAG_STYLES.active
      && !emptyBagInitial.checked && emptyBagInitial.style === INVENTORY_BAG_STYLES.empty
      && !bag1Unchecked.checked && bag1Unchecked.style === INVENTORY_BAG_STYLES.partial
      && emptyBagActive.checked && emptyBagActive.style === INVENTORY_BAG_STYLES.active
      && !targetBagYellow.checked && targetBagYellow.style === INVENTORY_BAG_STYLES.partial && targetBagYellow.count === 1
      && !targetBagRestored.checked && targetBagRestored.style === INVENTORY_BAG_STYLES.empty && targetBagRestored.count === 0;

    hud.toggle('inventory', false);

    Object.assign(out, {
      info: { got: gotInfo, want: wantInfo, ok: infoOk },
      shortName: { initial: shortInitial, selected: shortSelected, expectedName, deselected: shortDeselected, ok: shortNameOk },
      pin: { visible: pinVisible, before: pinBefore, after: pinAfter, restored: pinRestored, ok: pinOk },
      bags: { bag1Initial, emptyBagInitial, bag1Unchecked, emptyBagActive, targetBagYellow, targetBagRestored, ok: bagsOk },
      pass: infoOk && shortNameOk && pinOk && bagsOk,
    });
  } catch (e) {
    Object.assign(out, { pass: false, error: (e as Error).message });
  } finally {
    if (movedFrom != null && movedTo != null && currentItems?.inventory) {
      try { currentItems.inventory.drop(movedTo, movedFrom); } catch { /* ignore */ }
    }
    try { hud.toggle('inventory', false); } catch { /* ignore */ }
  }
  log(`inventoryview e2e: ${JSON.stringify(out)}`);
  return out;
}
