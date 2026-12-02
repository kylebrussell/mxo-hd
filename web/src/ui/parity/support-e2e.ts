/**
 * play.html?e2e=parity&steps=support: CS Assist (docs/PARITY-GAPS.md #17, ./support-model.ts) against mxo-hd's local
 * help desk, through the stock windows' own widgets:
 *   1. /bug: HELP_CS_Common.uia at New Ticket with Bug checked (81 b2, 81 b7 sent); the categories from 81 b8. Submit
 *      on a bug asks "You are about to submit a bug report…": No sends nothing.
 *   2. Instructions: the server's support policy (81 bd → 81 be); Display Help is off.
 *   3. Knowledge Base: Search "stuck" (81 b9 → 81 ba), the article (81 bb → 81 bc); a nonsense search: "No matching
 *      results found.".
 *   4. A ticket: "Click here to enter a bug." → New Ticket with Ticket allowed (the list is empty), the details,
 *      Submit (81 ae → 81 af 0), back at the Knowledge Base.
 *   5. /ccr: the list again (81 b2 → 81 b3): the new ticket, selected (81 b4 → 81 b5) and shown as the client writes it.
 *   6. Add Comment (81 b0 <id> <text> → 81 b1): CS Tickets again with the ticket reselected.
 *   7. Delete (81 b0 <id> Cancel → 81 b1); /ccr: the list no longer has it. Close.
 * Rerunnable on one database: tickets left by an earlier run are deleted first, and the step deletes its own; the bug
 * box is answered No, so no bug report is stored.
 */
import type { Hud } from '../index';
import type { ProxyClient } from '../../net/client';
import type { ParityMount } from './mount';
import { clickWidget } from './e2e';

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
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');

