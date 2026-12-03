/**
 * play.html?e2e=parity: lane OpusWebParity's features against a disposable server (MXO_DEV_COMMANDS=1). Each step acts
 * through the stock windows (their widgets are clicked) and checks the server's answer. `&steps=subway,…` picks steps.
 *
 *   subway — `?subway` opens the nearest station's map (81 3a → 81 3d, 81 3e countdown); Cancel (81 3b) closes it;
 *            again, pick another station of the line and Accept (81 3c): the world reloads (81 07 … 06) and we stand
 *            at that station; then E on the subway car there (80 c7 … 02) opens the map without the dev command.
 *   collector — Azuna (Downtown, Creston Heights museum; a hardline trip there first): ten Function Data from ?additem,
 *            ?gotopos beside her, E (80 c8 <id> 01 00) opens collector.uia (81 15/13/14); Close (81 17 00…); E again,
 *            Accept (81 16): the server takes the ten and gives her Surveillance (5f, 5e), 81 17 … 01 shows the closing
 *            text; E once more (nothing to give: Accept disabled) and walk out of range: the client closes it.
 *   mail   — ?mailbot sends a mail with a Code Bit 1 ("You have new mail from MailBot."); /mail opens the inbox (81 ea);
 *            open it (81 f0 → 81 f3), Take All (81 fc → 81 fd, the Code Bit in the bag); Reply with a long body (81 ab /
 *            81 ac before 81 e5) and the Code Bit attached ("Mail sent successfully.", 5f); MailBot's answer carries
 *            both back; Delete both (81 f4 4), close (81 f6 4 5, 1 2) and open again: they are gone.
 *   release — ?die: ReleaseTimer.uia (590 s, the old Respawn button hidden); Reconstruct (81 4c) → the Loading Area → Mara;
 *            then with the timer cut to 3 s the client reconstructs by itself.
 *   Both steps rerun on one database: they count items before and after, delete their mail and recycle the item
 *   stacks they added; a send or listing refused by the client or the server fails at once with its line.
 *   teamfind — the team window's Seek (80 91) and Find: MissionTeamFind.uia's own search, Advanced Find's level check
 *            and 1..50 search (80 92 → 80 93), Invite SocialBot from the list (./team-find-e2e.ts).
 *   hardline — the booth menu, InGame_HardlineSelection.uia (Teleport to another city), the booth's Loading Area
 *            prompt and LoadingArea_HardlineSelection.uia back to the first hardline (./hardline-e2e.ts).
 *   upload — the booth's Upload answered in the stock "Upload Status" box: nothing left, then a Code Bit (./upload-e2e.ts).
 *   split  — the bag's right-click "Split Quantity...", "Choose Amount" (DepositWithdraw.uia) and the drop (68): a free
 *            slot, onto the new stack, Cancel / Escape, the page's empty space; merged back after (./split-e2e.ts).
 *   chatoptions — Chat_Options.uia from the chat's options button: Colors (ColorPick.uia: Area red, a red line),
 *            Options (Large: a line in the large font), Streams (the active channel), Default on each tab (./chat-options-e2e.ts).
 *   elevator — the nearest elevator panel opens ElevatorPanel.uia (81 3f): its page and floor display; Cancel (81 41);
 *            again, the next floor's button (81 40 → 81 42), one floor's step (play.ts elevatorCheck).
 *   simulacra — `?pet summon 616`: Simulacra.uia on 81 76; Passive / Stay / Follow / Defensive (81 7a / 81 7c) lit and
 *            confirmed by 81 78; a `?pet dummy` selected and Attack (81 7b); Deactivate closes it (./simulacra-e2e.ts).
 *   support — CS Assist: /bug (New Ticket, Bug, the bug box answered No), Instructions (81 be), the Knowledge Base
 *            (81 b9 / 81 bb), a ticket (81 ae → 81 af), /ccr and its list (81 b3 / 81 b5), Add Comment (81 b0), Delete
 *            (./support-e2e.ts).
 *   texts — the stock lines: an unknown /c and /f print "Unrecognized command.  Please try again."; /afk twice prints
 *            "You are now marked AFK." / "You are no longer marked AFK." beside the server's own notices.
 *   market — a Code Bit from ?additem; the Marketplace (as a booth's Marketplace opens it); Possessions > the Code Bit >
 *            the Sell dialog at 1000 (fee 30): 81 2b → 5f, the fee, 81 2c; Buying > Code Fragments > Code Bit finds it
 *            (81 24 → 81 25); Selling lists it (81 29 → 81 2a); De-list (81 26 → 5e, the fee again, 81 27).
 */
