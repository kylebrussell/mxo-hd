import { afterEach, describe, expect, it, vi } from 'vitest';
import * as M from '../src/net/mail';
import { MailModel, quote } from '../src/ui/parity/mail-model';

// Synthetic records only: a port of hds MailRecord (Mail.cs) writes the server's, and a port of MailRequests.TryParseSend
// reads ours back.
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');
const enc = new TextEncoder();
class Rec {
  b: number[];
  constructor(op: number) { this.b = [0x81, op]; }
  offset() { const at = this.b.length; this.b.push(0, 0); return at; }
  u8(n: number) { this.b.push(n & 0xff); return this; }
  u32(n: number) { this.b.push(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff); return this; }
  patch(at: number, v: number) { this.b[at] = v & 0xff; this.b[at + 1] = v >>> 8; }
  sized(s: string) { const t = enc.encode(s); this.b.push((t.length + 1) & 0xff, (t.length + 1) >>> 8, ...t, 0); }
  str(f: number, s: string) { this.patch(f, this.b.length); this.sized(s); return this; }
  bytes(f: number, v: number[]) { this.patch(f, this.b.length); this.b.push(v.length & 0xff, v.length >>> 8, ...v); return this; }
  strs(f: number, list: (string | null)[]) {
    this.patch(f, this.b.length); this.b.push(list.length, 0);
    const first = this.b.length; for (const _ of list) this.b.push(0, 0, 0);
    list.forEach((s, i) => { if (s === null) return; const e = first + i * 3; this.patch(e + 1, this.b.length - e); this.sized(s); });
    return this;
  }
  done() { return new Uint8Array(this.b); }
}
const SENDER = 'SOE+MXO+Recursion+MailBot';
function header(id: number, subject: string, o: { status?: number; time?: number; more?: boolean; notification?: boolean } = {}) {
  const r = new Rec(0xed); const s = r.offset(), f = r.offset(), c = r.offset();
  r.u32(id).u32(o.time ?? 1000 + id).u32(o.status ?? 1).u8(o.more ? 1 : 0).u8(o.notification ? 1 : 0);
  const sub = r.offset(); r.u8(0);
  return r.str(s, SENDER).str(f, '').str(c, 'PLAYER').str(sub, subject).done();
}
const oob = (items: [number, number][]) => `<?xml version="1.0" encoding="utf-8" ?>\n<MXO_Mail_OOB>\n\t<ItemList>\n${items.map(([c, i]) => `\t\t<Item ClassData="${c}" InstanceData="${i}"/>\n`).join('')}\t</ItemList>\n</MXO_Mail_OOB>\n`;
function message(id: number, subject: string, body: string | null, items: [number, number][] = [], status = 3) {
  const r = new Rec(0xf3); const s = r.offset(), f = r.offset(), c = r.offset();
  r.u32(id).u32(1000 + id).u32(status).u8(0);
  const chunks = r.offset(), chunked = r.offset();
  r.str(s, SENDER).str(f, '').str(c, 'PLAYER');
  r.bytes(chunked, [0, body === null ? 1 : 0, 0]);
  return r.strs(chunks, [subject, body, oob(items)]).done();
}
const status = (op: number, s: number) => new Rec(op).u32(s).done();

/** hds MailRequests.TryParseSend over the record after its opcode. */
function parseSend(rec: Uint8Array) {
  const d = rec.subarray(2), off = (o: number) => d[o - 2] | (d[o - 1] << 8);
  const sized = (at: number) => { const n = d[at] | (d[at + 1] << 8); return new TextDecoder().decode(d.subarray(at + 2, at + 2 + n - 1)); };
  const chunks = off(0x0b) - 2, flags = off(0x0d) - 2, count = d[chunks] | (d[chunks + 1] << 8);
  const out: (string | null)[] = [];
  for (let i = 0; i < count; i++) { const e = chunks + 2 + i * 3, rel = d[e + 1] | (d[e + 2] << 8); out.push(rel ? sized(e + rel) : null); }
  const nf = d[flags] | (d[flags + 1] << 8);
  return { fields: out, chunked: Array.from(d.subarray(flags + 2, flags + 2 + nf), (x) => x !== 0), senderOff: off(2), categoryOff: off(4) };
}