export async function supportE2e(parity: () => ParityMount, hud: Hud, client: ProxyClient, chat: (t: string) => void) {
  const P = parity(), m = P.support, W = P.supportWin;
  const out: string[] = [];
  const rpc0 = client.rpc;
  client.rpc = (b: Uint8Array | string) => { if (typeof b !== 'string' && b[0] === 0x81 && ((b[1] >= 0xab && b[1] <= 0xbd))) out.push(hex(b)); return rpc0.call(client, b); };
  const sent = (mark: number, op: string) => out.slice(mark).filter((h) => h.startsWith('81 ' + op));
  const frame = (n: string) => W.win?.view.node(n)?.el as HTMLElement | undefined;
  const page = (p: string, n: string) => W.pages.get(p as never)?.node(n)?.el as HTMLElement | undefined;
  const text = (p: string, n: string) => (page(p, n)?.querySelector('.cs-text') as HTMLElement | null)?.textContent ?? '';
  const on = (el: HTMLElement | undefined) => !!el && !el.classList.contains('off') && !el.classList.contains('uia-hidden');
  const shown = (p: string) => { const v = W.pages.get(p as never); return !!v && !v.el.classList.contains('uia-hidden'); };
  // The window redraws a frame later (its views are built asynchronously): give it that before clicking.
  const typeIn = async (el: HTMLInputElement | HTMLTextAreaElement | null | undefined, v: string, what: string) => { if (!el) throw new Error('no ' + what); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); await sleep(150); };
  const area = (p: string, n: string) => page(p, n)?.querySelector('textarea') as HTMLTextAreaElement | null;
  const r: Record<string, any> = {};
  const loaded = () => until(() => m.ticketsLoaded && m.categories.length > 0, 'the ticket list (81 b3) and the categories (81 b8)', 10000);
  const openTickets = async () => {
    clickWidget(frame('Help_Option-CS_Tickets'), 'CS Tickets');
    await until(() => shown('tickets') && !m.waiting, 'CS Tickets', 10000);
  };
  try {
    // 1. /bug
    let mark = out.length;
    chat('/bug');
    await until(() => W.isOpen && shown('newTicket'), 'CS Assist at New Ticket (/bug)', 10000);
    await loaded();
    await sleep(200);
    r.bug = {
      sent: [...sent(mark, 'b2'), ...sent(mark, 'b7')], bugChecked: !!page('newTicket', 'HELP_CS_option_bug')?.classList.contains('on'),
      categories: [...(page('newTicket', 'HELP_CS_dropdown_category')?.querySelectorAll('option') ?? [])].map((o) => o.textContent),
      subcategories: [...(page('newTicket', 'HELP_CS_dropdown_subcategory')?.querySelectorAll('option') ?? [])].map((o) => o.textContent),
      leftovers: m.tickets.map((t) => t.id),
    };
    m.setBug(true);
    await typeIn(area('newTicket', 'HELP_CS_details'), 'A bug the e2e does not send', 'details');
    mark = out.length;
    clickWidget(page('newTicket', 'HELP_Button-submit'), 'Submit');
    const box = await until(() => W.confirm, 'the bug box', 5000);
    r.bug.box = box.view.node('MB_Text')?.el.textContent?.trim().slice(0, 40);
    clickWidget(box.view.node('MB_Button_No')?.el, 'No');
    await sleep(500);
    r.bug.sentOnNo = sent(mark, 'ae').length;

    // 2. Instructions
    clickWidget(frame('Help_Option-Topics'), 'Instructions');
    await until(() => shown('topics') && /SOE/.test(text('topics', 'CS_Topics_Text')), 'the server policy (81 be)', 8000);
    r.topics = { text: text('topics', 'CS_Topics_Text').slice(0, 60), manualOff: page('topics', 'CS_Topics_Manual')?.classList.contains('off') };

    // 3. Knowledge Base
    clickWidget(frame('Help_Option-KB'), 'Knowledge Base');
    await until(() => shown('kb'), 'the Knowledge Base', 5000);
    const input = W.pages.get('kb')!.node('HELP_CS_Search_Input')?.input;
    await typeIn(input, 'stuck', 'search input');
    mark = out.length;
    clickWidget(page('kb', 'HELP_CS_Button-search_article'), 'Search');
    const searchingOff = m.searching; // Search is off until the answer (0x62092a16)
    const row = await until(() => page('kb', 'HELP_CS_search_results')?.querySelector<HTMLElement>('[data-article="local-stuck"]'), 'the search result', 8000);
    clickWidget(row, 'result');
    await until(() => /Reconstruct/.test(text('kb', 'HELP_CS_article_contents')), 'the article (81 bc)', 8000);
    r.kb = { sent: [...sent(mark, 'b9'), ...sent(mark, 'bb')].length, searchingOff, rows: page('kb', 'HELP_CS_search_results')?.querySelectorAll('.cs-row').length, article: text('kb', 'HELP_CS_article_contents').slice(0, 50) };
    await typeIn(input, 'zzqx-nothing', 'search input');
    clickWidget(page('kb', 'HELP_CS_Button-search_article'), 'Search');
    await until(() => text('kb', 'HELP_CS_article_contents') === 'No matching results found.', 'no results', 8000);
    r.kb.none = text('kb', 'HELP_CS_article_contents');

    // leftovers from an earlier run: deleted, then the list again
    if (m.tickets.length) {
      await openTickets();
      for (const id of m.tickets.map((t) => t.id)) {
        clickWidget(page('tickets', 'HELP_CS_tickets')?.querySelector(`[data-ticket="${id}"]`), 'leftover ticket');
        await until(() => m.selected === id && !m.waiting, 'the leftover ticket', 8000);
        clickWidget(page('tickets', 'HELP_Button-delete'), 'Delete');
        await until(() => !m.waiting, 'the leftover deleted (81 b1)', 8000);
      }
      chat('/ccr');
      await loaded();
      clickWidget(frame('Help_Option-KB'), 'Knowledge Base');
      await until(() => shown('kb'), 'the Knowledge Base', 5000);
      r.cleaned = m.tickets.length === 0;
    }

    // 4. a ticket
    await until(() => on(page('kb', 'HELP_CS_Button-create_cs_ticket')), 'Click here to enter a bug.', 5000);
    clickWidget(page('kb', 'HELP_CS_Button-create_cs_ticket'), 'Click here to enter a bug.');
    await until(() => shown('newTicket'), 'New Ticket', 5000);
    const details = `PARITY-GAPS #17 e2e ${new Date().toISOString()}`;
    r.ticket = { ticketShown: on(page('newTicket', 'HELP_CS_option_ticket')), ticketChecked: !!page('newTicket', 'HELP_CS_option_ticket')?.classList.contains('on') };
    await typeIn(area('newTicket', 'HELP_CS_details'), details, 'details');
    mark = out.length;
    const rpcMark = client.rpcs.length;
    clickWidget(page('newTicket', 'HELP_Button-submit'), 'Submit');
    await until(() => client.rpcs.slice(rpcMark).some((x) => x.src === 'self' && x.bytes[0] === 0x81 && x.bytes[1] === 0xaf), '81 af', 8000);
    const af = client.rpcs.slice(rpcMark).find((x) => x.src === 'self' && x.bytes[0] === 0x81 && x.bytes[1] === 0xaf)!.bytes;
    r.ticket = { ...r.ticket, sent: sent(mark, 'ae').map((h) => h.slice(0, 41)), result: af[2] | (af[3] << 8), page: m.page };

    // 5. the list again
    chat('/ccr');
    await loaded();
    await openTickets();
    const mine = await until(() => m.tickets.find((t) => m.detail?.id === t.id && m.ticketText.includes(details)), 'the new ticket listed and shown (81 b3 / 81 b5)', 10000);
    const listRow = page('tickets', 'HELP_CS_tickets')?.querySelector<HTMLElement>(`[data-ticket="${mine.id}"]`);
    r.list = { id: mine.id, row: listRow?.textContent, contents: text('tickets', 'HELP_CS_contents').slice(0, 80) };

    // 6. Add Comment
    clickWidget(page('tickets', 'HELP_Button-add_comment'), 'Add Comment');
    await until(() => shown('comments'), 'Add Ticket Comments', 5000);
    await typeIn(area('comments', 'CS_Comments_Edit'), 'An e2e comment', 'comment');
    mark = out.length;
    clickWidget(page('comments', 'HELP_Button-submit'), 'Submit');
    await until(() => shown('tickets') && m.selected === mine.id && !m.waiting, 'CS Tickets again with the ticket (81 b1 / 81 b5 / 81 b6)', 10000);
    const commentedText = text('tickets', 'HELP_CS_contents');
    r.comment = {
      sent: sent(mark, 'b0').length,
      preservedDetails: commentedText.includes(details),
      hasYourComment: commentedText.includes(':Your comment'),
      contents: commentedText.slice(-60),
    };

    // 7. Delete
    mark = out.length;
    clickWidget(page('tickets', 'HELP_Button-delete'), 'Delete');
    const deleting = m.ticketText;
    await until(() => !m.waiting, 'the deletion (81 b1)', 8000);
    chat('/ccr');
    await loaded();
    r.delete = { sent: sent(mark, 'b0').map((h) => h), deleting, listed: m.tickets.some((t) => t.id === mine.id) };
    clickWidget(frame('HELP_Button-close'), 'Close');
    await until(() => !W.isOpen, 'CS Assist closed', 3000);
  } finally {
    client.rpc = rpc0;
    if (W.isOpen) W.close();
  }
  const pass = r.bug.sent.length === 2 && r.bug.bugChecked && r.bug.categories[0] === 'Local server support' && r.bug.subcategories[0] === 'General assistance'
    && /^You are about to submit a bug report/.test(r.bug.box ?? '') && r.bug.sentOnNo === 0
    && /no SOE/.test(r.topics.text + text('topics', 'CS_Topics_Text')) && r.topics.manualOff
    && r.kb.sent === 2 && r.kb.searchingOff && r.kb.rows >= 1 && /Reconstruct/.test(r.kb.article) && r.kb.none === 'No matching results found.'
    && (r.cleaned ?? true) && r.ticket.ticketShown && r.ticket.ticketChecked && r.ticket.sent.length === 1 && r.ticket.sent[0].startsWith('81 ae 01 00 00 00 02 00 00 00') && r.ticket.result === 0 && r.ticket.page === 'kb'
    && /Local server support/.test(r.list.contents) && /New/.test(r.list.row ?? '')
    && r.comment.sent === 1 && r.comment.preservedDetails && r.comment.hasYourComment && /An e2e comment/.test(r.comment.contents)
    && r.delete.sent.some((h: string) => h.endsWith('00 00 00 00 01')) && r.delete.deleting === 'Deleting ticket...' && !r.delete.listed;
  return { pass, ...r };
}
