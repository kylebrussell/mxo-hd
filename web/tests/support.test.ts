import { describe, expect, it } from 'vitest';
import * as S from '../src/net/support';
import { STR, SupportModel, asctimeText, modifiedText } from '../src/ui/parity/support-model';
import { COMMANDS, wordsOf, type CommandHost } from '../src/ui/s8social/commands';

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');
const enc = new TextEncoder();

// ---- server records as mxo-hd LocalSupport.cs writes them (ClientActionRequests.String: offset from `base`)
function packet(op: number, n: number) { const b = new Uint8Array(n); b[0] = 0x81; b[1] = op; return b; }
function u32(b: Uint8Array, at: number, v: number) { new DataView(b.buffer).setUint32(at, v >>> 0, true); }
function u16(b: Uint8Array, at: number, v: number) { new DataView(b.buffer).setUint16(at, v, true); }
function str(b: Uint8Array, at: number, s: string, base = 0): Uint8Array {
  const t = enc.encode(s), out = new Uint8Array(b.length + t.length + 3);
  out.set(b); u16(out, at, b.length - base); u16(out, b.length, t.length + 1); out.set(t, b.length + 2);
  return out;
}
const header = (t: { id: number; created: number; modified: number; cancelled?: boolean; handle: string } | null, more: boolean) => {
  const b = packet(0xb3, 30); b[29] = more ? 1 : 0;
  if (!t) return b;
  u32(b, 3, t.id); u32(b, 7, t.created); u32(b, 11, t.modified); u32(b, 15, t.cancelled ? 5 : 0); u32(b, 19, 1); u32(b, 23, 2);
  return str(b, 27, t.handle, 2);
};
const detail = (id: number, text: string, result = 0, comments = 0) => { const b = packet(0xb5, 17); u32(b, 2, id); u32(b, 6, result); u32(b, 13, comments); return str(b, 10, text); };
const commentRec = (c: { id: number; ticketId: number; authorType: number; timestamp: number; author: string; body: string }, more: boolean) => {
  let b = packet(0xb6, 25); b[24] = more ? 1 : 0;
  u32(b, 3, c.ticketId); u32(b, 7, c.id); u32(b, 11, c.authorType); u32(b, 15, c.timestamp);
  b = str(b, 19, c.author, 2);
  return str(b, 21, c.body, 0);
};
const categories = () => {
  let b = packet(0xb8, 31); b[2] = 0x81; b[3] = 0xad; u32(b, 6, 1); u16(b, 14, 17); u16(b, 17, 1); b[19] = 0x81; b[20] = 0xad; u32(b, 23, 2);
  b = str(b, 4, 'Local server support', 2);
  return str(b, 21, 'General assistance', 19);
};
const searchResult = (a: { id: string; title: string } | null, more: boolean) => {
  let b = packet(0xba, 13); b[12] = more ? 1 : 0; u16(b, 10, a ? 100 : 0);
  b = str(b, 6, a?.title ?? ''); return str(b, 8, a?.id ?? '');
};
const article = (title: string, text: string) => { let b = packet(0xbc, 11); b = str(b, 6, title); return str(b, 8, text); };
const policy = (text: string) => str(packet(0xbe, 9), 6, text);
const ack = (result: number, id: number, cancel: boolean) => { const b = packet(0xb1, 11); u32(b, 2, result); u32(b, 6, id); b[10] = cancel ? 1 : 0; return b; };
const newTicketResult = (result: number, id: number) => { const b = packet(0xaf, 10); u32(b, 2, result); u32(b, 6, id); return b; };

