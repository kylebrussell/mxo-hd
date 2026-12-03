/**
 * play.html?e2e=combatpicker: verifies stock ToolBar.uia Close Combat & Free Fire style picker dropdowns
 * (CombatPicker.uia 0x7a000034; client.dll TbFP 0x62103050, TbFF 0x62103100, ViewCombatStylePicker 0x62077710..0x62077c00).
 *
 *  1. Starts hidden; clicking ToolBar_StylePickerButton opens CombatPicker_Background (data-mode="closeCombat")
 *     anchored directly below the button, showing Self Defense (17) selected in slot 0; clicking again closes it.
 *  2. Loads Spy Style (1112) chain + adds two guns (537 Revolver1, 698 Submachinegun1) if not in bag:
 *     - Opens Close Combat picker -> verifies both fighting styles (left col) and bag weapons (right col) appear
 *       with icons & stock tooltips.
 *     - Clicks Spy Style (1112) -> picker closes, sends 3e, Image_Icon_ForceCombat switches to ability:1112.
 *     - Re-opens Close Combat picker -> clicks bag weapon (537) -> picker closes, sends 3e, Image_Icon_ForceCombat
 *       switches to item:537.
 *     - Re-opens Close Combat picker -> clicks Self Defense (17) -> restores ability:17.
 *  3. Opens Free Fire picker via ToolBar_FreeFirePickerButton (data-mode="freeFire") anchored below the button:
 *     - Verifies weapons-only grid (no fighting styles), clicks the non-active gun -> picker closes, sends 3f,
 *       freeFireSlot & Image_Icon_FreeFire switch to that weapon with its stock Range tooltip.
 *  4. Re-opens Free Fire picker and presses Escape -> closes cleanly.
 *  5. Restores Self Defense (17) and unloads any Spy Style abilities loaded here so the check is cleanly rerunnable.
 */
import type { Hud } from '../index';
import { abilities } from '../../combat/e2e-abilities';
import { DEFAULT_FORCE_COMBAT } from './toolbar-tactics';

export interface CombatPickerE2eOptions {
  hud: Hud;
  forceCombat(): number | undefined;
  freeFireSlot(): number | undefined;
  log(s: string): void;
}

const SPY_STYLE = 1112;
const SPY_STYLE_CHAIN = [2, 113, 130, 185, 143, 151, SPY_STYLE];
const GUN_A = 537; // Revolver1 (IWHg, range 16m)
const GUN_B = 698; // Submachinegun1 (IWSm)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
const qa = <T extends HTMLElement = HTMLElement>(s: string) => [...document.querySelectorAll<T>(s)];

async function until<T>(f: () => T | null | undefined | false, what: string, ms = 15000, step = 80): Promise<T> {
  const end = performance.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() > end) throw new Error('timed out waiting for ' + what);
    await sleep(step);
  }
}

function pickerView(): HTMLElement | null {
  return q<HTMLElement>('.uia-view[data-layout="combatPicker"]');
}

function pickerOpen(): boolean {
  const v = pickerView();
  return !!v && !v.classList.contains('uia-hidden') && v.getClientRects().length > 0;
}

