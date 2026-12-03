/**
 * play.html?e2e=infopanel: verifies the stock 7.6005 Inventory / Abilities / Vendor right-click `PopupMenu.uia`
 * (`viewinventory.cpp 0x620c0306`, `0x6205a8c0`, `0x620fb5e0`) and `InfoPanel.uia` Details window (`0xb2001644`,
 * `viewinfopanel.cpp 0x620b65d0` / `0x621eea70`):
 *  1. Bag item right-click (Code Compiler Tool 1271) -> PopupMenu.uia (`Details`, `Recycle`, `Activate Item`) ->
 *     `Details` opens `InfoPanel.uia` with name, description, `Range: 6m`, `Complexity: 5`, `Value: 1,000 Information`,
 *     hidden `Info_AbilityLevel` / `Purity` / `Stability`; Escape closes it cleanly.
 *  2. Paper-doll worn slot right-click -> PopupMenu.uia (`Unequip`, `Details`) -> `Details` opens `InfoPanel.uia` ->
 *     close via `CUIButton-0` -> right-click `Unequip` sends `64` -> re-equip cleanup.
 *  3. `InGame_Abilities.uia` right-click -> PopupMenu.uia (`Details`) -> `InfoPanel.uia` with `Info_AbilityLevel`
 *     visible (`Level: N`) and `Info_MouseOver` stats populated.
 *  4. `Vendor.uia` open -> Vendor stock right-click -> `Details` opens `InfoPanel.uia`; Inventory right-click while
 *     Vendor is open includes `Appraise` (`MApr`) & `Sell` (`MSel`), and `Appraise` gets a server quote (`81 11`).
 */
import type { ProxyClient } from '../../net/client';
import type { Hud } from '../index';
import type { PlayHooks } from '../../e2e/registry';
import { currentItems } from './index';
import { EQUIP, isBag, isWorn } from '../../net/items';
import { decodeRsi } from '../../formats/rsil';
import { useVendorRecord } from '../s8social/mount';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => T | null | undefined | false, what: string, ms = 8000): Promise<T> {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    const v = fn();
    if (v) return v;
    await sleep(60);
  }
  throw new Error('timed out waiting for ' + what);
}

const isHidden = (el: HTMLElement | null | undefined) =>
  !el || el.classList.contains('uia-hidden') || el.style.display === 'none' || getComputedStyle(el).display === 'none';

const rightClickEl = (el: HTMLElement) => {
  const r = el.getBoundingClientRect();
  const ev = new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, button: 2,
    clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
  });
  el.dispatchEvent(ev);
  return ev;
};

const COMPILER_GOID = 1271; // Code Compiler Tool: Range 6m, Complexity 5, Value 1,000 Information, ActivatedAbility