import type { ProxyClient } from '../../net/client';
import type { Hud } from '../index';
import type { ParityMount } from './mount';
import { isStation } from './subway-model';
import { nearestUsable } from '../../world/interact';
import { recycleRecord } from '../../net/items';
import { hardlineE2e, type HardlineE2eHooks } from './hardline-e2e';
import { uploadE2e } from './upload-e2e';
import type { UploadStatusBox } from './upload-status';
import { teamFindE2e, type TeamFindE2eHooks } from './team-find-e2e';
import { splitE2e } from './split-e2e';
import { chatOptionsE2e } from './chat-options-e2e';
import { simulacraE2e } from './simulacra-e2e';
import { supportE2e } from './support-e2e';

type V3 = [number, number, number];
export interface ParityE2eOptions {
  /** The live mount: play.ts remounts it on every world load (startSocial), so a ride replaces it. */
  parity(): ParityMount | undefined;
  hud: Hud;
  client: ProxyClient;
  feet(): V3 | null;
  log(s: string): void;
  /** The stock hardline windows' step (./hardline-e2e.ts): play.ts's booth, session phase and windows. */
  hardline?: HardlineE2eHooks;
  /** [#15] play.ts's elevator step through the stock ElevatorPanel.uia: Cancel, then the next floor's button. */
  elevator?(): Promise<Record<string, unknown>>;
  /** The team window and its Find / Seek (./team-find-e2e.ts), from the social mount. */
  teamFind?(): TeamFindE2eHooks | undefined;
  /** The logical district we are in (1 Richland, 2 Downtown, 3 International), and a hardline trip (play.ts hardlineTrip). */
  district?(): number | null;
  travel?(logical: number, hardline: number): Promise<unknown>;
  /** Where the stock client lets mail carry items (play.ts nearHardline), and the nearest hardline's arrival spot. */
  nearHardline?(): boolean;
  nearestHardlineSpot?(): Promise<V3 | null>;
  /** The session phase (world, loadingArea …) and leaving the Loading Area for a hardline (src/game/session.ts). */
  phase?(): string;
  leaveLoadingArea?(to: { logical: number; hardline: number }): boolean;
}
const params = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 15000, every = 100): Promise<T> {
  const t0 = performance.now();
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
    await sleep(every);
  }
}
export const clickWidget = (el: Element | undefined | null, what: string) => { if (!el) throw new Error('no widget ' + what); el.dispatchEvent(new MouseEvent('click', { bubbles: true })); };

