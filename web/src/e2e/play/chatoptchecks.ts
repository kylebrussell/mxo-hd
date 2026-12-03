/**
 * ?e2e=chatoptchecks: PARITY-GAPS #14 (the eight chat option checks in Chat_Options.uia, client.dll 0x6206dc10):
 *   1. Open Chat Options → Options tab: all 8 rows enabled and match client.dll defaults; Cancel discards unsaved toggle.
 *   2. Modal Chat Mode (ChatModal): default blurs on Enter; enabled keeps input focused on Enter until Escape.
 *   3. Classic Chat Mode (ChatClassicMode): default keeps active channel on `/cc`; disabled switches active channel on `/cc`.
 *   4. Safe Chat (FilterChat): loads resource/misc/filterwords.txt; Accept & `/safechat` emit stock 0x1e000013 / 0x1e000014.
 *   5. Block unknown Matrix IMs & External IMs (0x62253420): filters non-buddy incoming tells while allowing buddies.
 *   6. Display Crew Notifications (CrewStatusChangeNotifications, 0x621a9d10): gates 0x76 crew online/offline notices.
 *   7. Moving cancels AFK (AFK_Auto_cancel, 0x62224a26) & Auto AFK (AFK_Auto_On, 0x62173779): tested with live 2a RPCs.
 *   8. Default + Accept restores all defaults and cleans up AFK / synthetic state so reruns start clean.
 */
import type { PlayE2e } from '../registry';
import { chatOptionsNow } from '../../ui/uia/hud';
import { hudPrefs } from '../../ui/prefs';
import { DEFAULT_CHAT_OPTIONS, IDLE_AFK_MS, OPTION_ROWS, type ChatOptionId } from '../../ui/parity/chat-options';
import { clickWidget } from '../../ui/parity/e2e';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 8000, every = 80): Promise<T> {
  const t0 = performance.now();
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
    await sleep(every);
  }
}

/** Builds a synthetic server 0x2e incoming Tell packet matching parseChatLine (src/net/game.ts). */
function makeTellPacket(from: string, text: string): Uint8Array {
  const enc = new TextEncoder();
  const f = enc.encode(from), t = enc.encode(text);
  // 2e <type=0x11> 00 <charId u32> <handle off u16=36> <room off u16=0> <msg off u16> <23 zeros> <sized handle> <sized msg>
  const handleOff = 36;
  const msgOff = handleOff + 2 + f.length + 1;
  const out = new Uint8Array(msgOff + 2 + t.length + 1);
  const v = new DataView(out.buffer);
  out[0] = 0x2e; out[1] = 0x11; out[2] = 0x00;
  v.setUint32(3, 0, true);
  v.setUint16(7, handleOff, true);
  v.setUint16(9, 0, true);
  v.setUint16(11, msgOff, true);
  v.setUint16(handleOff, f.length + 1, true);
  out.set(f, handleOff + 2);
  v.setUint16(msgOff, t.length + 1, true);
  out.set(t, msgOff + 2);
  return out;
}