describe('mail records', () => {
  it('parses headers, messages, results and long bodies', () => {
    expect(M.parseMail(header(7, 'Hello', { notification: true }))).toMatchObject({ kind: 'header', header: { id: 7, sender: SENDER, category: 'PLAYER', subject: 'Hello', status: 1, notification: true, more: false } });
    const m = M.parseMail(message(7, 'Hello', 'Body text', [[43, 0x10001]]));
    expect(m).toMatchObject({ kind: 'message', bodyChunked: false, message: { id: 7, subject: 'Hello', body: 'Body text', items: [{ classData: 43, instanceData: 0x10001 }] } });
    expect(M.parseMail(message(8, 'Long', null))).toMatchObject({ kind: 'message', bodyChunked: true, message: { body: '' } });
    expect(M.parseMail(new Rec(0xe6).u32(9).u32(M.RESULT.success).done())).toEqual({ kind: 'sent', id: 9, status: M.RESULT.success });
    expect(M.parseMail(status(0xfd, M.RESULT.inventoryFull))).toEqual({ kind: 'status', op: 'fd', status: M.RESULT.inventoryFull });
    const end = new Rec(0xef); const n = end.offset(); end.u32(3).u32(M.RESULT.success); end.str(n, 'SOE+MXO+Recursion+WebRunner');
    expect(M.parseMail(end.done())).toEqual({ kind: 'listEnd', player: 'SOE+MXO+Recursion+WebRunner', count: 3, status: M.RESULT.success });
    expect(M.resultName(M.RESULT.recipientUnknown)).toBe('DESTAVATARDOESNTEXIST');
    expect(M.parseReceivedItems(oob([[-5, -1]]))).toEqual([{ classData: 0xfffffffb, instanceData: 0xffffffff }]);
  });

  it('builds the client records as the server parses them', () => {
    expect(hex(M.headersRecord())).toBe('81 ea 00 00 32 00 00 00 fe ff ff 7f 01');
    expect(hex(M.readRecord(7))).toBe('81 f0 07 00 00 00');
    expect(hex(M.setStatusRecord(7, 4))).toBe('81 f4 07 00 00 00 04 00 00 00');
    expect(hex(M.changeAllRecord(4, 5))).toBe('81 f6 04 00 00 00 05 00 00 00');
    expect(hex(M.takeAllRecord(7))).toBe('81 fc 07 00 00 00 00 00');
    const short = M.sendRecords({ to: 'MailBot', subject: 'Hi', body: 'Short body', info: 25, slots: [3] });
    expect(short).toHaveLength(1);
    const p = parseSend(short[0]);
    expect(p.fields).toEqual(['MailBot', 'Hi', 'Short body', '<MXO_Mail_OOB><RecipientList><Recipient Name="MailBot"/></RecipientList><Info Slot="25"/><ItemList><Item FromPI="True" Slot="3"/></ItemList></MXO_Mail_OOB>']);
    expect(p.chunked).toEqual([false, false, false, false]);
    expect(p.senderOff).toBe(0);
  });

  it('sends a long body ahead of 81 e5 in chunks split on character boundaries', () => {
    const body = 'é'.repeat(400); // 800 UTF-8 bytes
    const recs = M.sendRecords({ to: 'MailBot', subject: 'Long', body, info: 0, slots: [] });
    expect(recs[0].subarray(0, 2)).toEqual(new Uint8Array([0x81, 0xab]));
    const v = new DataView(recs[0].buffer);
    expect([v.getUint32(2, true), v.getUint32(6, true), recs[0][12]]).toEqual([800, 300, 2]); // field 2: the body
    const chunks = recs.slice(1, -1).map((r) => { const at = r[2] | (r[3] << 8); const n = r[at] | (r[at + 1] << 8); return r.subarray(at + 2, at + 2 + n); });
    expect(chunks.every((c) => c.length <= 300 && (c[0] & 0xc0) !== 0x80)).toBe(true);
    expect(new TextDecoder().decode(new Uint8Array(chunks.flatMap((c) => [...c])))).toBe(body);
    const p = parseSend(recs.at(-1)!);
    expect(p.fields).toEqual(['MailBot', 'Long', null, '<MXO_Mail_OOB><RecipientList><Recipient Name="MailBot"/></RecipientList></MXO_Mail_OOB>']);
    expect(p.chunked).toEqual([false, false, true, false]);
  });
});