export async function parityE2e(o: ParityE2eOptions) {
  const { hud, client, log } = o;
  const out: Record<string, any> = { steps: {} as Record<string, any> };
  const want = (params.get('steps') ?? 'subway').split(',');
  const step = async (name: string, f: () => Promise<Record<string, unknown>>) => {
    if (!want.includes(name)) return;
    const t = performance.now();
    try { const r = await f(); out.steps[name] = { ...r, ms: Math.round(performance.now() - t) }; log(`parity e2e ${name}: ${JSON.stringify(r)}`); }
    catch (e) { out.steps[name] = { pass: false, error: (e as Error).message, ms: Math.round(performance.now() - t) }; log(`parity e2e ${name} failed: ${(e as Error).message}`); }
  };
  const chat = (t: string) => hud.core.submitChat(t, 'area');
  const serverRecordAfter = (since: number, op: [number, number]) => client.rpcs.find((r) => r.src === 'self' && r.at >= since && r.bytes[0] === op[0] && r.bytes[1] === op[1]);

  // ---------------------------------------------------------------- the elevator panel (PARITY-GAPS #15), first: it needs
  // the Mara spawn's elevators (the subway, hardline and collector steps take us elsewhere)
  await step('elevator', async () => { if (!o.elevator) throw new Error('no elevator hook'); const r = await o.elevator(); return { ...r, pass: !!r.pass }; });

  await step('subway', async () => {
    let parity = o.parity()!, m = parity.subway;
    const r: Record<string, unknown> = {};
    const widget = (name: string) => parity.subwayWin.win?.view.node(name)?.el;
    // 1. Open (dev ?subway: the nearest station of the district, wherever we stand) and cancel.
    let t = performance.now();
    chat('?subway');
    await until(() => m.isOpen && parity.subwayWin.win?.isOpen, 'the subway map (81 3a, SubwayMapUI.uia)', 15000);
    r.open = { ms: Math.round(performance.now() - t), here: m.here, sent3d: m.log.some((l) => l.what.startsWith('open at')) };
    await until(() => m.countdown < 60, 'the departure countdown (81 3e)', 6000);
    r.countdown = parity.subwayWin.win!.view.node('TimeToDeparture')?.el.textContent ?? m.countdown;
    clickWidget(widget('Cancel'), 'Cancel');
    await until(() => !m.isOpen && !parity.subwayWin.win?.isOpen, 'the map to close after Cancel', 3000);
    r.cancel = true;
    await sleep(500);

    // 2. Open again, pick another station of our line and ride (Accept).
    t = performance.now();
    chat('?subway');
    await until(() => m.isOpen, 'the subway map again', 15000);
    const v = m.view!, here = m.here!;
    const line = v.lines.find((l) => l.index === here.line)!;
    const to = line.connectors.find((c) => c.index !== here.connector && isStation(line, c, v.world));
    if (!to) throw new Error(`line ${here.line} has no other station`);
    await m.pick(line.index, to.index);
    if (!m.selected) throw new Error('the pick was not selected');
    const before = o.feet();
    t = performance.now();
    clickWidget(widget('GO'), 'GO (Accept)');
    await until(() => serverRecordAfter(t, [0x81, 0x07]), 'the world reset (81 07) after 81 3c', 10000);
    await until(() => { const f = o.feet(); return f && Math.hypot(f[0] - to.pos[0], f[2] - to.pos[2]) < 600 && serverRecordAfter(t, [0x06, 0x0e]) ? f : null; }, 'arrival at the picked station', 60000, 250);
    const f = o.feet()!;
    r.ride = { to: `${v.world}/${line.index}/${to.index}`, ms: Math.round(performance.now() - t), from: before?.map(Math.round), at: f.map(Math.round), off: Math.round(Math.hypot(f[0] - to.pos[0], f[2] - to.pos[2])) };

    // 3. The subway car at the arrival platform: E on it (80 c7 … 02 00) opens the map without the dev command.
    // Wait for the arrival world to finish loading (its parity remount), else the map opens in the mount it replaces.
    const rideMount = parity;
    parity = await until(() => { const p = o.parity(); return p && p !== rideMount ? p : null; }, 'the arrival world to finish loading', 30000, 100);
    m = parity.subway;
    let car = await until(() => parity.subwayCars(o.feet() ?? f)[0], 'a subway car view near the platform', 30000, 250).catch(() => null);
    if (car) {
      // The cars cycle: one that is pulling away gets no 81 3a. Use the nearest car again (a car at the platform, within
      // the 900 reach, first) until the map opens, as a player would press E again.
      t = performance.now();
      const tries: { view: number; d: number }[] = [];
      for (;;) {
        const near = parity.subwayCars(o.feet() ?? f);
        car = near.find((c) => c.d <= 900) ?? near[0] ?? car!;
        tries.push({ view: car.view, d: Math.round(car.d) });
        parity.useSubwayCar(car.view, car.spawn);
        if (await until(() => m.isOpen, 'the map from the car (81 3a)', 2500).then(() => true, () => false)) break;
        if (performance.now() - t > 30000) throw new Error(`no 81 3a after ${tries.length} uses of a car: ${JSON.stringify(tries)}`);
        await sleep(500);
      }
      r.car = { view: car.view, d: Math.round(car.d), ms: Math.round(performance.now() - t), tries, here: m.here };
      clickWidget(widget('Cancel'), 'Cancel');
      await until(() => !m.isOpen, 'the map to close', 3000);
    } else r.car = 'no subway car view within reach';
    return { pass: !!car, ...r };
  });

  // ---------------------------------------------------------------- collectors
  // ---------------------------------------------------------------- the stock hardline windows (./hardline-e2e.ts)
  await step('hardline', async () => {
    if (!o.hardline) throw new Error('no hardline hooks');
    return hardlineE2e(o.hardline, hud, client, log);
  });

  // ---------------------------------------------------------------- the booth's Upload Status box (#23, ./upload-e2e.ts)
  await step('upload', async () => {
    if (!o.hardline) throw new Error('no hardline hooks');
    return uploadE2e(o.hardline, () => (o.parity() as { upload?: UploadStatusBox } | undefined)?.upload, hud, client, chat);
  });

  // ---------------------------------------------------------------- the team window's Seek and Find (./team-find-e2e.ts)
  await step('teamfind', async () => {
    const h = o.teamFind?.();
    if (!h) throw new Error('no team window hooks');
    return teamFindE2e(h, hud, chat, log);
  });

  await step('collector', async () => {
    const AZUNA = 0x2890033d, FUNCTION_DATA = 48150, SURVEILLANCE = 48149, SPOT: V3 = [-146195, -54, 50682];
    const r: Record<string, unknown> = {};
    if (o.district?.() !== 2) {
      if (!o.travel) throw new Error('not in Downtown and no hardline trip');
      const before = o.parity();
      await o.travel(2, 7); // Downtown, South Vauxton
      await until(() => { const p = o.parity(); return p && p !== before; }, 'the Downtown world to finish loading', 60000);
      r.travelled = true;
    }
    const P = () => o.parity()!;
    const st = hud.state;
    const count = (goid: number) => [...st.inventory.values()].filter((i) => i.goid === goid && i.slot >= 1 && i.slot <= 96).reduce((n, i) => n + i.count, 0);
    const fd0 = count(FUNCTION_DATA);
    for (let i = fd0; i < 10; i++) {
      chat(`?additem ${FUNCTION_DATA}`);
      await until(() => count(FUNCTION_DATA) > i, `Function Data ${i + 1} (?additem)`, 8000);
    }
    r.functionData = count(FUNCTION_DATA);
    const surveillance0 = count(SURVEILLANCE);
    const goTo = async (p: V3) => {
      chat(`?gotopos ${p.map((v) => Math.round(v / 100)).join(' ')}`); // whole metres
      await until(() => { const f = o.feet(); return f && Math.hypot(f[0] - p[0], f[2] - p[2]) < 200; }, `the teleport to ${p.join(', ')}`, 15000);
      await sleep(500);
    };
    await goTo(SPOT);
    const azuna = await until(() => P().collectors().find((c) => c.mxoId === AZUNA), "Azuna's static (a Collector_ GO)", 15000);
    r.azuna = { goid: azuna.goid, at: azuna.pos.map(Math.round), fromSpot: Math.round(Math.hypot(azuna.pos[0] - SPOT[0], azuna.pos[2] - SPOT[2])) };
    const pressE = async (what: string) => {
      const u = nearestUsable(o.feet()!);
      if (u?.kind !== 'collector') throw new Error(`E would use ${u?.kind ?? 'nothing'} (${u?.label ?? ''}), not the collector`);
      u.use();
      const m = P().collector;
      await until(() => m.isOpen && P().collectorWin.win?.isOpen, `the collector dialog (${what})`, 10000);
    };
    const widget = (name: string, closing = false) => (closing ? P().collectorWin.closingWin : P().collectorWin.win)?.view.node(name)?.el;
    const disabled = (name: string) => !!widget(name)?.classList.contains('off');

    // 1. E: the dialog, then Close.
    await pressE('first');
    const m = P().collector;
    // The prize's name comes from the GOB (loaded on first use): the window shows it once it arrives.
    await until(() => { const t = widget('Col_Tree_Get_Items')?.textContent?.trim() ?? ''; return t && !/^item \d+$/.test(t); }, "the prize's name in Get", 5000);
    r.open = { text: widget('Col_Label_Text')?.textContent?.slice(0, 80), give: widget('Col_Tree_Give_Items')?.textContent?.trim().slice(0, 60), get: widget('Col_Tree_Get_Items')?.textContent?.trim().slice(0, 60), acceptEnabled: !disabled('Col_Button_Accept') };
    clickWidget(widget('Col_Button_Close'), 'Close');
    await until(() => !m.isOpen && !P().collectorWin.win?.isOpen, 'the dialog to close', 3000);
    r.closed = m.log.some((l) => l.what === 'closed (close)');
    await sleep(500);

    // 2. E again, Accept: the exchange.
    await pressE('to exchange');
    clickWidget(widget('Col_Button_Accept'), 'Accept');
    await until(() => !m.isOpen && m.closing !== null, 'the exchange (81 17 … 01)', 10000);
    await until(() => count(FUNCTION_DATA) === Math.max(fd0, 10) - 10 && count(SURVEILLANCE) > surveillance0, 'the bag change (5f, 5e)', 8000);
    await until(() => P().collectorWin.closingWin?.isOpen, 'the closing text window', 3000);
    r.exchange = { functionData: count(FUNCTION_DATA), surveillance: count(SURVEILLANCE), closing: widget('Col_Label_Text_2', true)?.textContent?.slice(0, 80) };
    clickWidget(widget('Col_Button_Accept_2', true), 'the closing text button');
    await until(() => m.closing === null && !P().collectorWin.closingWin?.isOpen, 'the closing text to go', 3000);
    await sleep(500);

    // 3. E once more: nothing to give, Accept disabled; walk away and the client closes it.
    await pressE('with nothing to give');
    r.emptyAcceptDisabled = disabled('Col_Button_Accept');
    await goTo([SPOT[0] + 1000, SPOT[1], SPOT[2]]);
    await until(() => !m.isOpen && !P().collectorWin.win?.isOpen, 'the dialog to close out of range', 3000);
    r.outOfRange = m.log.some((l) => l.what === 'closed (out of range)');
    const ex = r.exchange as { functionData: number; surveillance: number; closing?: string };
    return {
      pass: !!r.closed && ex.functionData === Math.max(fd0, 10) - 10 && ex.surveillance === surveillance0 + 1 && !!ex.closing && r.emptyAcceptDisabled === true && r.outOfRange === true && (r.open as any).acceptEnabled === true,
      ...r,
    };
  });

  // ---------------------------------------------------------------- email
  // Rerunnable on one database: both steps count items before and after instead of assuming an empty bag, delete the
  // mail they made, and give back the item stacks they added (recycled, 5d) when those stand alone in the bag.
  const CODE_BIT = 7332;
  const st = hud.state;
  const stacksOf = (goid: number) => [...st.inventory.values()].filter((i) => i.goid === goid && i.slot >= 1 && i.slot <= 96);
  const countOf = (goid: number) => stacksOf(goid).reduce((n, i) => n + i.count, 0);
  /** Recycles whole stacks of `goid` (the smallest first) while the bag holds more than `target`; returns what is left over. */
  const trimTo = async (goid: number, target: number) => {
    for (;;) {
      const surplus = countOf(goid) - target;
      const s = stacksOf(goid).filter((i) => i.count <= surplus).sort((a, b) => a.count - b.count)[0];
      if (surplus <= 0 || !s) return Math.max(0, surplus);
      const before = countOf(goid);
      client.rpc(recycleRecord(s.slot));
      await until(() => countOf(goid) < before, `recycling the stack in slot ${s.slot} (5d → 5f)`, 8000);
    }
  };

  await step('mail', async () => {
    const SUBJECT = `Web mail ${Math.floor(Date.now() / 1000) % 100000}`;
    const P = () => o.parity()!, m = P().mail, W = () => P().mailWin;
    const r: Record<string, unknown> = {};
    const bits0 = countOf(CODE_BIT);
    const lineAfter = (t: number, re: RegExp, what: string, ms = 10000) => until(() => st.chat.find((c) => c.at >= t && re.test(c.line.text))?.line.text, what, ms);
    const inboxNode = (n: string) => W().inbox?.node(n)?.el, composeNode = (n: string) => W().compose?.node(n);
    const row = (subject: string) => [...(inboxNode('MAIL_yourmail_list')?.querySelectorAll<HTMLElement>('.mxo-mail-row') ?? [])].find((e) => e.children[2]?.textContent === subject); // the Subject column
    const openMessage = async (subject: string) => {
      const el = await until(() => row(subject), `the inbox row "${subject}"`);
      el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      return until(() => (m.message?.subject === subject ? m.message : null), `the message "${subject}" (81 f3)`);
    };
    const deleteMessage = async (subject: string) => {
      await openMessage(subject);
      clickWidget(inboxNode('MAIL_Button-delete_yourmail'), 'Delete');
      await until(() => /Deleted/.test(row(subject)?.textContent ?? '') && /Undelete/.test(inboxNode('MAIL_Button-delete_yourmail')?.textContent ?? ''), `"${subject}" deleted (81 f4 4)`);
    };

    // 1. A mail arrives.
    let t = performance.now();
    chat(`?mailbot ${SUBJECT}`);
    r.notice = await lineAfter(t, /^You have new mail from MailBot\.$/, 'the new-mail line (81 ed, Notification)');
    // 2. /mail: the inbox.
    chat('/mail');
    await until(() => W().isOpen && W().mode === 'inbox' && row(SUBJECT), 'the inbox with the new mail (81 ea → 81 ed)');
    r.usage = inboxNode('MAIL_Label-Usage')?.textContent;
    // 3. Read it and take the Code Bit.
    const first = await openMessage(SUBJECT);
    // An item's name comes from the GOB on first use (HudCore.named: "item <goid>" until it arrives, then a redraw):
    // the row is read when the message arrives and again once the name is in.
    const attachmentText = () => inboxNode('MAIL_attachments_list')?.textContent?.trim() ?? '';
    const atArrival = attachmentText(), t0 = performance.now();
    const named = await until(() => { const x = attachmentText(); return x && !/item \d+/.test(x) ? x : null; }, "the attachment's name", 5000);
    r.read = { body: inboxNode('MAIL_message_text')?.textContent?.slice(0, 60), attachments: named, atArrival, nameMs: Math.round(performance.now() - t0), items: first.items.length };
    t = performance.now();
    clickWidget(inboxNode('MAIL_Button-takeall_yourmail'), 'Take All');
    r.taken = await lineAfter(t, /^Attachments retrieved successfully\.$/, 'the claim (81 fd)');
    await until(() => countOf(CODE_BIT) === bits0 + 1 && m.message?.items.length === 0, 'one more Code Bit in the bag and the attachments gone (5e, 81 f3)');
    // 4. Reply, long, with a Code Bit stack attached.
    clickWidget(inboxNode('MAIL_Button-reply_yourmail'), 'Reply');
    await until(() => W().mode === 'compose' && W().compose && !W().compose!.el.classList.contains('uia-hidden'), 'the compose window');
    const to = (composeNode('MAIL_new_msg_to_input')?.input as HTMLInputElement).value, subject = (composeNode('MAIL_new_msg_subject_input')?.input as HTMLInputElement).value;
    const body = composeNode('MAIL_message_input')!.el.querySelector('textarea')!;
    const LONG = 'LONG MAIL START ' + 'The web client writes back. '.repeat(16) + 'LONG MAIL END';
    body.value = LONG + body.value;
    // Mail carries items only near a hardline: the base e2e walks the character on, and a database used before keeps
    // where it stopped, so go back to the nearest booth when needed (?gotopos, whole metres).
    if (o.nearHardline && !o.nearHardline()) {
      // The hardline's arrival spot (a position on the nav, as hardlineTrip stands there), not the booth's own origin.
      const b = await o.nearestHardlineSpot?.();
      if (!b) throw new Error('no hardline near enough to send mail with items');
      chat(`?gotopos ${b.map((v) => Math.round(v / 100)).join(' ')}`);
      await until(() => o.nearHardline!(), 'the walk back to the hardline booth', 15000);
      r.movedToHardline = b.map(Math.round);
    }
    const stack = stacksOf(CODE_BIT)[0];
    const codeRow = await until(() => composeNode('MAIL_attachments_list')?.el.querySelector<HTMLElement>(`.s8-row[data-slot="${stack.slot}"]`), 'the Code Bit stack in the attachment picker');
    codeRow.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await until(() => W().attached.length === 1, 'the Code Bit attached');
    const beforeSend = countOf(CODE_BIT);
    t = performance.now();
    clickWidget(composeNode('MAIL_Button-send_newmsg')?.el, 'Send');
    if (W().refused) throw new Error(`the compose window refused the send: ${W().refused}`);
    r.sent = await until(() => st.chat.find((c) => c.at >= t && /^(Mail sent successfully\.|Failed to send mail\.)/.test(c.line.text))?.line.text, 'the send result (81 e6)');
    if (r.sent !== 'Mail sent successfully.') throw new Error(`the server refused the send: ${r.sent}`);
    await until(() => countOf(CODE_BIT) === beforeSend - stack.count && W().mode === 'inbox', `the ${stack.count} Code Bit(s) gone from the bag (5f) and the inbox back`);
    r.reply = { to, subject, attached: stack.count, bodyBytes: new TextEncoder().encode(LONG).length };
    // 5. MailBot answers with both.
    const answer = `RE: ${subject}`;
    await lineAfter(t, /^You have new mail from MailBot\.$/, "MailBot's answer");
    const back = await openMessage(answer);
    r.answer = { hasLong: back.body.includes('LONG MAIL START') && back.body.includes('LONG MAIL END'), items: back.items.map((i) => i.classData) };
    t = performance.now();
    clickWidget(inboxNode('MAIL_Button-takeall_yourmail'), 'Take All');
    await lineAfter(t, /^Attachments retrieved successfully\.$/, 'the second claim');
    await until(() => countOf(CODE_BIT) === beforeSend, 'the Code Bit stack back in the bag');
    // 6. Delete both, close (81 f6 4 5), open again: they are gone.
    await deleteMessage(SUBJECT);
    await deleteMessage(answer);
    clickWidget(inboxNode('MAIL_Button-close_yourmail'), 'Close');
    await until(() => !W().isOpen, 'the inbox closed (81 f6)');
    await sleep(500);
    chat('/mail');
    await until(() => W().isOpen && !m.listing, 'the inbox again');
    await sleep(800);
    r.deletedGone = !row(SUBJECT) && !row(answer);
    clickWidget(inboxNode('MAIL_Button-close_yourmail'), 'Close');
    // 7. The bag as it was: the Code Bit MailBot gave goes back (recycled) when it has a slot of its own.
    r.leftover = await trimTo(CODE_BIT, bits0);
    r.codeBits = { before: bits0, after: countOf(CODE_BIT) };
    const a = r.answer as { hasLong: boolean; items: number[] };
    return { pass: to === 'MailBot' && subject === `RE: ${SUBJECT}` && a.hasLong && a.items.includes(CODE_BIT) && r.deletedGone === true && (r.read as any).items === 1, ...r };
  });

  // ---------------------------------------------------------------- the marketplace
  await step('market', async () => {
    const PRICE = 1000, FEE = 30;
    const P = () => o.parity()!, m = P().market, W = () => P().marketWin;
    const r: Record<string, unknown> = {};
    const bits = () => stacksOf(CODE_BIT), count = () => countOf(CODE_BIT);
    const before = count();
    chat(`?additem ${CODE_BIT}`); // may stack onto a Code Bit already in the bag
    await until(() => count() > before, '?additem Code Bit 1');
    const owned = count(), slot = bits()[0].slot;
    const info0 = st.info;
    P().openMarket();
    await until(() => W().isOpen && W().buy && !W().buy!.el.classList.contains('uia-hidden'), 'the Marketplace (Buying)');
    const frame = () => W().win!.view, buyView = () => W().buy!, sellView = () => W().sell;
    const click = (el: Element | null | undefined, what: string) => { if (!el) throw new Error('no ' + what); el.dispatchEvent(new MouseEvent('click', { bubbles: true })); };
    // 1. List it.
    const poss = await until(() => frame().node('CS_List_Items_Code')?.el.querySelector<HTMLElement>(`[data-slot="${slot}"]`), 'the Code Bit in Possessions');
    click(poss, 'the Possessions row');
    const dlg = await until(() => (W().dialog?.isOpen ? W().dialog : null), 'the Sell dialog');
    const input = dlg.view.node('EditText_SellingPrice')!.input as HTMLInputElement;
    input.value = String(PRICE); input.dispatchEvent(new Event('input'));
    await until(() => dlg.view.node('Text_ListingFee')?.el.textContent === String(FEE), 'the listing fee shown');
    r.fee = dlg.view.node('Text_ListingFee')?.el.textContent;
    const tl = performance.now(), logged = m.log.length;
    click(dlg.view.node('Button_Accept')?.el, 'Accept');
    // The listing, or at once the server's refusal (81 2c with a status, and its chat line).
    const listed = await until(() => {
      const l = m.mine.find((x) => x.price === PRICE && x.goid === CODE_BIT);
      if (l) return l;
      if (m.log.slice(logged).some((x) => x.what.startsWith('<- 81 2c refused'))) {
        const why = [...st.chat].reverse().find((c) => c.at >= tl && c.line.kind === 'system')?.line.text;
        throw new Error(`the listing was refused: ${why ?? 'no reason given'}`);
      }
      return null;
    }, 'the listing (81 2c)');
    await until(() => !bits().some((i) => i.slot === slot) && st.info === info0 - FEE, 'the stack gone (5f) and the fee paid');
    r.listed = { id: listed.id, fee: listed.fee, info: st.info - info0, count: owned };
    // 2. Find it under Code Fragments > Code Bit.
    const catRow = (name: string) => buyView().node('MP_List_Buying')?.el.querySelector<HTMLElement>(`[data-category="${name}"]`);
    click(await until(() => catRow('Code Fragments'), 'Code Fragments'), 'Code Fragments');
    click(await until(() => catRow('Code Bit'), 'Code Bit'), 'Code Bit');
    const found = await until(() => buyView().node('MP_List_Buying')?.el.querySelector<HTMLElement>(`[data-listing-id="${listed.id}"]`), 'our listing under Code Bit (81 24 → 81 25)');
    r.browse = { rows: m.listings.length, text: found.textContent?.trim().slice(0, 60) };
    // 3. Selling.
    click(buyView().node('MP_Option_Sell')?.el, 'Selling');
    const mineRow = await until(() => sellView()?.node('MP_List_Selling')?.el.querySelector<HTMLElement>(`[data-listing-id="${listed.id}"]`), 'our listing in Selling (81 29 → 81 2a)');
    r.selling = mineRow.textContent?.trim().slice(0, 60);
    // 4. De-list.
    const info1 = st.info;
    click(mineRow.querySelector('.mxo-market-act'), 'De-list');
    await until(() => count() === owned && !m.mine.some((l) => l.id === listed.id), 'the stack back (81 27, 5e)');
    await until(() => st.info === info1 - FEE, 'the de-list fee');
    r.delisted = { info: st.info - info1, count: count() };
    W().close();
    // 5. The bag as it was: the Code Bit ?additem gave goes back (recycled) when it has a slot of its own.
    r.leftover = await trimTo(CODE_BIT, before);
    r.codeBits = { before, after: count() };
    return { pass: r.fee === String(FEE) && (r.listed as any).info === -FEE && (r.delisted as any).info === -FEE, ...r };
  });

  // ---------------------------------------------------------------- death and reconstruct
  await step('release', async () => {
    if (!o.phase || !o.leaveLoadingArea) throw new Error('no session hooks for the Loading Area');
    const P = () => o.parity()!, r: Record<string, unknown> = {};
    const respawnBtn = () => document.querySelector<HTMLElement>('.uia-respawn');
    const backToMara = async (what: string) => {
      await until(() => o.phase!() === 'loadingArea', `the Loading Area after ${what} (81 4c → 80 fd)`, 30000);
      const before = o.parity();
      await sleep(1500);
      if (!o.leaveLoadingArea!({ logical: 1, hardline: 152 })) throw new Error('leaving the Loading Area was refused');
      await until(() => o.phase!() === 'world' && o.parity() && o.parity() !== before, 'Richland again', 60000);
      await sleep(1000);
    };
    // 1. ?die: the stock window, the old Respawn button hidden; Reconstruct.
    chat('?die');
    await until(() => P().releaseWin.win?.isOpen, 'ReleaseTimer.uia on death', 10000);
    await sleep(600);
    const w = P().releaseWin.win!, t = P().release;
    r.window = { title: w.view.node('Release_Timer')?.el.textContent, fraction: +t.fraction().toFixed(3), max: t.maxSeconds, oldRespawnHidden: !respawnBtn() || respawnBtn()!.classList.contains('uia-hidden') };
    clickWidget(w.view.node('Release_Button')?.el, 'Reconstruct');
    r.button = t.last?.why;
    await backToMara('Reconstruct');
    // 2. The timer running out reconstructs by itself (ui_ReleaseTimeMax cut to 3 s for the test).
    chat('?die');
    await until(() => P().releaseWin.win?.isOpen, 'ReleaseTimer.uia on the second death', 10000);
    // Cut on the mount that shows the window (a world load remounts it): the countdown runs from the death.
    const t2 = P().release;
    t2.maxSeconds = 3;
    await until(() => t2.last, 'the automatic reconstruct', 10000); // the respawn heal clears `sent` quickly
    r.auto = t2.last?.why;
    await backToMara('the timer');
    return { pass: (r.window as any).oldRespawnHidden && (r.window as any).max === 590 && (r.window as any).fraction > 0.95 && r.button === 'button' && r.auto === 'auto', ...r };
  });

  // ---------------------------------------------------------------- the bag's split (PARITY-GAPS #12)
  await step('split', () => splitE2e(hud, chat));
  // ---------------------------------------------------------------- Chat Options (PARITY-GAPS #14)
  await step('chatoptions', () => chatOptionsE2e(hud));
  // ---------------------------------------------------------------- the Simulacra window (PARITY-GAPS #16)
  await step('simulacra', () => simulacraE2e(() => o.parity()!, hud, client, chat));
  await step('support', () => supportE2e(() => o.parity()!, hud, client, chat));
  // ---------------------------------------------------------------- the stock command texts (PARITY-GAPS text items)
  await step('texts', async () => {
    const st = hud.state, lines = (from: number) => st.chat.slice(from).map((c) => c.line.text);
    let from = st.chat.length;
    chat('/c hello'); chat('/f');
    const unknown = lines(from);
    from = st.chat.length;
    chat('/afk');
    await until(() => lines(from).includes('You are now away.'), "the server's AFK notice", 8000);
    chat('/afk');
    await until(() => lines(from).includes('You are no longer away.'), "the server's no-longer-AFK notice", 8000);
    const afk = lines(from);
    return {
      unknown, afk,
      pass: unknown.length === 2 && unknown.every((t) => t === 'Unrecognized command.  Please try again.')
        && afk.includes('You are now marked AFK.') && afk.includes('You are no longer marked AFK.')
        && !afk.some((t) => /away from keyboard|You are back/.test(t)),
    };
  });

  out.pass = Object.values(out.steps).every((s: any) => s.pass);
  return out;
}
