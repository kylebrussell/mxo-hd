/**
 * ?e2e=compassmenu: verifies stock Compass.uia (0x02000071) minimize/restore (`CmpH` / `CmpS`)
 * and Character (`CmpC`) / Operations (`CmpM`) PopupMenu.uia menus:
 *  1. Starts expanded (`Compass_ButtonHide` visible, `Compass_ButtonShow` hidden, `AccessNode_Meter` hidden).
 *  2. Clicking `Compass_Button_Character` opens PopupMenu.uia right-aligned above `Compass_Frame_Character`
 *     with stock items (`Inventory (I)`, `Upgrade`, `Actions (K)`, `Status (U)`, `Background`); re-click closes;
 *     clicking `Inventory (I)` opens `Inventory.uia` (then closed); clicking `Status (U)` opens Status (then closed).
 *  3. Clicking `Compass_Button_Mission` opens PopupMenu.uia left-aligned above `Compass_Frame_Mission`
 *     with stock items (`Mission (J)`, `Map (M)`, `Atlas` [disabled], `Email`, `Team (P)`); clicking `Map (M)`
 *     opens `Map.uia` (then closed).
 *  4. Clicking `Compass_ButtonHide` minimizes the compass (`Compass_ButtonHide` hidden, `Compass_ButtonShow` visible)
 *     showing `Compass_Button_Character_Small` ("Character") & `Compass_Button_Mission_Small` ("Operations").
 *  5. Clicking `Compass_Button_Character_Small` & `Compass_Button_Mission_Small` opens the same menus above the
 *     minimized bar; Escape dismisses.
 *  6. Clicking `Compass_ButtonShow` restores the full compass (`Compass_ButtonHide` visible, `Compass_ButtonShow` hidden).
 */
import type { Hud } from '../index';

export interface CompassMenuE2eOptions {
  hud: Hud;
  log?: (msg: string) => void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => T | null | undefined | false, what: string, ms = 12000, every = 80): Promise<T> {
  const t0 = performance.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
    await sleep(every);
  }
}

const q = (sel: string) => document.querySelector<HTMLElement>(sel);

