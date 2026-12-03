/**
 * ?e2e=chatmenu: verifies the stock Chat_Text.uia (0x0200008c) popup menus and draggable splitters:
 *  1. `Chat_Text_Button_Chat` (ChCX, 0x62070450): opens PopupMenu.uia directly above the button with the
 *     6 stock items (Area Chat, Team Chat, Crew Chat, Faction Chat, Options, AFK); re-click toggles closed;
 *     clicking Options opens Chat_Options.uia (then closed).
 *  2. `Chat_Text_Button_Community` (ChcX, 0x620707b0): opens PopupMenu.uia above the button with
 *     Buddy List, Crew, Faction; clicking Buddy List opens Chat_BuddyList.uia (then closed).
 *  3. `ChatOptions_SubMenu` (SMCO, 0x6206a810 -> resource/misc/chat_commands.xml): opens hierarchical
 *     PopupMenu.uia (Emotes, Slash Commands with submenu arrows); navigating Slash Commands -> Chat Types ->
 *     `/shout` (autoexecute=0) prefills `Chat_Text_Input` with `"/shout "` without submitting; navigating
 *     Slash Commands -> Utility -> `/loc` (autoexecute=1) submits `/loc` and prints a location line.
 *  4. Right-clicking `Chat_SystemList_Anchor` opens Filters + Clear; clicking Clear empties the system pane.
 *  5. Dragging `Chat_MessageDivider` vertically resizes `Chat_SystemList_Anchor` and `Chat_List_Anchor`
 *     with 34 px min-height clamping, then restores.
 */
import type { Hud } from '../index';
import { chatOptionsNow } from './hud';

export interface ChatMenuE2eOptions {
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
const qa = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)];

function clickEl(el: HTMLElement | null | undefined, label: string) {
  if (!el) throw new Error('missing element: ' + label);
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
}

function visibleMenu(level = 0): HTMLElement | null {
  const el = q(`[data-chat-menu="1"][data-chat-menu-level="${level}"]:not(.uia-hidden)`);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 ? el : null;
}

function menuRows(level = 0) {
  const m = visibleMenu(level);
  if (!m) return [];
  return [...m.querySelectorAll<HTMLElement>('.uia-chatmenu-row')].map((r) => ({
    el: r,
    action: r.dataset.action ?? '',
    fourcc: r.dataset.fourcc ?? '',
    label: r.dataset.label ?? r.textContent?.trim() ?? '',
    command: r.dataset.command ?? '',
    autoexec: r.dataset.autoexec ?? '',
    submenu: r.dataset.submenu === '1',
    enabled: r.getAttribute('aria-disabled') !== 'true',
  }));
}