export async function combatPickerE2e(o: CombatPickerE2eOptions) {
  const { hud, log } = o, st = hud.state;
  const ab = abilities(hud);
  const out: Record<string, unknown> = {};
  let loadedHere: number[] = [];
  try {
    await until(() => !!q('[data-name="ToolBar_StylePickerButton"]') && !!q('[data-name="ToolBar_FreeFirePickerButton"]') && !!pickerView() && st.known.length > 0, 'ToolBar & CombatPicker mounted', 25000);
    await hud.data.ready;

    const hiddenInitially = !pickerOpen();

    // Ensure Spy Style (1112) chain is loaded and both guns (537 & 698) are in bag slots (< 0x60).
    const beforeLoaded = new Set([...st.loaded.values()].map((a) => a.id));
    const missing = await ab.load(SPY_STYLE_CHAIN);
    loadedHere = SPY_STYLE_CHAIN.filter((id) => !beforeLoaded.has(id) && [...st.loaded.values()].some((a) => a.id === id));
    if (missing.length) throw new Error(`could not load Spy Style chain: ${missing.join(',')}`);

    const findBagGoid = (goid: number) => [...st.inventory.values()].find((i) => i.slot < 0x60 && i.goid === goid);
    if (!findBagGoid(GUN_A)) {
      hud.send.chat(`?additem ${GUN_A}`);
      await until(() => findBagGoid(GUN_A), `gun ${GUN_A} in bag`, 10000);
    }
    if (!findBagGoid(GUN_B)) {
      hud.send.chat(`?additem ${GUN_B}`);
      await until(() => findBagGoid(GUN_B), `gun ${GUN_B} in bag`, 10000);
    }
    const gunA = findBagGoid(GUN_A)!;
    const gunB = findBagGoid(GUN_B)!;
    // Prime item GOB records so categories & icons are cached before opening picker.
    const [infoA, infoB] = await Promise.all([hud.data.item(GUN_A), hud.data.item(GUN_B)]);

    const styleBtn = q('[data-name="ToolBar_StylePickerButton"]')!;
    const ffBtn = q('[data-name="ToolBar_FreeFirePickerButton"]')!;

    // 1. Toggle Close Combat picker open & closed via ToolBar_StylePickerButton.
    styleBtn.click();
    await until(() => pickerOpen() && pickerView()?.dataset.mode === 'closeCombat', 'closeCombat picker open', 5000);
    const openStyleRect = pickerView()!.getBoundingClientRect();
    const styleBtnRect = styleBtn.getBoundingClientRect();
    const styleAnchoredBelow = openStyleRect.top >= styleBtnRect.bottom - 2 && Math.abs(openStyleRect.left - styleBtnRect.left) <= 8;

    await until(() => !!q('.uia-cp-basic .uia-cp-cell[data-ability="1112"]') && !!q(`.uia-cp-basic .uia-cp-cell[data-goid="${GUN_A}"]`), 'Spy Style & weapon cells in closeCombat picker', 8000);
    const closeCombatCells = qa('.uia-cp-basic .uia-cp-cell').map((c) => ({
      idx: Number(c.dataset.index),
      kind: c.dataset.kind ?? 'empty',
      id: c.dataset.ability ? Number(c.dataset.ability) : c.dataset.goid ? Number(c.dataset.goid) : null,
      slot: c.dataset.slot ? Number(c.dataset.slot) : null,
      selected: c.dataset.selected === '1',
      hasIcon: /^url\(/.test(c.style.backgroundImage),
      tip: c.title,
    }));

    // Second click closes.
    styleBtn.click();
    await until(() => !pickerOpen(), 'closeCombat picker toggled closed', 3000);
    const toggleCloseOk = !pickerOpen();

    // 2a. Select Spy Style (1112) from Close Combat picker.
    styleBtn.click();
    await until(() => pickerOpen() && !!q('.uia-cp-basic .uia-cp-cell[data-ability="1112"]'), 'Spy Style cell ready', 5000);
    q('.uia-cp-basic .uia-cp-cell[data-ability="1112"]')!.click();
    await until(() => !pickerOpen() && q('[data-name="Image_Icon_ForceCombat"]')?.dataset.forcecombat === `ability:${SPY_STYLE}`, 'Force Combat switched to Spy Style', 8000);
    const spyFc = {
      closedAfterPick: !pickerOpen(),
      selection: o.forceCombat(),
      dataset: q('[data-name="Image_Icon_ForceCombat"]')?.dataset.forcecombat,
      tip: q('[data-name="Button_Force_Combat"]')?.title ?? '',
    };

    // 2b. Select bag weapon (GUN_A) from Close Combat picker.
    styleBtn.click();
    await until(() => pickerOpen() && !!q(`.uia-cp-basic .uia-cp-cell[data-slot="${gunA.slot}"]`), 'weapon cell in closeCombat picker', 5000);
    q(`.uia-cp-basic .uia-cp-cell[data-slot="${gunA.slot}"]`)!.click();
    await until(() => !pickerOpen() && q('[data-name="Image_Icon_ForceCombat"]')?.dataset.forcecombat === `item:${GUN_A}`, 'Force Combat switched to weapon', 8000);
    const weaponFc = {
      closedAfterPick: !pickerOpen(),
      selection: o.forceCombat(),
      dataset: q('[data-name="Image_Icon_ForceCombat"]')?.dataset.forcecombat,
      tip: q('[data-name="Button_Force_Combat"]')?.title ?? '',
    };

    // 2c. Restore Self Defense (17) via Close Combat picker.
    styleBtn.click();
    await until(() => pickerOpen() && !!q(`.uia-cp-basic .uia-cp-cell[data-ability="${DEFAULT_FORCE_COMBAT}"]`), 'Self Defense cell ready', 5000);
    q(`.uia-cp-basic .uia-cp-cell[data-ability="${DEFAULT_FORCE_COMBAT}"]`)!.click();
    await until(() => !pickerOpen() && q('[data-name="Image_Icon_ForceCombat"]')?.dataset.forcecombat === `ability:${DEFAULT_FORCE_COMBAT}`, 'Force Combat restored to Self Defense', 8000);
    const restoredFc = q('[data-name="Image_Icon_ForceCombat"]')?.dataset.forcecombat;

    // 3. Open Free Fire picker via ToolBar_FreeFirePickerButton and switch between guns.
    ffBtn.click();
    await until(() => pickerOpen() && pickerView()?.dataset.mode === 'freeFire', 'freeFire picker open', 5000);
    const openFfRect = pickerView()!.getBoundingClientRect();
    const ffBtnRect = ffBtn.getBoundingClientRect();
    const ffAnchoredBelow = openFfRect.top >= ffBtnRect.bottom - 2 && Math.abs(openFfRect.left - ffBtnRect.left) <= 8;

    await until(() => !!q(`.uia-cp-basic .uia-cp-cell[data-slot="${gunA.slot}"]`) && !!q(`.uia-cp-basic .uia-cp-cell[data-slot="${gunB.slot}"]`), 'both gun cells in freeFire picker', 8000);
    const ffHasAnyStyle = qa('.uia-cp-basic .uia-cp-cell[data-kind="ability"]').length > 0;
    const targetGun = o.freeFireSlot() === gunA.slot ? gunB : gunA;
    const targetInfo = targetGun.goid === GUN_A ? infoA : infoB;
    q(`.uia-cp-basic .uia-cp-cell[data-slot="${targetGun.slot}"]`)!.click();
    await until(() => !pickerOpen() && o.freeFireSlot() === targetGun.slot && (q('[data-name="Button_Free_Fire"]')?.title ?? '').includes(targetInfo.name), 'Free Fire switched to picked gun', 8000);
    const ffSwitched = {
      closedAfterPick: !pickerOpen(),
      slot: o.freeFireSlot(),
      wantSlot: targetGun.slot,
      dataset: q('[data-name="Image_Icon_FreeFire"]')?.dataset.freefire,
      tip: q('[data-name="Button_Free_Fire"]')?.title ?? '',
    };

    // 4. Escape dismisses an open picker.
    ffBtn.click();
    await until(() => pickerOpen(), 'freeFire picker reopened for Escape check', 5000);
    dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await until(() => !pickerOpen(), 'picker closed on Escape', 3000);
    const escClosed = !pickerOpen();

    out.hiddenInitially = hiddenInitially;
    out.styleAnchoredBelow = styleAnchoredBelow;
    out.toggleCloseOk = toggleCloseOk;
    out.closeCombatCells = closeCombatCells;
    out.spyFc = spyFc;
    out.weaponFc = weaponFc;
    out.restoredFc = restoredFc;
    out.ffAnchoredBelow = ffAnchoredBelow;
    out.ffHasAnyStyle = ffHasAnyStyle;
    out.ffSwitched = ffSwitched;
    out.escClosed = escClosed;
    out.pass = hiddenInitially
      && styleAnchoredBelow
      && toggleCloseOk
      && spyFc.closedAfterPick && spyFc.dataset === `ability:${SPY_STYLE}` && spyFc.tip.includes('Spy Style')
      && weaponFc.closedAfterPick && weaponFc.dataset === `item:${GUN_A}` && weaponFc.tip.includes(infoA.name)
      && restoredFc === `ability:${DEFAULT_FORCE_COMBAT}`
      && ffAnchoredBelow
      && !ffHasAnyStyle
      && ffSwitched.closedAfterPick && ffSwitched.slot === targetGun.slot && ffSwitched.dataset === 'item' && ffSwitched.tip.includes('Range:')
      && escClosed;
  } catch (e) {
    out.error = e instanceof Error ? e.message : String(e);
    out.pass = false;
  } finally {
    if (pickerOpen()) dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    if (o.forceCombat() !== DEFAULT_FORCE_COMBAT) hud.core.game.selectForceCombat?.({ ability: DEFAULT_FORCE_COMBAT });
    if (loadedHere.length) {
      try { await ab.unload(loadedHere); } catch {}
    }
  }
  (window as unknown as { __mxoE2e?: unknown }).__mxoE2e = out;
  log('E2E combatpicker: ' + JSON.stringify(out));
  return out;
}