describe('CS Assist records (client.dll 0x621b27c0 … 0x621ae2d0; mxo-hd LocalSupport.cs)', () => {
  it('writes the requests as the stock senders do', () => {
    expect(hex(S.listRecord())).toBe('81 b2');
    expect(hex(S.categoriesRecord())).toBe('81 b7');
    expect(hex(S.policyRecord())).toBe('81 bd');
    expect(hex(S.ticketRecord(0x01020304))).toBe('81 b4 04 03 02 01');
    expect(hex(S.searchRecord('stuck'))).toBe('81 b9 04 00 06 00 73 74 75 63 6b 00');
    expect(hex(S.articleRecord('local-stuck'))).toBe('81 bb 04 00 0c 00 ' + hex(enc.encode('local-stuck')) + ' 00');
    expect(hex(S.deleteRecord(7))).toBe('81 b0 07 00 00 00 00 00 00 01');
    expect(hex(S.commentRecords(7, 'Hi')[0])).toBe('81 b0 07 00 00 00 0a 00 00 00 03 00 48 69 00');
  });
  it('sends a text of 300 UTF-8 bytes or more as 81 ab / 81 ac first, with offset 0 and IsChunked', () => {
    const long = 'é'.repeat(200); // 400 bytes
    const rs = S.commentRecords(9, long);
    expect(rs).toHaveLength(4);
    expect(hex(rs[0])).toBe('81 ab 90 01 00 00 2c 01 00 00 01 00 00');
    // chunks split on character boundaries: 300 bytes is 150 é, then 100 é
    expect(rs[1].slice(2, 6)).toEqual(new Uint8Array([4, 0, 0x2c, 0x01]));
    expect(rs[2].slice(4, 6)).toEqual(new Uint8Array([0x64, 0]));
    expect(hex(rs[3])).toBe('81 b0 09 00 00 00 00 00 01 00');
    const exactly300 = S.commentRecords(9, 'a'.repeat(300));
    expect(exactly300[exactly300.length - 1][8]).toBe(1);
    expect(S.commentRecords(9, 'a'.repeat(299))).toHaveLength(1);
  });
  it("writes New Ticket's 81 ae with its 0x82-byte fixed part and the details last", () => {
    const [r] = S.newTicketRecords({ category: 1, subcategory: 2, details: 'Stuck', bug: true });
    expect(r.length).toBe(0x82 + 2 + 6);
    expect(hex(r.slice(0, 14))).toBe('81 ae 01 00 00 00 02 00 00 00 82 00 00 01');
    expect(r.slice(14, 0x82).every((x) => x === 0)).toBe(true);
    expect(new TextDecoder().decode(r.slice(0x84, 0x89))).toBe('Stuck');
    const chunked = S.newTicketRecords({ category: 1, subcategory: 2, details: 'x'.repeat(301), bug: false });
    const last = chunked[chunked.length - 1];
    expect(chunked[0][1]).toBe(0xab);
    expect(last.length).toBe(0x82);
    expect([last[0x0a], last[0x0b], last[0x0c], last[0x0d]]).toEqual([0, 0, 1, 0]);
  });
  it('reads the server records', () => {
    expect(S.parseSupport(header(null, true))).toEqual({ kind: 'header', ticket: null, more: true });
    expect(S.parseSupport(header({ id: 42, created: 100, modified: 200, handle: 'Owned' }, false))).toEqual({
      kind: 'header', more: false, ticket: { id: 42, created: 100, modified: 200, status: 0, category: 1, subcategory: 2, character: 'Owned' },
    });
    expect(S.parseSupport(detail(42, 'Details', 0, 2))).toEqual({ kind: 'detail', id: 42, result: 0, body: 'Details', chunked: false, comments: 2 });
    expect(S.parseSupport(commentRec({ id: 9, ticketId: 42, authorType: 2, timestamp: 300, author: 'Owned', body: 'Follow up' }, true))).toEqual({
      kind: 'comment',
      comment: { id: 9, ticketId: 42, authorType: 2, timestamp: 300, author: 'Owned', body: 'Follow up' },
      chunked: false,
      more: true,
    });
    expect(S.parseSupport(categories())).toEqual({ kind: 'category', more: false, category: { id: 1, name: 'Local server support', subcategories: [{ id: 2, name: 'General assistance' }] } });
    expect(S.parseSupport(searchResult({ id: 'local-stuck', title: 'Stuck or defeated' }, true))).toEqual({ kind: 'searchResult', result: 0, title: 'Stuck or defeated', id: 'local-stuck', match: 100, more: true });
    expect(S.parseSupport(article('T', 'Body'))).toEqual({ kind: 'article', result: 0, title: 'T', body: 'Body', chunked: false });
    expect(S.parseSupport(policy('Local'))).toEqual({ kind: 'policy', result: 0, body: 'Local', chunked: false });
    expect(S.parseSupport(ack(0, 5, true))).toEqual({ kind: 'ack', result: 0, id: 5, cancel: true });
    expect(S.parseSupport(newTicketResult(1, 0))).toEqual({ kind: 'newTicket', result: 1, id: 0 });
    expect(S.parseSupport(new Uint8Array([0x81, 0xb3, 0]))).toBeNull();
    expect(S.parseSupport(new Uint8Array([0x81, 0x76]))).toBeNull();
  });
});

function model(strings: Record<number, string> = {}) {
  const sent: string[] = [], lines: string[] = [];
  const m = new SupportModel({ send: (b) => sent.push(hex(b)), str: (id) => strings[id], sys: (t) => lines.push(t), changed: () => {} });
  return { m, sent, lines };
}
const t42 = { id: 42, created: 100, modified: 200, handle: 'WebRunner' };

