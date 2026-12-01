/**
 * play.html?e2e=optionsmenu: PARITY-GAPS #18 (./options-menu.ts, client.dll 0x620fec00 / 0x620fee9e).
 * Verifies the Options tab (`Tab_Button_Options`) opens PopupMenu.uia directly above and right-aligned with the tab
 * with all 6 stock items (`Options (O)`, `World Events`, `Radio`, `Support`, `Help`, `Jackout`), toggles closed on
 * a second click and on Escape, opens the Options panel from `Options (O)`, opens CS Assist from `Support`, and
 * starts emergency jack-out (`80 fc 02`) from `Jackout` then cancels it by moving so the check is rerunnable.
 */
import type { ProxyClient } from '../../net/client';
import type { Hud } from '../index';
import type { ParityMount } from './mount';
import { JACKOUT_CANCELLED_STRING, JACKOUT_STARTED_STRING, parseChatStringId } from '../../net/session';

export interface OptionsMenuE2eOptions {
  hud: Hud;
  client: ProxyClient;
  parity(): ParityMount | undefined;
  phase(): string;
  nudge(dx: number): void;
  log(s: string): void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 10000, every = 100): Promise<T> {
  const t0 = performance.now();
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
    await sleep(every);
  }
}
const q = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
const drawn = (e: Element | null) => !!e && (e as HTMLElement).getClientRects().length > 0 && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden';

export async function optionsMenuE2e(o: OptionsMenuE2eOptions) {
  const out: Record<string, any> = {};
  const uia = () => (window as any).mxoUia;
  const menu = () => uia()?.optionsMenu as {
    open: boolean;
    view?: { el: HTMLElement };
    close(): void;
    items(): { action: string; fourcc: string; text: string; enabled: boolean }[];
  } | undefined;
  const rowEl = (action: string) => menu()?.view?.el.querySelector<HTMLElement>(`.uia-optmenu-row[data-action="${action}"]`) ?? null;

  try {
    const tabBtn = await until(() => {
      const el = q('[data-name="Tab_Button_Options"]');
      return el && drawn(el) && menu() ? el : null;
    }, 'Tab_Button_Options and optionsMenu', 30000, 200);

    // Ensure clean starting state
    uia().toggleOptions(false);
    menu()!.close();
    if (o.parity()?.supportWin.isOpen) o.parity()!.supportWin.close();
    await sleep(100);

    // 1. First click opens PopupMenu.uia directly above & right-aligned with Tab_Button_Options (NOT .uia-options)
    tabBtn.click();
    await until(() => menu()!.open && drawn(menu()!.view?.el ?? null), 'options popup menu to open', 3000);
    await sleep(150);
    const items = menu()!.items();
    const btnRect = tabBtn.getBoundingClientRect();
    const popRect = menu()!.view!.el.getBoundingClientRect();
    const optionsOpenedOnTabClick = drawn(q('.uia-options'));
    const aboveTab = Math.abs(popRect.bottom - btnRect.top) <= 3;
    const rightAligned = Math.abs(popRect.right - btnRect.right) <= 3;
    const hasArt = [...menu()!.view!.el.querySelectorAll<HTMLElement>('.uia-piece, .uia-w')].some((el) => el.style.backgroundImage.includes('url('));
    out.open = {
      items,
      hasArt,
      optionsOpenedOnTabClick,
      aboveTab,
      rightAligned,
      btnRect: { left: Math.round(btnRect.left), top: Math.round(btnRect.top), right: Math.round(btnRect.right), bottom: Math.round(btnRect.bottom) },
      popRect: { left: Math.round(popRect.left), top: Math.round(popRect.top), right: Math.round(popRect.right), bottom: Math.round(popRect.bottom) },
    };

    // 2. Second click on Tab_Button_Options toggles the popup closed (client.dll 0x620fec39)
    tabBtn.click();
    await until(() => !menu()!.open, 'second click on Tab_Button_Options to close popup', 2000);
    out.toggleClosed = !menu()!.open;

    // 3. Escape closes the popup
    tabBtn.click();
    await until(() => menu()!.open, 'popup reopen before Escape', 2000);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await until(() => !menu()!.open, 'Escape to close popup', 2000);
    out.escClosed = !menu()!.open;

    // 4. Options (O) opens the Options panel and closes the popup
    tabBtn.click();
    await until(() => menu()!.open, 'popup open for Options item', 2000);
    rowEl('options')!.click();
    await until(() => !menu()!.open && drawn(q('.uia-options')), 'Options window to open from menu', 3000);
    out.optionsAction = { menuClosed: !menu()!.open, panelOpen: drawn(q('.uia-options')) };
    uia().toggleOptions(false);
    await sleep(100);

    // 5. Support opens CS Assist (#17) and closes the popup
    tabBtn.click();
    await until(() => menu()!.open, 'popup open for Support item', 2000);
    rowEl('support')!.click();
    await until(() => !menu()!.open && !!o.parity()?.supportWin.isOpen, 'CS Assist to open from menu', 8000);
    out.supportAction = { menuClosed: !menu()!.open, supportOpen: !!o.parity()?.supportWin.isOpen };
    o.parity()!.supportWin.close();
    await until(() => !o.parity()?.supportWin.isOpen, 'CS Assist to close', 3000);

    // 6. Jackout sends 80 fc 02 (server sends JackoutStarted 0x2e000023); nudge cancels it cleanly (0x2e000025)
    const tJack = performance.now();
    tabBtn.click();
    await until(() => menu()!.open, 'popup open for Jackout item', 2000);
    rowEl('jackout')!.click();
    await until(() => !menu()!.open && o.phase() === 'jackingOut', 'phase jackingOut after clicking Jackout', 3000);
    await until(() => o.client.rpcs.some((r) => r.src === 'self' && r.at >= tJack && parseChatStringId(r.bytes) === JACKOUT_STARTED_STRING),
      'server JackoutStartedStringId (0x2e000023)', 8000);
    const tCancel = performance.now();
    o.nudge(40);
    await until(() => o.phase() === 'world' && o.client.rpcs.some((r) => r.src === 'self' && r.at >= tCancel && parseChatStringId(r.bytes) === JACKOUT_CANCELLED_STRING),
      'server JackoutCancelledStringId (0x2e000025) and phase return to world', 8000);
    o.nudge(-40);
    await sleep(200);
    out.jackoutAction = { started: true, cancelled: o.phase() === 'world' };

    const expectedOrder = ['options', 'worldEvents', 'radio', 'support', 'help', 'jackout'];
    const orderOk = items.map((i) => i.action).join(',') === expectedOrder.join(',');
    const labelsOk = items[0]?.text === 'Options (O)'
      && items[1]?.text === 'World Events'
      && items[2]?.text === 'Radio'
      && items[3]?.text === 'Support'
      && items[4]?.text === 'Help'
      && items[5]?.text === 'Jackout';
    out.pass = orderOk && labelsOk && hasArt && !optionsOpenedOnTabClick && aboveTab && rightAligned
      && out.toggleClosed && out.escClosed
      && out.optionsAction.menuClosed && out.optionsAction.panelOpen
      && out.supportAction.menuClosed && out.supportAction.supportOpen
      && out.jackoutAction.started && out.jackoutAction.cancelled;
  } catch (e) {
    out.pass = false;
    out.error = (e as Error).message;
  } finally {
    menu()?.close();
    uia()?.toggleOptions(false);
    if (o.parity()?.supportWin.isOpen) o.parity()!.supportWin.close();
  }
  o.log(`optionsmenu e2e: ${JSON.stringify(out)}`);
  return out;
}