const run: PlayE2e = async ({ hud, play }) => {
  const co = await until(() => chatOptionsNow, 'Chat Options (uia HUD)', 30000);
  const social = await until(() => play.social(), 'social mount', 15000);
  const prefs = hudPrefs();
  const v = co.view!;
  const node = (name: string) => v.node(name)?.el as HTMLElement | undefined;
  const r: Record<string, any> = {};

  const openOptions = async () => {
    co.toggle(true);
    clickWidget(node('ChatOptions_OptionTab'), 'Options tab');
    await sleep(120);
  };
  const checkEl = (id: ChatOptionId) =>
    node('ChatOption_OptionList')?.querySelector<HTMLElement>(`[data-option="${id}"] [data-name="Check_Option"]`);
  const setOptionViaUi = async (id: ChatOptionId, want: boolean) => {
    await openOptions();
    const cur = !!checkEl(id)?.classList.contains('on');
    if (cur !== want) { clickWidget(checkEl(id), `option ${id}`); await sleep(60); }
    clickWidget(node('Chat_Button_Accept'), 'Accept');
    await until(() => !co.open, 'Chat Options closed', 3000);
  };
  const typeInChat = (text: string) => {
    const inp = co.input as HTMLInputElement;
    inp.focus();
    inp.value = text;
    inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
  };

  try {
    // Ensure a clean starting baseline via Default + Accept.
    await openOptions();
    clickWidget(node('Chat_Button_Default'), 'Default');
    await sleep(80);
    clickWidget(node('Chat_Button_Accept'), 'Accept');
    await until(() => !co.open, 'Chat Options closed', 3000);

    // 1. Verify all 8 rows enabled, at stock defaults, and Cancel discards unsaved toggle.
    await openOptions();
    const rows = [...(node('ChatOption_OptionList')?.querySelectorAll<HTMLElement>('[data-option]') ?? [])];
    const initialChecked = Object.fromEntries(rows.map((el) => [el.dataset.option!, !!el.querySelector('[data-name="Check_Option"]')?.classList.contains('on')]));
    const allEnabled = rows.length === OPTION_ROWS.length && rows.every((el) => !el.querySelector('[data-name="Check_Option"]')?.classList.contains('off'));
    const defaultsOk = OPTION_ROWS.every((o) => initialChecked[o.id] === DEFAULT_CHAT_OPTIONS[o.id]);
    clickWidget(checkEl('modal'), 'modal toggle (unsaved)');
    await sleep(60);
    const toggledDraft = !!checkEl('modal')?.classList.contains('on');
    clickWidget(node('Chat_Button_Close'), 'Cancel');
    await until(() => !co.open, 'Chat Options cancelled', 3000);
    r.ui = { count: rows.length, allEnabled, defaultsOk, toggledDraft, cancelPreserved: prefs.prefs.chatOptions.modal === false };

    // 2. Modal Chat Mode (ChatModal): default blurs on Enter; enabled stays focused until Escape.
    typeInChat('/area');
    const blurredDefault = !co.inputFocused;
    await setOptionViaUi('modal', true);
    typeInChat('/area');
    const stayedFocused = co.inputFocused;
    (co.input as HTMLInputElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
    const escBlurred = !co.inputFocused;
    r.modal = { blurredDefault, stayedFocused, escBlurred };

    // 3. Classic Chat Mode (ChatClassicMode): default keeps 'area' on `/cc hi`; disabled switches to 'crew'.
    typeInChat('/area');
    typeInChat('/cc classiccheck1');
    const classicKeptArea = co.channel === 'area';
    await setOptionViaUi('classic', false);
    typeInChat('/cc classiccheck2');
    const nonClassicSwitchedCrew = co.channel === 'crew';
    typeInChat('/area');
    r.classic = { classicKeptArea, nonClassicSwitchedCrew };

    // 4. Safe Chat (FilterChat): filterwords.txt loaded; Accept + /safechat emit stock notices.
    await until(() => co.filterWordsLoaded > 0, 'filterwords.txt loaded', 8000);
    const chatIdx0 = hud.state.chat.length;
    await setOptionViaUi('safeChat', false);
    const disabledNotice = hud.state.chat.slice(chatIdx0).some((e) => /profanity filter is now disabled/i.test(e.line.text));
    const chatIdx1 = hud.state.chat.length;
    hud.core.submitChat('/safechat', 'area');
    await sleep(80);
    const enabledNotice = hud.state.chat.slice(chatIdx1).some((e) => /profanity filter is now enabled/i.test(e.line.text));
    r.safeChat = { wordsLoaded: co.filterWordsLoaded, disabledNotice, enabledNotice, restoredOn: prefs.prefs.chatOptions.safeChat === true };

    // 5. Block unknown Matrix IMs & External IMs (0x62253420).
    await setOptionViaUi('blockMatrixIms', true);
    await setOptionViaUi('blockExternalIms', true);
    hud.state.buddies.set('TestBuddyM', { online: true });
    hud.state.buddies.set('AIM+TestBuddyE', { online: true });
    const countTell = (from: string, tag: string) => {
      const before = hud.state.chat.length;
      hud.state.onRpc(makeTellPacket(from, tag), performance.now());
      return hud.state.chat.slice(before).some((e) => e.line.channel === 'tell' && e.line.text === tag);
    };
    const matrixStrangerBlocked = !countTell('SOE+MXO+Recursion+StrangerMatrix', 'm1');
    const matrixBuddyAllowed = countTell('SOE+MXO+Recursion+TestBuddyM', 'm2');
    const extStrangerBlocked = !countTell('AIM+StrangerExt', 'e1');
    const extBuddyAllowed = countTell('AIM+TestBuddyE', 'e2');
    hud.state.buddies.delete('TestBuddyM');
    hud.state.buddies.delete('AIM+TestBuddyE');
    r.imBlock = { matrixStrangerBlocked, matrixBuddyAllowed, extStrangerBlocked, extBuddyAllowed };

    // 6. Display Crew Notifications (CrewStatusChangeNotifications, 0x621a9d10 + RPC 0x76).
    const prevCrew = social.model.crew;
    social.model.crew = {
      crewId: 999999, org: 1, captain: 1, firstMate: 0, money: 0, name: 'TestCrew',
      members: [{ charId: 777777, handle: 'CrewMateTest', online: false }],
    };
    const sendCrewStatus = (online: boolean) => {
      const pkt = new Uint8Array(7);
      const dv = new DataView(pkt.buffer);
      pkt[0] = 0x76; pkt[1] = 0x02; dv.setUint32(2, 777777, true); pkt[6] = online ? 1 : 0;
      social.model.onRpc(pkt, performance.now());
      social.model.changed();
    };
    const ci0 = hud.state.chat.length;
    sendCrewStatus(true);
    await sleep(60);
    const crewOnShown = hud.state.chat.slice(ci0).some((e) => e.line.text.includes('CrewMateTest') && /online/i.test(e.line.text));
    await setOptionViaUi('crewNotices', false);
    const ci1 = hud.state.chat.length;
    sendCrewStatus(false);
    await sleep(60);
    const crewOffSuppressed = !hud.state.chat.slice(ci1).some((e) => e.line.text.includes('CrewMateTest'));
    const crewStateUpdated = social.model.crew?.members[0]?.online === false;
    social.model.crew = prevCrew;
    r.crewNotices = { crewOnShown, crewOffSuppressed, crewStateUpdated };

    // 7. Moving cancels AFK (AFK_Auto_cancel) & Auto AFK when idling (AFK_Auto_On).
    social.setAfk(false);
    await sleep(60);
    hud.core.submitChat('/afk', 'area');
    await sleep(60);
    const manualAfkOn = social.afk.on === true;
    await setOptionViaUi('moveCancelsAfk', false);
    social.recordActivity(true);
    const stayedAfkWhenDisabled = social.afk.on === true;
    await setOptionViaUi('moveCancelsAfk', true);
    social.recordActivity(true);
    const clearedAfkOnMove = social.afk.on === false;

    // Auto AFK off first: with the 50 ms threshold set before it, the page's own idle check can fire during the UI
    // steps (it did at 95% CPU) and set AFK while the option is still on.
    await setOptionViaUi('autoAfk', false);
    social.setIdleAfkMs(50);
    social.checkIdle(performance.now() + 200);
    const idleBlockedWhenDisabled = social.afk.on === false;
    await setOptionViaUi('autoAfk', true);
    social.checkIdle(performance.now() + 200);
    const idleTriggeredAfk = social.afk.on === true;
    social.setIdleAfkMs(IDLE_AFK_MS);
    social.setAfk(false);
    r.afk = { manualAfkOn, stayedAfkWhenDisabled, clearedAfkOnMove, idleBlockedWhenDisabled, idleTriggeredAfk, cleanedUp: social.afk.on === false };

    // 8. Default + Accept restores every option cleanly.
    await openOptions();
    clickWidget(node('Chat_Button_Default'), 'Default');
    await sleep(80);
    clickWidget(node('Chat_Button_Accept'), 'Accept');
    await until(() => !co.open, 'Chat Options closed', 3000);
    const restoredAll = OPTION_ROWS.every((o) => prefs.prefs.chatOptions[o.id] === DEFAULT_CHAT_OPTIONS[o.id]);
    r.restored = { restoredAll, options: { ...prefs.prefs.chatOptions } };
  } finally {
    social.setIdleAfkMs(IDLE_AFK_MS);
    social.setAfk(false);
    prefs.set({ chatOptions: { ...DEFAULT_CHAT_OPTIONS }, chatChannel: 'area' });
    if (co.open) co.toggle(false);
  }

  const pass = r.ui?.allEnabled && r.ui?.defaultsOk && r.ui?.toggledDraft && r.ui?.cancelPreserved
    && r.modal?.blurredDefault && r.modal?.stayedFocused && r.modal?.escBlurred
    && r.classic?.classicKeptArea && r.classic?.nonClassicSwitchedCrew
    && r.safeChat?.wordsLoaded > 0 && r.safeChat?.disabledNotice && r.safeChat?.enabledNotice && r.safeChat?.restoredOn
    && r.imBlock?.matrixStrangerBlocked && r.imBlock?.matrixBuddyAllowed && r.imBlock?.extStrangerBlocked && r.imBlock?.extBuddyAllowed
    && r.crewNotices?.crewOnShown && r.crewNotices?.crewOffSuppressed && r.crewNotices?.crewStateUpdated
    && r.afk?.manualAfkOn && r.afk?.stayedAfkWhenDisabled && r.afk?.clearedAfkOnMove && r.afk?.idleBlockedWhenDisabled && r.afk?.idleTriggeredAfk && r.afk?.cleanedUp
    && r.restored?.restoredAll;
  return { pass, ...r };
};

export default run;