describe('CS Assist (client.dll viewcscommon.cpp and its pages)', () => {
  it('opens at Instructions with 81 b2, 81 b7 and the policy request, and shows the bug format until the policy comes', () => {
    const { m, sent } = model();
    m.openAssist(false);
    expect(sent).toEqual(['81 b2', '81 b7', '81 bd']);
    expect(m.page).toBe('topics');
    expect(m.topicsText).toContain('Please use the following format when filing bugs');
    m.onRpc(policy('Petitions are saved on this server.'));
    expect(m.topicsText).toBe('Petitions are saved on this server.');
    m.tab('kb'); m.tab('topics');
    expect(sent.filter((s) => s === '81 bd')).toHaveLength(1);
  });
  it('/bug: New Ticket with Bug checked; Ticket only while the list is in and empty', () => {
    const { m, sent } = model();
    m.openAssist(true);
    // The frame first builds the remembered page (Instructions asks for the policy), then /bug moves to New Ticket.
    expect(sent).toEqual(['81 b2', '81 b7', '81 bd']);
    expect(m.page).toBe('newTicket');
    expect(m.bug).toBe(true);
    expect(m.ticketAllowed).toBe(false);
    expect(m.setBug(false)).toBe(false);
    m.onRpc(categories());
    expect(m.categories[0].name).toBe('Local server support');
    expect(m.category).toBe(0);
    expect(m.subcategory).toBe(0);
    m.onRpc(header(null, false));
    expect(m.ticketAllowed).toBe(true);
    expect(m.submitOn).toBe(true); // 0x62093c40 turns Submit on with the allowance
    expect(m.setBug(false)).toBe(true);
    m.onRpc(header(null, true)); m.onRpc(header(t42, false));
    expect(m.ticketAllowed).toBe(false);
    expect(m.bug).toBe(true);
    expect(m.submitOn).toBe(false);
  });
  it('Submit sends 81 ae and goes to the Knowledge Base, which becomes the remembered page', () => {
    const { m, sent, lines } = model();
    m.openAssist(false);
    m.onRpc(categories()); m.onRpc(header(null, false));
    m.createTicket();
    expect(m.page).toBe('newTicket');
    expect(m.bug).toBe(false);
    expect(m.submitOn).toBe(false);
    m.type('My problem');
    expect(m.submitOn).toBe(true);
    expect(m.submitNeedsConfirm).toBe(false);
    sent.length = 0;
    expect(m.submit()).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].startsWith('81 ae 01 00 00 00 02 00 00 00 82 00 00 00')).toBe(true);
    expect(m.page).toBe('kb');
    expect(m.lastTab).toBe('kb');
    m.onRpc(newTicketResult(0, 3));
    expect(lines).toEqual([]);
    m.onRpc(newTicketResult(1, 0));
    expect(lines).toEqual(['1']);
  });
  it('searches the knowledge base and keeps read articles', () => {
    const { m, sent } = model();
    m.openAssist(false); m.tab('kb'); sent.length = 0;
    m.search('stuck');
    expect(m.kbText).toBe('Searching knowledge base...');
    expect(m.searching).toBe(true);
    m.onRpc(searchResult({ id: 'local-stuck', title: 'Stuck or defeated' }, true));
    expect(m.results).toEqual([]);
    m.onRpc(searchResult({ id: 'local-code', title: 'Compiling code' }, false));
    expect(m.results.map((r) => r.id)).toEqual(['local-stuck', 'local-code']);
    expect(m.searching).toBe(false);
    m.readArticle('local-stuck');
    expect(m.kbText).toBe('Retrieving article text...');
    m.onRpc(article('Stuck or defeated', 'Use Reconstruct.'));
    expect(m.kbText).toBe('Use Reconstruct.');
    m.readArticle('local-code'); m.onRpc(article('Compiling code', ''));
    expect(m.kbText).toBe('Article is empty.');
    sent.length = 0;
    m.readArticle('local-stuck');
    expect(sent).toEqual([]);
    expect(m.kbText).toBe('Use Reconstruct.');
    m.search('zzqx'); m.onRpc(searchResult(null, false));
    expect(m.results).toEqual([]);
    expect(m.kbText).toBe('No matching results found.');
  });
  it('CS Tickets: selects and formats a ticket; Delete and Refresh need a selection; 81 b1 reselects', () => {
    const { m, sent } = model();
    m.openAssist(false); m.onRpc(categories());
    m.tab('tickets');
    expect(m.selected).toBeNull();
    expect(m.refresh()).toBe(false);
    m.onRpc(header(null, true)); m.onRpc(header(t42, false));
    expect(m.selected).toBe(42);
    expect(sent[sent.length - 1]).toBe('81 b4 2a 00 00 00');
    expect(m.ticketText).toBe('Retrieving ticket...');
    expect(m.addComment()).toBe(false); // waiting
    m.onRpc(detail(42, 'Details'));
    expect(m.ticketText).toBe(`Category: Local server support\r\nSubcategory: General assistance\r\n\r\n[${asctimeText(100)}:Your request]\r\nDetails`);
    expect(m.addComment()).toBe(true);
    expect(m.page).toBe('comments');
    m.typeComment('More');
    expect(m.submitComment('More')).toBe(true);
    expect(sent[sent.length - 1]).toBe('81 b0 2a 00 00 00 0a 00 00 00 05 00 4d 6f 72 65 00');
    expect(m.commentSubmitOn).toBe(false);
    m.onRpc(ack(0, 42, false));
    expect(m.page).toBe('tickets');
    expect(sent[sent.length - 1]).toBe('81 b4 2a 00 00 00');
    // Server returns original ticket body in 81 b5 with commentCount=2, followed by 81 b6 records (0x621b2f43 / 0x621b2fa0)
    m.onRpc(detail(42, 'Details', 0, 2));
    expect(m.waiting).toBe(true); // waits until final 81 b6 (more: false)
    m.onRpc(commentRec({ id: 1, ticketId: 42, authorType: 2, timestamp: 250, author: 'WebRunner', body: 'More' }, true));
    expect(m.waiting).toBe(true);
    m.onRpc(commentRec({ id: 2, ticketId: 42, authorType: 1, timestamp: 260, author: 'CSR', body: 'Investigating' }, false));
    expect(m.waiting).toBe(false);
    expect(m.ticketText).toBe(
      `Category: Local server support\r\nSubcategory: General assistance\r\n\r\n[${asctimeText(100)}:Your request]\r\nDetails` +
      `\r\n[${asctimeText(250)}:Your comment]\r\nMore\n` +
      `\r\n[${asctimeText(260)}:CSR Comment]\r\nInvestigating\n`,
    );
    expect(m.deleteTicket()).toBe(true);
    expect(sent[sent.length - 1]).toBe('81 b0 2a 00 00 00 00 00 00 01');
    expect(m.ticketText).toBe('Deleting ticket...');
    m.onRpc(ack(0, 42, true));
    m.onRpc(detail(42, 'Details'));
    expect(m.refresh()).toBe(true);
    expect(sent[sent.length - 1]).toBe('81 b2');
    expect(m.tickets).toEqual([]);
    m.onRpc(header(null, false));
    expect(m.selected).toBeNull();
  });
  it('prints a failed answer as its string, or its number', () => {
    const { m, lines } = model({ 0x0e000052: 'Not found.' });
    m.openAssist(false);
    m.onRpc(detail(7, '', 0x0e000052));
    m.onRpc(ack(2, 0, false));
    expect(lines).toEqual(['Not found.', '2']);
  });
  it('formats dates as the client does', () => {
    const t = new Date(2026, 11, 1, 9, 5, 7).getTime() / 1000;
    expect(modifiedText(t)).toBe('9:05 12/1/2026');
    expect(asctimeText(t)).toBe('Tue Dec 01 09:05:07 2026');
    expect(STR.status).toHaveLength(6);
  });
});

describe('the CS Assist commands (client.dll 0x62256838 / 0x62257870)', () => {
  const host = (calls: unknown[]): CommandHost => ({ str: () => undefined, support: (bug: boolean) => calls.push(['support', bug]), chat: (t: string, c: number) => calls.push(['chat', t, c]), sys: (t: string) => calls.push(['sys', t]) } as unknown as CommandHost);
  const find = (w: string) => COMMANDS.find((c) => wordsOf(c, { str: () => undefined }).includes(w))!;
  it('/bug opens New Ticket, /ccr and /report CS Assist; /ccr is not crew chat', () => {
    const calls: unknown[] = [];
    find('bug').run('', host(calls), 'bug');
    find('ccr').run('', host(calls), 'ccr');
    find('report').run('', host(calls), 'report');
    expect(calls).toEqual([['support', true], ['support', false], ['support', false]]);
    expect(wordsOf(find('cc'), { str: () => undefined })).not.toContain('ccr');
  });
});