export async function infoPanelE2e(o: {
  hud: Hud;
  client: ProxyClient;
  play: PlayHooks;
  log(s: string): void;
}): Promise<Record<string, unknown>> {
  const { hud, client } = o;
  const st = hud.state;
  const wm = o.play.worldMenu?.();
  const SAFE_SPOT: [number, number, number] = [16300, 495, 3300];
  const HOME_SPOT: [number, number, number] = [17020, 495, 2693];
  const out: Record<string, unknown> = {};
  let addedCompiler = false;
  let addedCoatGoid: number | null = null;
  let restoreWornSlot: number | null = null;
  let restoreWornGoid: number | null = null;

  try {
    wm?.moveTo(SAFE_SPOT);
    const items = await until(() => (currentItems?.inventory && currentItems?.infoPanel ? currentItems : null), 'items windows & infoPanel', 15000);
    const inv = items.inventory!;
    const sp = inv.split;
    const panel = items.infoPanel!;

    // Ensure Code Compiler Tool (1271) is in bag for rich GOB stats check
    const findBag = (goid: number) => [...st.inventory.values()].find((i) => isBag(i.slot) && i.goid === goid);
    if (!findBag(COMPILER_GOID)) {
      client.chat(`?additem ${COMPILER_GOID}`);
      await until(() => findBag(COMPILER_GOID), `item ${COMPILER_GOID} in bag`, 8000);
      addedCompiler = true;
    }
    // Preload GOB fields for 1271 so Activate Item predicate is synchronous on right-click
    await items.cx.itemFields(COMPILER_GOID);

    // ------------------------------------------------------------ 1. Inventory bag slot right-click -> Details -> InfoPanel.uia
    items.toggle('inventory', true);
    const comp = findBag(COMPILER_GOID)!;
    inv.bag(Math.floor((comp.slot - 1) / 16));
    await sleep(250);
    const compCell = await until(() => inv.view.el.querySelector<HTMLElement>(`.uia-cell[data-slot="${comp.slot}"]`), `bag cell ${comp.slot}`, 4000);
    const evBag = rightClickEl(compCell);
    await until(() => sp.menuOpen, 'PopupMenu.uia on bag item right-click', 3000);
    const bagMenu = sp.menuItems();
    const iconMoreHidden = isHidden(sp.menuView?.node('Popup_Icon_More')?.el);
    const detailsRow = sp.menuView!.el.querySelector<HTMLElement>('.split-row[data-action="details"]');
    if (!detailsRow) throw new Error('missing Details row on bag PopupMenu.uia');
    detailsRow.click();

    await until(
      () => panel.isOpen && panel.ready && panel.subject?.kind === 'item' && panel.subject.goid === COMPILER_GOID,
      'InfoPanel.uia ready for Code Compiler Tool',
      12000,
    );
    const headerText = panel.view.node('Info_Header')?.el.textContent?.trim() ?? '';
    const nameText = panel.view.node('Info_NameData')?.el.textContent?.trim() ?? '';
    const moreText = panel.view.node('Info_MoreInfo')?.el.textContent?.trim() ?? '';
    const statsText = panel.view.node('Info_MouseOver')?.el.textContent?.trim() ?? '';
    const abLvlHidden = isHidden(panel.view.node('Info_AbilityLevel')?.el);
    const purityHidden = isHidden(panel.view.node('Purity')?.el);
    const stabilityHidden = isHidden(panel.view.node('Stability')?.el);

    // Escape closes InfoPanel.uia cleanly
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
    await until(() => !panel.isOpen, 'InfoPanel.uia close on Escape', 2000);

    out.bagDetails = {
      slot: comp.slot,
      defaultPrevented: evBag.defaultPrevented,
      iconMoreHidden,
      menu: bagMenu,
      headerText,
      nameText,
      moreLen: moreText.length,
      statsText,
      abLvlHidden,
      purityHidden,
      stabilityHidden,
      closedByEsc: !panel.isOpen,
      pass:
        evBag.defaultPrevented &&
        iconMoreHidden &&
        bagMenu.some((m) => m.action === 'details' && m.text === 'Details') &&
        bagMenu.some((m) => m.action === 'recycle' && m.text === 'Recycle') &&
        bagMenu.some((m) => m.action === 'activate' && m.text === 'Activate Item') &&
        !bagMenu.some((m) => m.action === 'split') &&
        headerText === 'Details' &&
        nameText === 'Code Compiler Tool' &&
        moreText.length > 20 &&
        statsText.includes('Range: 6m') &&
        statsText.includes('Complexity: 5') &&
        statsText.includes('1,000 Information') &&
        !/\bability \d+\b/.test(statsText) &&
        abLvlHidden &&
        purityHidden &&
        stabilityHidden &&
        !panel.isOpen,
    };

    // ------------------------------------------------------------ 2. Worn paper-doll right-click -> Details & Unequip
    let wornEntry = [...st.inventory.values()].find((i) => isWorn(i.slot));
    const hadPreexistingWorn = !!wornEntry;
    if (!wornEntry) {
      const female = !!(items.cx.model.rsi && decodeRsi(items.cx.model.rsi).sex);
      const coatGoid = female ? 10698 : 47260;
      if (!findBag(coatGoid)) {
        client.chat(`?additem ${coatGoid}`);
        await until(() => findBag(coatGoid), `coat ${coatGoid} in bag`, 8000);
        addedCoatGoid = coatGoid;
      }
      const coatBag = findBag(coatGoid)!;
      inv.activate(coatBag.slot);
      wornEntry = await until(() => st.inventory.get(EQUIP.coat), `coat ${coatGoid} equipped on paper doll`, 8000);
      await sleep(250);
    }
    const wornEl = await until(() => inv.view.el.querySelector<HTMLElement>(`.uia-doll[data-slot="${wornEntry!.slot}"]`), `worn doll slot ${wornEntry.slot}`, 3000);
    const evWorn = rightClickEl(wornEl);
    await until(() => sp.menuOpen, 'PopupMenu.uia on worn slot right-click', 3000);
    const wornMenu = sp.menuItems();
    const wornDetailsRow = sp.menuView!.el.querySelector<HTMLElement>('.split-row[data-action="details"]');
    wornDetailsRow!.click();
    await until(
      () => panel.isOpen && panel.ready && panel.subject?.kind === 'item' && panel.subject.goid === wornEntry!.goid,
      'InfoPanel.uia ready for worn item',
      12000,
    );
    const wornInfoName = panel.view.node('Info_NameData')?.el.textContent?.trim() ?? '';
    // Close via X button (CUIButton-0)
    panel.view.node('CUIButton-0')!.el.click();
    await until(() => !panel.isOpen, 'InfoPanel.uia close on CUIButton-0', 2000);

    // Now test Unequip from the right-click menu
    rightClickEl(wornEl);
    await until(() => sp.menuOpen, 'PopupMenu.uia on worn slot for Unequip', 3000);
    sp.menuView!.el.querySelector<HTMLElement>('.split-row[data-action="unequip"]')!.click();
    await until(() => !st.inventory.has(wornEntry!.slot), `worn slot 0x${wornEntry.slot.toString(16)} unequipped`, 8000);
    const unequippedOk = !st.inventory.has(wornEntry.slot);
    if (hadPreexistingWorn) {
      restoreWornSlot = wornEntry.slot;
      restoreWornGoid = wornEntry.goid;
      const backInBag = await until(() => findBag(wornEntry!.goid), `unequipped goid ${wornEntry.goid} in bag`, 5000);
      inv.activate(backInBag.slot);
      await until(() => st.inventory.get(wornEntry!.slot)?.goid === wornEntry!.goid, `re-equipped goid ${wornEntry.goid}`, 8000);
      restoreWornSlot = null;
      restoreWornGoid = null;
    }

    out.wornMenu = {
      slot: wornEntry.slot,
      goid: wornEntry.goid,
      defaultPrevented: evWorn.defaultPrevented,
      menu: wornMenu,
      wornInfoName,
      closedByX: !panel.isOpen,
      unequippedOk,
      pass:
        evWorn.defaultPrevented &&
        wornMenu.some((m) => m.action === 'unequip' && m.text === 'Unequip') &&
        wornMenu.some((m) => m.action === 'details' && m.text === 'Details') &&
        !wornMenu.some((m) => m.action === 'recycle') &&
        wornInfoName.length > 0 &&
        !/^item \d+$/.test(wornInfoName) &&
        !panel.isOpen &&
        unequippedOk,
    };

    // ------------------------------------------------------------ 3. Abilities window right-click -> Details -> InfoPanel.uia with Level: N
    items.toggle('abilities', true);
    const abWin = items.abilities!;
    const ownedAb = await until(
      () => st.known.find((k) => k.level > 0 && abWin.view.el.querySelector(`.uia-row[data-ability="${k.id}"]`)),
      'owned ability row with level > 0 in Abilities window',
      8000,
    );
    const abRow = abWin.view.el.querySelector<HTMLElement>(`.uia-row[data-ability="${ownedAb.id}"]`)!;
    const evAb = rightClickEl(abRow);
    await until(() => sp.menuOpen, 'PopupMenu.uia on ability right-click', 3000);
    const abMenu = sp.menuItems();
    sp.menuView!.el.querySelector<HTMLElement>('.split-row[data-action="details"]')!.click();
    await until(
      () => panel.isOpen && panel.ready && panel.subject?.kind === 'ability' && panel.subject.id === ownedAb.id,
      'InfoPanel.uia ready for ability',
      12000,
    );
    const abName = panel.view.node('Info_NameData')?.el.textContent?.trim() ?? '';
    const abLvlVisible = !isHidden(panel.view.node('Info_AbilityLevel')?.el);
    const abLvlText = panel.view.node('Info_AbilityLevel')?.el.textContent?.trim() ?? '';
    const abStatsText = panel.view.node('Info_MouseOver')?.el.textContent?.trim() ?? '';
    panel.close();
    items.toggle('abilities', false);

    out.abilityDetails = {
      id: ownedAb.id,
      level: ownedAb.level,
      defaultPrevented: evAb.defaultPrevented,
      menu: abMenu,
      abName,
      abLvlVisible,
      abLvlText,
      abStatsText,
      pass:
        evAb.defaultPrevented &&
        abMenu.length === 1 &&
        abMenu[0].action === 'details' &&
        abName.length > 0 &&
        !/^ability \d+$/.test(abName) &&
        abLvlVisible &&
        abLvlText === `Level: ${ownedAb.level}` &&
        abStatsText.length > 0,
    };

    // ------------------------------------------------------------ 4. Vendor open -> Stock Details + Inventory Appraise/Sell
    const soc = o.play.social();
    if (!soc) throw new Error('social mount unavailable');
    const nearV = await until(
      () => {
        const f = wm?.feet() ?? SAFE_SPOT;
        return soc.vendors.near(f, 8000, 1500)[0] ?? soc.vendors.all()[0];
      },
      'nearest static vendor',
      20000,
    );
    const agents = [...st.entities.values()].filter((e) => e.kind === 'npc' && /^Agent\b/i.test(e.name) && e.pos);
    let dx = 1, dz = 0;
    const nearA = agents.sort((a, b) => Math.hypot(a.pos![0] - nearV.pos[0], a.pos![2] - nearV.pos[2]) - Math.hypot(b.pos![0] - nearV.pos[0], b.pos![2] - nearV.pos[2]))[0];
    if (nearA) {
      const ad = Math.hypot(nearV.pos[0] - nearA.pos![0], nearV.pos[2] - nearA.pos![2]) || 1;
      dx = (nearV.pos[0] - nearA.pos![0]) / ad;
      dz = (nearV.pos[2] - nearA.pos![2]) / ad;
    }
    const vendorStand: [number, number, number] = [nearV.pos[0] + dx * 180, nearV.pos[1] + 95, nearV.pos[2] + dz * 180];
    wm?.withdraw();
    wm?.moveTo(vendorStand);
    await wm?.tick(4);
    await sleep(400);

    // 4.1 Wait for the server's 81 0d stock list (retry 80 c8 only while no vendor stock has arrived yet)
    const openMark = performance.now();
    let nextVendorAsk = 0;
    await until(() => {
      if (soc.model.vendor && soc.model.vendor.openedAt >= openMark && soc.model.vendor.items.length > 0) return true;
      const now = performance.now();
      if (now >= nextVendorAsk) {
        wm?.withdraw();
        wm?.moveTo(vendorStand);
        client.rpc(useVendorRecord(nearV.mxoId));
        nextVendorAsk = now + 3000;
      }
      return false;
    }, 'server 81 0d vendor stock', 20000);

    // 4.2 Await async Vendor.uia layout/texture load + rendered stock row
    await soc.vendor.open();
    const stockRow = await until(
      () => (soc.vendor.isOpen ? soc.vendor.win?.view.el.querySelector<HTMLElement>('[data-vendor-stock-goid]') : null),
      'Vendor.uia open with rendered stock row',
      20000,
    );

    // 4a. Right-click first Vendor stock row -> Details -> InfoPanel.uia
    const stockGoid = Number(stockRow.dataset.vendorStockGoid);
    rightClickEl(stockRow);
    await until(() => sp.menuOpen, 'PopupMenu.uia on Vendor stock right-click', 3000);
    sp.menuView!.el.querySelector<HTMLElement>('.split-row[data-action="details"]')!.click();
    await until(
      () => panel.isOpen && panel.ready && panel.subject?.kind === 'item' && panel.subject.goid === stockGoid,
      'InfoPanel.uia ready for vendor stock item',
      12000,
    );
    const stockInfoName = panel.view.node('Info_NameData')?.el.textContent?.trim() ?? '';
    panel.close();

    // 4b. With Vendor.uia open, right-click Inventory bag slot -> menu now includes Appraise & Sell; click Appraise
    const compNow = findBag(COMPILER_GOID)!;
    inv.bag(Math.floor((compNow.slot - 1) / 16));
    const compCell2 = await until(() => inv.view.el.querySelector<HTMLElement>(`.uia-cell[data-slot="${compNow.slot}"]`), `bag cell ${compNow.slot} (vendor open)`, 4000);
    soc.model.quotes.delete(COMPILER_GOID);
    rightClickEl(compCell2);
    await until(() => sp.menuOpen, 'PopupMenu.uia on Inventory bag item with Vendor open', 3000);
    const invVendorMenu = sp.menuItems();
    sp.menuView!.el.querySelector<HTMLElement>('.split-row[data-action="appraise"]')!.click();
    const quote = await until(() => (soc.model.quotes.has(COMPILER_GOID) ? soc.model.quotes.get(COMPILER_GOID) : null), 'server appraise quote for 1271', 8000);
    soc.vendor.close();

    out.vendorIntegration = {
      vendor: nearV.label,
      stockGoid,
      stockInfoName,
      invVendorMenu,
      appraiseQuote: quote,
      pass:
        stockInfoName.length > 0 &&
        !/^item \d+$/.test(stockInfoName) &&
        invVendorMenu.some((m) => m.action === 'appraise' && m.text === 'Appraise') &&
        invVendorMenu.some((m) => m.action === 'sell' && m.text === 'Sell') &&
        typeof quote === 'number' && quote > 0,
    };

    const failed = (['bagDetails', 'wornMenu', 'abilityDetails', 'vendorIntegration'] as const)
      .filter((k) => !(out[k] as any)?.pass);
    out.pass = failed.length === 0;
    if (!out.pass) out.error = `failed checks: ${failed.join(', ')} (${JSON.stringify(Object.fromEntries(failed.map((k) => [k, out[k]])))})`;
    o.log(`infopanel e2e: ${out.pass ? 'PASS' : 'FAIL'} ${JSON.stringify(out)}`);
    return out;
  } finally {
    const items = currentItems;
    items?.infoPanel?.close();
    items?.closeItemMenu?.();
    if (restoreWornSlot != null && restoreWornGoid != null) {
      const b = [...st.inventory.values()].find((i) => isBag(i.slot) && i.goid === restoreWornGoid);
      if (b) items?.inventory?.activate(b.slot);
    }
    if (addedCoatGoid != null) {
      const c = [...st.inventory.values()].find((i) => isBag(i.slot) && i.goid === addedCoatGoid);
      if (c) items?.cx.send.recycle(c.slot);
    }
    if (addedCompiler) {
      const c = [...st.inventory.values()].find((i) => isBag(i.slot) && i.goid === COMPILER_GOID);
      if (c) items?.cx.send.recycle(c.slot);
    }
    o.play.social()?.vendor.close();
    items?.toggle('inventory', false);
    items?.toggle('abilities', false);
    wm?.moveTo(HOME_SPOT);
  }
}