function isShown(el: HTMLElement | null | undefined): boolean {
  if (!el) return false;
  if (el.closest('.uia-hidden')) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

function clickEl(el: HTMLElement | null | undefined, label: string) {
  if (!el) throw new Error('missing element: ' + label);
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
}

function visibleCompassMenu(): HTMLElement | null {
  const el = q('[data-compass-menu="1"]:not(.uia-hidden)');
  return isShown(el) ? el : null;
}

function compassMenuRows() {
  const m = visibleCompassMenu();
  if (!m) return [];
  return [...m.querySelectorAll<HTMLElement>('.uia-compassmenu-row')].map((r) => ({
    el: r,
    action: r.dataset.action ?? '',
    fourcc: r.dataset.fourcc ?? '',
    label: r.dataset.label ?? r.textContent?.trim() ?? '',
    enabled: r.getAttribute('aria-disabled') !== 'true',
  }));
}

export async function compassMenuE2e(o: CompassMenuE2eOptions) {
  const { hud, log } = o;
  const out: Record<string, unknown> = {};
  try {
    await until(() => !!q('[data-name="Compass_ButtonHide"]') && !!q('[data-name="Compass_ButtonShow"]'), 'Compass.uia mounted', 25000);
    // Ensure we start expanded in case a prior run was interrupted
    if (isShown(q('[data-name="Compass_ButtonShow"]'))) {
      clickEl(q('[data-name="Compass_ButtonShow"]'), 'restore compass before test');
      await until(() => isShown(q('[data-name="Compass_ButtonHide"]')), 'compass restored', 3000);
    }
    if (visibleCompassMenu()) dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    // 1. Initial expanded state & AccessNode_Meter hidden (on hold)
    const hideEl = q('[data-name="Compass_ButtonHide"]')!;
    const showEl = q('[data-name="Compass_ButtonShow"]')!;
    const accessMeter = q('[data-name="AccessNode_Meter"]');
    out.initial = {
      expandedVisible: isShown(hideEl),
      minimizedHidden: !isShown(showEl),
      accessMeterHidden: !isShown(accessMeter),
      pass: isShown(hideEl) && !isShown(showEl) && !isShown(accessMeter),
    };

    // 2. Character menu (CmpC): right-aligned above Compass_Frame_Character, toggle close, open Inventory & Status
    const charBtn = q('[data-name="Compass_Button_Character"]')!;
    const charFrame = q('[data-name="Compass_Frame_Character"]')!;
    clickEl(charBtn, 'Compass_Button_Character');
    await until(() => visibleCompassMenu(), 'Character popup open', 3000);
    const charPopupRect = visibleCompassMenu()!.getBoundingClientRect();
    const charFrameRect = charFrame.getBoundingClientRect();
    const charRows = compassMenuRows();
    const charLabels = charRows.map((r) => r.label);
    const charNoTokens = charLabels.every((l) => !l.includes('%'));
    const charAbove = charPopupRect.bottom <= charFrameRect.top + 4;
    const charRightAligned = Math.abs(charPopupRect.right - charFrameRect.right) <= 4;
    // Clicking Character did NOT minimize compass
    const stayedExpanded = isShown(hideEl) && !isShown(showEl);

    // Re-click toggles closed
    clickEl(charBtn, 'Compass_Button_Character toggle close');
    await until(() => !visibleCompassMenu(), 'Character popup toggled closed', 3000);

    // Open Inventory from Character menu
    clickEl(charBtn, 'Compass_Button_Character reopen for Inventory');
    await until(() => visibleCompassMenu(), 'Character popup reopen', 3000);
    const wasInvOpen = isShown(q('[data-name="Inventory_Base"]'));
    clickEl(compassMenuRows().find((r) => r.action === 'inventory')?.el, 'Inventory menu row');
    await until(() => !visibleCompassMenu() && isShown(q('[data-name="Inventory_Base"]')) !== wasInvOpen, 'Inventory toggled', 4000);
    const invToggled = isShown(q('[data-name="Inventory_Base"]')) !== wasInvOpen;
    if (isShown(q('[data-name="Inventory_Base"]'))) hud.toggle('inventory', false);

    // Open Status from Character menu
    clickEl(charBtn, 'Compass_Button_Character reopen for Status');
    await until(() => visibleCompassMenu(), 'Character popup reopen for Status', 3000);
    const wasStatusOpen = isShown(q('[data-name="Status_MainWnd"]'));
    clickEl(compassMenuRows().find((r) => r.action === 'character')?.el, 'Status menu row');
    await until(() => !visibleCompassMenu() && isShown(q('[data-name="Status_MainWnd"]')) !== wasStatusOpen, 'Status toggled', 4000);
    const statusToggled = isShown(q('[data-name="Status_MainWnd"]')) !== wasStatusOpen;
    if (isShown(q('[data-name="Status_MainWnd"]'))) hud.toggle('character', false);

    out.characterMenu = {
      labels: charLabels,
      noRawTokens: charNoTokens,
      aboveFrame: charAbove,
      rightAligned: charRightAligned,
      stayedExpanded,
      invToggled,
      statusToggled,
      pass:
        JSON.stringify(charLabels.slice(0, 5)) === JSON.stringify(['Inventory (I)', 'Upgrade', 'Actions (K)', 'Status (U)', 'Background']) &&
        charNoTokens &&
        charAbove &&
        charRightAligned &&
        stayedExpanded &&
        invToggled &&
        statusToggled,
    };

    // 3. Operations menu (CmpM): left-aligned above Compass_Frame_Mission, Atlas disabled, open Map
    const msnBtn = q('[data-name="Compass_Button_Mission"]')!;
    const msnFrame = q('[data-name="Compass_Frame_Mission"]')!;
    clickEl(msnBtn, 'Compass_Button_Mission');
    await until(() => visibleCompassMenu(), 'Operations popup open', 3000);
    const opsPopupRect = visibleCompassMenu()!.getBoundingClientRect();
    const msnFrameRect = msnFrame.getBoundingClientRect();
    const opsRows = compassMenuRows();
    const opsLabels = opsRows.map((r) => r.label);
    const atlasDisabled = opsRows.find((r) => r.action === 'atlas')?.enabled === false;
    const opsAbove = opsPopupRect.bottom <= msnFrameRect.top + 4;
    const opsLeftAligned = Math.abs(opsPopupRect.left - msnFrameRect.left) <= 4;

    const wasMapOpen = isShown(q('[data-name="Map_Base"]'));
    clickEl(opsRows.find((r) => r.action === 'map')?.el, 'Map menu row');
    await until(() => !visibleCompassMenu() && isShown(q('[data-name="Map_Base"]')) !== wasMapOpen, 'Map toggled', 4000);
    const mapToggled = isShown(q('[data-name="Map_Base"]')) !== wasMapOpen;
    if (isShown(q('[data-name="Map_Base"]'))) hud.toggle('map', false);

    out.operationsMenu = {
      labels: opsLabels,
      atlasDisabled,
      aboveFrame: opsAbove,
      leftAligned: opsLeftAligned,
      mapToggled,
      pass:
        JSON.stringify(opsLabels) === JSON.stringify(['Mission (J)', 'Map (M)', 'Atlas', 'Email', 'Team (P)']) &&
        atlasDisabled &&
        opsAbove &&
        opsLeftAligned &&
        mapToggled,
    };

    // 4. Minimize via Compass_ButtonHide (CmpH) -> Compass_ButtonShow visible with small buttons & stock tooltips
    clickEl(hideEl, 'Compass_ButtonHide');
    await until(() => !isShown(hideEl) && isShown(showEl), 'compass minimized', 3000);
    const charSm = q('[data-name="Compass_Button_Character_Small"]')!;
    const msnSm = q('[data-name="Compass_Button_Mission_Small"]')!;
    out.minimize = {
      expandedHidden: !isShown(hideEl),
      minimizedVisible: isShown(showEl),
      charSmallTip: charSm.title,
      msnSmallTip: msnSm.title,
      pass: !isShown(hideEl) && isShown(showEl) && charSm.title === 'Character' && msnSm.title === 'Operations',
    };

    // 5. Minimized small buttons open the same menus without restoring compass; Escape closes
    clickEl(charSm, 'Compass_Button_Character_Small');
    await until(() => visibleCompassMenu(), 'Character popup from small button', 3000);
    const smallCharKind = visibleCompassMenu()?.dataset.compassMenuKind;
    const stayedMinimized1 = isShown(showEl) && !isShown(hideEl);
    dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await until(() => !visibleCompassMenu(), 'Character popup closed on Esc', 3000);

    clickEl(msnSm, 'Compass_Button_Mission_Small');
    await until(() => visibleCompassMenu(), 'Operations popup from small button', 3000);
    const smallOpsKind = visibleCompassMenu()?.dataset.compassMenuKind;
    const stayedMinimized2 = isShown(showEl) && !isShown(hideEl);
    dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await until(() => !visibleCompassMenu(), 'Operations popup closed on Esc', 3000);

    out.smallMenus = {
      smallCharKind,
      smallOpsKind,
      stayedMinimized: stayedMinimized1 && stayedMinimized2,
      pass: smallCharKind === 'character' && smallOpsKind === 'operations' && stayedMinimized1 && stayedMinimized2,
    };

    // 6. Restore via Compass_ButtonShow (CmpS)
    clickEl(showEl, 'Compass_ButtonShow');
    await until(() => isShown(hideEl) && !isShown(showEl), 'compass restored', 3000);
    out.restore = {
      expandedVisible: isShown(hideEl),
      minimizedHidden: !isShown(showEl),
      pass: isShown(hideEl) && !isShown(showEl),
    };

    const checks = [out.initial, out.characterMenu, out.operationsMenu, out.minimize, out.smallMenus, out.restore] as { pass: boolean }[];
    out.pass = checks.every((c) => c.pass);
    log?.(`compassmenu e2e: pass=${out.pass}`);
  } catch (e) {
    out.pass = false;
    out.error = (e as Error).message;
    log?.('compassmenu e2e error: ' + out.error);
  } finally {
    if (visibleCompassMenu()) dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    if (isShown(q('[data-name="Compass_ButtonShow"]'))) q('[data-name="Compass_ButtonShow"]')?.click();
    if (isShown(q('[data-name="Inventory_Base"]'))) hud.toggle('inventory', false);
    if (isShown(q('[data-name="Status_MainWnd"]'))) hud.toggle('character', false);
    if (isShown(q('[data-name="Map_Base"]'))) hud.toggle('map', false);
  }
  return out;
}