describe('mail model', () => {
  afterEach(() => { vi.useRealTimers(); });
  function model() {
    const sent: string[] = [], said: string[] = [];
    const m = new MailModel({ send: (b, note) => sent.push(note), sys: (t) => said.push(t) });
    return { m, sent, said };
  }
  const ctx = { info: 100, dead: false, nearHardline: true, ignores: (h: string) => h === 'Pest' };

  it('lists, announces new mail, reads, takes attachments and closes', () => {
    const { m, sent, said } = model();
    m.refresh();
    m.onRpc(new Rec(0xeb).u32(300).done());
    const end = new Rec(0xef); const n = end.offset(); end.u32(2).u32(M.RESULT.success); m.onRpc(end.str(n, 'x').done());
    m.onRpc(header(1, 'Old', { status: 3, more: true }));
    m.onRpc(header(2, 'Newer', { status: 2 }));
    expect(m.headers.map((h) => h.subject)).toEqual(['Newer', 'Old']);
    expect([m.total, m.limit]).toEqual([2, 300]);
    m.onRpc(header(3, 'Hello from MailBot', { notification: true }));
    expect(said).toEqual(['You have new mail from MailBot.']);
    expect(m.total).toBe(3);
    m.read(3);
    m.onRpc(message(3, 'Hello from MailBot', 'It carries a Code Bit 1.', [[43, 1]]));
    expect(m.message).toMatchObject({ id: 3, items: [{ classData: 43 }] });
    expect(m.headers[0].status).toBe(3);
    expect(m.takeAll()).toBe(true);
    expect(m.takeAll()).toBe(false); // once, until the answer
    m.onRpc(status(0xfd, M.RESULT.success));
    m.onRpc(message(3, 'Hello from MailBot', 'It carries a Code Bit 1.', []));
    expect([m.claiming, m.message!.items.length]).toEqual([false, 0]);
    expect(said.at(-1)).toBe('Attachments retrieved successfully.');
    m.toggleDelete(1);
    expect(m.headers.find((h) => h.id === 1)!.status).toBe(4);
    m.closeInbox();
    expect(sent).toEqual(['81 ea headers', '81 f0 read 3', '81 fc take all 3', '81 f4 1 4', '81 f6 4 5', '81 f6 1 2']);
    expect(m.headers.map((h) => h.id)).toEqual([3, 2]);
  });

  it('reassembles a long body from 81 ab / 81 ac', () => {
    const { m } = model();
    const body = 'LONG MAIL START ' + 'x'.repeat(500) + ' LONG MAIL END';
    const bytes = enc.encode(body);
    m.onRpc(new Rec(0xab).u32(bytes.length).u32(300).u8(1).u8(1).u8(1).done());
    for (let i = 0; i < bytes.length; i += 300) { const r = new Rec(0xac); const f = r.offset(); m.onRpc(r.bytes(f, [...bytes.subarray(i, i + 300)]).done()); }
    m.onRpc(message(5, 'Long Parcel', null));
    expect(m.message!.body).toBe(body);
  });

  it("refuses what the stock compose window refuses, and reports the server's answer", () => {
    const { m, sent, said } = model();
    expect(m.send({ to: 'A, B', subject: '', body: '', info: 5, slots: [] }, ctx)).toMatch(/multiple recipients/);
    expect(m.send({ to: 'A', subject: '', body: '', info: 500, slots: [] }, ctx)).toBe('You do not have enough $info to send this email.');
    expect(m.send({ to: 'A', subject: '', body: '', info: 0, slots: [1, 2, 3, 4, 5, 6, 7, 8, 9] }, ctx)).toBe('You may only send up to 8 items in a single message.');
    expect(m.send({ to: 'A', subject: '', body: '', info: 0, slots: [1] }, { ...ctx, dead: true })).toMatch(/while dead/);
    expect(m.send({ to: 'A', subject: '', body: '', info: 0, slots: [1] }, { ...ctx, nearHardline: false })).toMatch(/near a hardline/);
    expect(m.send({ to: 'Pest', subject: '', body: '', info: 0, slots: [] }, ctx)).toMatch(/ignore list/);
    expect(sent).toEqual([]);
    expect(m.send({ to: 'MailBot', subject: 'Hi', body: 'x', info: 0, slots: [] }, ctx)).toBeNull();
    expect(sent).toHaveLength(1);
    let ok: boolean | null = null; m.onSent = (x) => { ok = x; };
    m.onRpc(new Rec(0xe6).u32(0).u32(M.RESULT.recipientUnknown).done());
    expect([ok, said.at(-1)]).toEqual([false, 'Failed to send mail.  Reason: DESTAVATARDOESNTEXIST.']);
  });

  it('quotes a reply and a forward', () => {
    const msg: M.MailMessage = { id: 1, sender: SENDER, folder: '', category: 'PLAYER', sentTime: 0, status: 3, subject: 'Hello', body: 'Original', items: [] };
    const r = quote(msg, 'WebRunner', 'reply');
    expect(r).toMatchObject({ to: 'MailBot', subject: 'RE: Hello' });
    expect(r.body).toMatch(/\{i\}-+\nFrom: MailBot\nSent: .*\nTo: WebRunner\nSubject: Hello\n\nOriginal\{\/i\}$/);
    expect(quote({ ...msg, subject: 'RE: Hello' }, 'WebRunner', 'reply').subject).toBe('RE: Hello');
    expect(quote(msg, 'WebRunner', 'forward')).toMatchObject({ to: '', subject: 'FWD: Hello' });
  });

  it('drops a claim the server never answers, and releasePending clears a send and a list', () => {
    vi.useFakeTimers();
    try {
      const { m, said } = model();
      m.onRpc(message(3, 'Hello', 'body', [[43, 1]]));
      expect(m.takeAll()).toBe(true);
      expect(m.claiming).toBe(true);
      vi.advanceTimersByTime(20000);
      expect(m.claiming).toBe(false);
      expect(said).toEqual(['The claim did not finish.']);

      m.refresh();
      expect(m.send({ to: 'MailBot', subject: 'Hi', body: 'x', info: 0, slots: [] }, ctx)).toBeNull();
      expect(m.listing).toBe(true);
      expect(m.sending).toBe(true);
      const n = said.length;
      m.releasePending();
      expect(m.listing).toBe(false);
      expect(m.sending).toBe(false);
      vi.advanceTimersByTime(20000);
      expect(said.length).toBe(n);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('quoted replies in the compose box', () => {
  it('show the quote without markup and send it with its markup', async () => {
    const { stripMarkup, withQuoteMarkup } = await import('../src/ui/parity/mail-model');
    const msg: M.MailMessage = { id: 1, sender: SENDER, folder: '', category: 'PLAYER', sentTime: 0, status: 3, subject: 'Hello', body: 'Old {c:ff0000}red{/c}', items: [] };
    const q = quote(msg, 'WebRunner', 'reply');
    const plain = stripMarkup(q.body);
    expect(plain).not.toMatch(/\{\/?[ic]/);
    expect(plain).toMatch(/^\n\n-+\nFrom: MailBot\n[\s\S]*Old red$/);
    const quoted = { plain, marked: q.body };
    expect(withQuoteMarkup('Thanks!' + plain, quoted)).toBe('Thanks!' + q.body);
    // Edited inside the quote: sent as typed.
    expect(withQuoteMarkup('Thanks!' + plain.replace('Old', 'New'), quoted)).toBe('Thanks!' + plain.replace('Old', 'New'));
    expect(withQuoteMarkup('Just text', null)).toBe('Just text');
  });
});
