/**
 * play.html?e2e=cornerbuttons: PARITY-GAPS #19 (./corner-buttons.ts). In the world with the stock HUD: the web's
 * Readability / Hotbars / HUD Layout launchers aren't drawn; the lag meter, the Options tab and the chat window's
 * Chat / Buddy buttons are the topmost element at their centres; the Options window (opened from the Options tab)
 * holds Readability, Hotbars, Edit HUD Layout and the chat tools, and its Readability and Hotbars buttons open
 * those panels.
 */
import type { Hud } from '../index';
import { CORNER_LAUNCHERS } from './corner-buttons';

export interface CornerButtonsE2eOptions { hud: Hud; log(s: string): void }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
const drawn = (e: Element | null) => !!e && (e as HTMLElement).getClientRects().length > 0 && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden';
/** Is `e` (or a descendant) the topmost element at its own centre? */
function onTop(e: HTMLElement | null) {
  if (!e || !drawn(e)) return { drawn: false, onTop: false, top: null as string | null };
  const r = e.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) as HTMLElement | null;
  return { drawn: true, onTop: !!hit && (hit === e || e.contains(hit)), top: hit ? (hit.dataset.name ?? hit.className ?? hit.tagName).toString().slice(0, 40) : null };
}

/** Opens the Options window from the Options tab (through #1567's stock Options popup menu). */
async function openOptionsWindow() {
  q('[data-name="Tab_Button_Options"]')!.click();
  await sleep(200);
  const optRow = q('.uia-optmenu-row[data-action="options"]');
  if (optRow && drawn(optRow)) optRow.click();
  await sleep(300);
}

export async function cornerButtonsE2e(o: CornerButtonsE2eOptions) {
  const out: Record<string, unknown> = {};
  try {
    const t0 = performance.now();
    while (!(q('[data-name="Tab_Button_Options"]') && [...document.querySelectorAll<HTMLElement>('[title^="Latency"]')].some(drawn))) {
      if (performance.now() - t0 > 30000) throw new Error('timed out waiting for the Options tab and the lag meter');
      await sleep(200);
    }
    await sleep(500);
    out.launchers = Object.fromEntries(CORNER_LAUNCHERS.map((s) => [s, drawn(q(s))]));
    const lag = [...document.querySelectorAll<HTMLElement>('[title^="Latency"]')].find(drawn) ?? null;
    out.stock = { lag: onTop(lag), options: onTop(q('[data-name="Tab_Button_Options"]')),
      chat: onTop(q('[data-name="Chat_Text_Button_Chat"]')), buddy: onTop(q('[data-name="Chat_Text_Button_Community"]')) };
    await openOptionsWindow();
    const win = q('.uia-options');
    const labels = win ? [...win.querySelectorAll('button')].map((b) => b.textContent?.trim()) : [];
    out.optionsWindow = { open: drawn(win), buttons: labels, chatTools: !!win?.querySelector('.mxo-chat-tools') };
    win?.querySelector<HTMLElement>('[data-opens="readability"]')?.click();
    await sleep(300);
    out.readabilityOpens = drawn(q('.mxo-readability'));
    q<HTMLButtonElement>('.mxo-readability header button')?.click(); // Done
    await openOptionsWindow();
    q('.uia-options [data-opens="hotbars"]')?.click();
    await sleep(300);
    out.hotbarsOpens = drawn(q('.mxo-hotbar-settings'));
    q('.mxo-hotbar-launch')?.click(); // toggles the settings closed again
    const st = out.stock as Record<string, { drawn: boolean; onTop: boolean }>;
    const ow = out.optionsWindow as { open: boolean; buttons: (string | undefined)[]; chatTools: boolean };
    out.pass = Object.values(out.launchers as Record<string, boolean>).every((v) => !v)
      && Object.values(st).every((s) => s.drawn && s.onTop)
      && ow.open && ['Readability', 'Hotbars', 'Edit HUD Layout', 'Copy chat'].every((l) => ow.buttons.includes(l)) && ow.chatTools
      && out.readabilityOpens === true && out.hotbarsOpens === true;
  } catch (e) {
    Object.assign(out, { pass: false, error: (e as Error).message });
  }
  o.log(`cornerbuttons e2e: ${JSON.stringify(out)}`);
  return out;
}