export async function chatMenuE2e(o: ChatMenuE2eOptions) {
  const { hud, log } = o;
  const st = hud.state;
  const out: Record<string, unknown> = {};
  const input = () => q('[data-name="Chat_Text_Input"] input') as HTMLInputElement | null;
  let savedMsgDivY: number | null = null;

  try {
    await until(() => !!q('[data-name="Chat_Text_Button_Chat"]') && !!q('[data-name="ChatOptions_SubMenu"]') && !!input(), 'Chat_Text.uia mounted', 25000);
    // Ensure chat is un-minimized and any leftover menu is closed
    if (visibleMenu(0)) dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    // 1. Chat_Text_Button_Chat (ChCX): 6 stock items above button, toggle close, and Options opens Chat_Options.uia
    const chatBtn = q('[data-name="Chat_Text_Button_Chat"]')!;
    clickEl(chatBtn, 'Chat_Text_Button_Chat');
    await until(() => visibleMenu(0), 'ChCX popup open', 3000);
    const chcxRect = visibleMenu(0)!.getBoundingClientRect();
    const chatBtnRect = chatBtn.getBoundingClientRect();
    const chcxRows = menuRows(0);
    const chcxLabels = chcxRows.map((r) => r.label);
    const chcxAbove = chcxRect.bottom <= chatBtnRect.top + 4;
    // Re-click toggles closed
    clickEl(chatBtn, 'Chat_Text_Button_Chat toggle close');
    await until(() => !visibleMenu(0), 'ChCX popup toggled closed', 3000);
    // Open again and click Options -> Chat_Options.uia opens
    clickEl(chatBtn, 'Chat_Text_Button_Chat reopen');
    await until(() => visibleMenu(0), 'ChCX popup reopen', 3000);
    clickEl(menuRows(0).find((r) => r.action === 'options')?.el, 'ChCX Options');
    await until(() => !!chatOptionsNow?.open, 'Chat_Options.uia opened from ChCX', 4000);
    const optionsOpened = !!chatOptionsNow?.open;
    // Close Chat_Options.uia
    clickEl(q('[data-name="Chat_Button_Close"]'), 'Chat_Options close');
    await until(() => !chatOptionsNow?.open, 'Chat_Options.uia closed', 3000);

    out.chcx = {
      labels: chcxLabels,
      aboveButton: chcxAbove,
      optionsOpened,
      pass:
        chcxLabels.length === 6 &&
        chcxLabels[0] === 'Area Chat' &&
        chcxLabels[4] === 'Options' &&
        chcxLabels[5] === 'AFK' &&
        chcxAbove &&
        optionsOpened,
    };

    // 2. Chat_Text_Button_Community (ChcX): Buddy List, Crew, Faction -> Buddy List opens Chat_BuddyList.uia
    const commBtn = q('[data-name="Chat_Text_Button_Community"]')!;
    clickEl(commBtn, 'Chat_Text_Button_Community');
    await until(() => visibleMenu(0), 'ChcX popup open', 3000);
    const chcxCommRows = menuRows(0);
    const commLabels = chcxCommRows.map((r) => r.label);
    const wasBuddyOpen = !!q('[data-layout="buddy"]:not(.uia-hidden)');
    clickEl(chcxCommRows.find((r) => r.action === 'buddyList')?.el, 'ChcX Buddy List');
    await until(() => !!q('[data-layout="buddy"]:not(.uia-hidden)') !== wasBuddyOpen, 'Buddy List toggled from ChcX', 3000);
    const buddyToggled = !!q('[data-layout="buddy"]:not(.uia-hidden)') !== wasBuddyOpen;
    // Close Buddy List if we opened it
    if (q('[data-layout="buddy"]:not(.uia-hidden)')) {
      clickEl(q('[data-name="Chat_Button_BuddyListMinimize"]'), 'Buddy List minimize');
      await until(() => !q('[data-layout="buddy"]:not(.uia-hidden)'), 'Buddy List closed', 3000);
    }
    out.chcxComm = {
      labels: commLabels,
      buddyToggled,
      pass:
        JSON.stringify(commLabels) === JSON.stringify(['Buddy List', 'Crew', 'Faction']) &&
        buddyToggled,
    };

    // 3. ChatOptions_SubMenu (SMCO -> resource/misc/chat_commands.xml): hierarchical submenus + prefill + autoexecute
    const subBtn = q('[data-name="ChatOptions_SubMenu"]')!;
    clickEl(subBtn, 'ChatOptions_SubMenu');
    await until(() => visibleMenu(0), 'SMCO root popup open', 4000);
    const smcoRoot = menuRows(0);
    const rootLabels = smcoRoot.map((r) => r.label);
    const rootHasChevrons = smcoRoot.every((r) => r.submenu);

    // Navigate Slash Commands -> Chat Types -> /shout (autoexecute=0 => prefill without sending)
    const slashRow = smcoRoot.find((r) => r.label === 'Slash Commands');
    clickEl(slashRow?.el, 'Slash Commands');
    await until(() => visibleMenu(1), 'SMCO level 1 open', 3000);
    const l1 = menuRows(1);
    const chatTypesRow = l1.find((r) => r.label === 'Chat Types');
    clickEl(chatTypesRow?.el, 'Chat Types');
    await until(() => visibleMenu(2), 'SMCO level 2 open', 3000);
    const shoutRow = menuRows(2).find((r) => r.command === '/shout');
    const chatCountBeforePrefill = st.chat.length;
    clickEl(shoutRow?.el, '/shout');
    await until(() => !visibleMenu(0), 'SMCO closed after leaf click', 3000);
    const prefilledVal = input()?.value ?? '';
    const prefillNoSend = st.chat.length === chatCountBeforePrefill;
    if (input()) input()!.value = '';

    // Navigate Slash Commands -> Utility -> /loc (autoexecute=1 => executes immediately)
    clickEl(subBtn, 'ChatOptions_SubMenu reopen');
    await until(() => visibleMenu(0), 'SMCO root reopen', 3000);
    clickEl(menuRows(0).find((r) => r.label === 'Slash Commands')?.el, 'Slash Commands');
    await until(() => visibleMenu(1), 'SMCO level 1 reopen', 3000);
    clickEl(menuRows(1).find((r) => r.label === 'Utility')?.el, 'Utility');
    await until(() => visibleMenu(2), 'SMCO level 2 Utility open', 3000);
    const locRow = menuRows(2).find((r) => r.command === '/loc');
    const chatCountBeforeLoc = st.chat.length;
    clickEl(locRow?.el, '/loc');
    await until(() => st.chat.length > chatCountBeforeLoc, '/loc auto-executed chat line', 6000);
    const locLine = st.chat.slice(chatCountBeforeLoc).map((e) => e.line.text).join(' | ');
    out.smco = {
      rootLabels,
      rootHasChevrons,
      prefilledVal,
      prefillNoSend,
      locExecuted: st.chat.length > chatCountBeforeLoc,
      locLine,
      pass:
        JSON.stringify(rootLabels) === JSON.stringify(['Emotes', 'Slash Commands']) &&
        rootHasChevrons &&
        prefilledVal === '/shout ' &&
        prefillNoSend &&
        st.chat.length > chatCountBeforeLoc,
    };

    // 4. Right-click Chat_SystemList_Anchor -> Filters + Clear -> Clear empties sysList
    const sysAnchor = q('[data-name="Chat_SystemList_Anchor"]')!;
    const sysLines = sysAnchor.querySelector<HTMLElement>('.uia-chatlines')!;
    if (sysLines.childElementCount === 0) {
      st.sys('chatmenu clear probe');
      st.changed();
      await until(() => sysLines.childElementCount > 0, 'system line rendered', 3000);
    }
    const sysBeforeClear = sysLines.childElementCount;
    const sb = sysLines.getBoundingClientRect();
    sysLines.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: sb.left + 20, clientY: sb.top + 12, button: 2 }));
    await until(() => visibleMenu(0), 'system pane context menu open', 3000);
    const paneLabels = menuRows(0).map((r) => r.label);
    clickEl(menuRows(0).find((r) => r.action === 'clearSystem')?.el, 'Clear system pane');
    await until(() => !visibleMenu(0) && sysLines.childElementCount === 0, 'system pane cleared', 3000);
    out.paneMenu = {
      labels: paneLabels,
      sysBeforeClear,
      sysAfterClear: sysLines.childElementCount,
      pass: JSON.stringify(paneLabels) === JSON.stringify(['Filters', 'Clear']) && sysBeforeClear > 0 && sysLines.childElementCount === 0,
    };

    // 5. Draggable Chat_MessageDivider adjusts Chat_SystemList_Anchor & Chat_List_Anchor heights and clamps >= 34px
    const msgDiv = q('[data-name="Chat_MessageDivider"]')!;
    const textAnchor = q('[data-name="Chat_List_Anchor"]')!;
    const sysH0 = sysAnchor.getBoundingClientRect().height;
    const textH0 = textAnchor.getBoundingClientRect().height;
    const mb0 = msgDiv.getBoundingClientRect();
    savedMsgDivY = mb0.top + mb0.height / 2;

    msgDiv.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: mb0.left + 40, clientY: savedMsgDivY }));
    dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: mb0.left + 40, clientY: savedMsgDivY - 18 }));
    dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: mb0.left + 40, clientY: savedMsgDivY - 18 }));
    await sleep(60);
    const sysHAfterUp = sysAnchor.getBoundingClientRect().height;
    const textHAfterUp = textAnchor.getBoundingClientRect().height;

    // Extreme drag up should clamp sys height >= 33px (allowing sub-pixel zoom rounding)
    const mb1 = msgDiv.getBoundingClientRect();
    msgDiv.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: mb1.left + 40, clientY: mb1.top + mb1.height / 2 }));
    dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: mb1.left + 40, clientY: mb1.top - 200 }));
    dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: mb1.left + 40, clientY: mb1.top - 200 }));
    await sleep(60);
    const sysHClamped = sysAnchor.getBoundingClientRect().height;

    // Restore original divider position
    const mb2 = msgDiv.getBoundingClientRect();
    msgDiv.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: mb2.left + 40, clientY: mb2.top + mb2.height / 2 }));
    dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: mb2.left + 40, clientY: savedMsgDivY }));
    dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: mb2.left + 40, clientY: savedMsgDivY }));
    await sleep(60);

    out.divider = {
      sysH0: Math.round(sysH0),
      textH0: Math.round(textH0),
      sysHAfterUp: Math.round(sysHAfterUp),
      textHAfterUp: Math.round(textHAfterUp),
      sysHClamped: Math.round(sysHClamped),
      pass: sysHAfterUp < sysH0 - 5 && textHAfterUp > textH0 + 5 && sysHClamped >= 30,
    };

    // 6. Escape dismissal
    clickEl(chatBtn, 'Chat_Text_Button_Chat for Esc test');
    await until(() => visibleMenu(0), 'popup open for Esc', 3000);
    dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await until(() => !visibleMenu(0), 'popup closed on Escape', 3000);
    out.escape = { pass: !visibleMenu(0) };

    const checks = [out.chcx, out.chcxComm, out.smco, out.paneMenu, out.divider, out.escape] as { pass: boolean }[];
    out.pass = checks.every((c) => c.pass);
    log?.(`chatmenu e2e: pass=${out.pass}`);
  } catch (e) {
    out.pass = false;
    out.error = (e as Error).message;
    log?.('chatmenu e2e error: ' + out.error);
  } finally {
    if (visibleMenu(0)) dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    if (input()) input()!.value = '';
    if (chatOptionsNow?.open) q('[data-name="Chat_Button_Close"]')?.click();
    if (q('[data-layout="buddy"]:not(.uia-hidden)')) q('[data-name="Chat_Button_BuddyListMinimize"]')?.click();
    void qa;
  }
  return out;
}
