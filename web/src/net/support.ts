/**
 * CS Assist, the stock client's help desk (docs/PARITY-GAPS.md #17; mxo-hd ClientActionsHandler.Support, LocalSupport.cs,
 * docs/IGNORED-CLIENT-ACTIONS.md "Local petitions and knowledge base"). Offsets count from the record's first byte; a
 * string field is a u16 offset (from the record start, or from an embedded record's start) to `<u16 length with the
 * NUL> text 00` (UTF-8); offset 0 is no string.
 *
 *   client 81 b2                      the ticket list (client.dll 0x621b27c0, sent on opening CS Assist)
 *   client 81 b7                      the categories (0x621b18c0, sent on opening)
 *   client 81 b4 TicketID             one ticket (0x621b17f0)
 *   client 81 b9 +2 SearchString      the knowledge base (0x621b0c70)
 *   client 81 bb +2 ArticleID         one article (0x621adbe0)
 *   client 81 bd                      the support policy (0x621adc60, the Instructions page)
 *   client 81 ae +2 Category +6 Subcategory +0a Details +0c IsChunked +0d IsBug, then four embedded records to 0x82
 *          (the account, character and client details 0x621afc50 / 0x621adcc0 / 0x621add40 / 0x621adea0 fill); the
 *          details string is written last (0x621acef0). New Ticket's Submit (0x621b0720).
 *   client 81 b0 +2 TicketID +6 Text +8 IsChunked +9 Cancel: a comment (0x621ae2d0) or Delete (0x621adb90, Cancel 1, no
 *          text). A text of 300 UTF-8 bytes or more (0x6258e0a0) goes first as 81 ab <len> <300> 01 00 00 and 81 ac
 *          chunks (0x621ae090 / 0x621ae1b0), its offset 0 and IsChunked 1.
 *   server 81 af Result TicketID · 81 b1 Result TicketID Cancel (0 is success; otherwise a string id the client prints)
 *   server 81 b3 +3 TicketID +7 Created +0b Modified +0f Status +13 Category +17 Subcategory +1b Character (offset from
 *          +2) +1d More; TicketID 0 clears the list (0x621b2db0)
 *   server 81 b5 +2 TicketID +6 Result +0a Body +0c IsChunked +0d CommentCount u32 (0x621b2ea0)
 *   server 81 b6 +3 TicketID +7 CommentID +0b AuthorType (1 CSR, 2 player) +0f Timestamp +13 Author (offset from +2)
 *          +15 Body (offset from +0) +17 IsChunked +18 More (0x621481a0 / 0x6212e330 / 0x621b2fa0)
 *   server 81 b8 +2 an embedded 12-byte 81 ad category (+2 name offset from its start, +4 id), +0e its subcategories
 *          (u16 count, then 12-byte 81 ad records), +10 More (0x621b20a0)
 *   server 81 ba +2 Result +6 Title +8 ArticleID +0a Match u16 +0c More; an empty title ends an empty result (0x621b1d80)
 *   server 81 bc +2 Result +6 Title +8 Body +0a IsChunked (0x621b22f0)
 *   server 81 be +2 Result +6 Body +8 IsChunked (0x621b0d00)
 */
const enc = new TextEncoder(), dec = new TextDecoder();

/** client.dll 0x6258e0a0: a text this long in UTF-8 or longer goes as long-string chunks. */
export const CHUNK = 300;
/** The fixed part of 81 ae (0x621acce0 allocates it). */
export const NEW_TICKET_FIXED = 0x82;
/** New Ticket's details box takes 4000 characters (0x62094970); the server keeps at most 3500 UTF-8 bytes. */
export const DETAILS_MAX = 4000;
export const SERVER_TEXT_MAX = 3500;

class Rec {
  readonly b: number[];
  constructor(op: number, fixed = 2) { this.b = new Array(fixed).fill(0); this.b[0] = 0x81; this.b[1] = op; }
  u8(at: number, n: number) { this.b[at] = n & 0xff; return this; }
  u16(at: number, n: number) { this.b[at] = n & 0xff; this.b[at + 1] = (n >>> 8) & 0xff; return this; }
  u32(at: number, n: number) { for (let i = 0; i < 4; i++) this.b[at + i] = (n >>> (8 * i)) & 0xff; return this; }
  /** Appends a sized string and points the u16 at `field` at it. */
  str(field: number, s: string) { const t = enc.encode(s); this.u16(field, this.b.length); this.b.push((t.length + 1) & 0xff, (t.length + 1) >>> 8, ...t, 0); return this; }
  done() { return new Uint8Array(this.b); }
}

export const listRecord = () => new Uint8Array([0x81, 0xb2]);
export const categoriesRecord = () => new Uint8Array([0x81, 0xb7]);
export const policyRecord = () => new Uint8Array([0x81, 0xbd]);
export const ticketRecord = (id: number) => new Rec(0xb4, 6).u32(2, id).done();
export const searchRecord = (q: string) => new Rec(0xb9, 4).str(2, q).done();
export const articleRecord = (id: string) => new Rec(0xbb, 4).str(2, id).done();
/** Delete: 81 b0 <id> with Cancel and no text (0x621adb90). */
export const deleteRecord = (id: number) => new Rec(0xb0, 10).u32(2, id).u8(9, 1).done();

/** 81 ab / 81 ac for one long text (field 0), as the support senders write them (IsWide 1, IsMulti 0, Index 0). */
export function longTextRecords(bytes: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [new Rec(0xab, 13).u32(2, bytes.length).u32(6, CHUNK).u8(10, 1).done()];
  for (let start = 0; start < bytes.length;) {
    let end = Math.min(start + CHUNK, bytes.length);
    while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--;
    const part = bytes.subarray(start, end);
    out.push(new Uint8Array([0x81, 0xac, 4, 0, part.length & 0xff, part.length >>> 8, ...part]));
    start = end;
  }
  return out;
}

/** A comment on a ticket (81 b0, Cancel 0), with its chunks first when long. */
export function commentRecords(id: number, text: string): Uint8Array[] {
  const t = enc.encode(text);
  const r = new Rec(0xb0, 10).u32(2, id);
  if (t.length < CHUNK) return [r.str(6, text).done()];
  return [...longTextRecords(t), r.u8(8, 1).done()];
}

export interface NewTicket { category: number; subcategory: number; details: string; bug: boolean }
/** New Ticket's Submit (81 ae). The embedded records stay empty: the web has no client details to report. */
export function newTicketRecords(t: NewTicket): Uint8Array[] {
  const bytes = enc.encode(t.details);
  const r = new Rec(0xae, NEW_TICKET_FIXED).u32(2, t.category).u32(6, t.subcategory).u8(0x0d, t.bug ? 1 : 0);
  if (bytes.length < CHUNK) return [r.str(0x0a, t.details).done()];
  return [...longTextRecords(bytes), r.u8(0x0c, 1).done()];
}

// ---------------------------------------------------------------- server records
const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
/** The sized string the u16 at `field` points at (relative to `base`), '' for offset 0, null when it runs past. */
function strAt(b: Uint8Array, field: number, base = 0): string | null {
  if (field + 2 > b.length) return null;
  const rel = u16(b, field);
  if (!rel) return '';
  const at = base + rel;
  if (at + 2 > b.length) return null;
  const n = u16(b, at);
  if (n === 0) return '';
  if (at + 2 + n > b.length) return null;
  return dec.decode(b.subarray(at + 2, at + 2 + n - 1));
}

export interface TicketHeader { id: number; created: number; modified: number; status: number; category: number; subcategory: number; character: string }
export interface TicketComment { id: number; ticketId: number; authorType: number; timestamp: number; author: string; body: string }
export interface Category { id: number; name: string; subcategories: { id: number; name: string }[] }
export type SupportRecord =
  | { kind: 'newTicket'; result: number; id: number }
  | { kind: 'ack'; result: number; id: number; cancel: boolean }
  | { kind: 'header'; ticket: TicketHeader | null; more: boolean }
  | { kind: 'detail'; id: number; result: number; body: string; chunked: boolean; comments: number }
  | { kind: 'comment'; comment: TicketComment; chunked: boolean; more: boolean }
  | { kind: 'category'; category: Category; more: boolean }
  | { kind: 'searchResult'; result: number; title: string; id: string; match: number; more: boolean }
  | { kind: 'article'; result: number; title: string; body: string; chunked: boolean }
  | { kind: 'policy'; result: number; body: string; chunked: boolean };

/** An embedded 12-byte 81 ad record at `at`: name offset at +2 (from its start), id at +4. */
function category(b: Uint8Array, at: number): { id: number; name: string } | null {
  if (at + 12 > b.length || b[at] !== 0x81 || b[at + 1] !== 0xad) return null;
  const name = strAt(b, at + 2, at);
  return name == null ? null : { id: u32(b, at + 4), name };
}

export function parseSupport(b: Uint8Array): SupportRecord | null {
  if (b.length < 2 || b[0] !== 0x81) return null;
  switch (b[1]) {
    case 0xaf: return b.length >= 10 ? { kind: 'newTicket', result: u32(b, 2), id: u32(b, 6) } : null;
    case 0xb1: return b.length >= 11 ? { kind: 'ack', result: u32(b, 2), id: u32(b, 6), cancel: b[10] !== 0 } : null;
    case 0xb3: {
      if (b.length < 30) return null;
      const id = u32(b, 3), more = b[29] !== 0;
      if (!id) return { kind: 'header', ticket: null, more };
      const character = strAt(b, 27, 2);
      if (character == null) return null;
      return { kind: 'header', more, ticket: { id, created: u32(b, 7), modified: u32(b, 11), status: u32(b, 15), category: u32(b, 19), subcategory: u32(b, 23), character } };
    }
    case 0xb5: {
      if (b.length < 17) return null;
      const body = strAt(b, 10);
      return body == null ? null : { kind: 'detail', id: u32(b, 2), result: u32(b, 6), body, chunked: b[12] !== 0, comments: u32(b, 13) };
    }
    case 0xb6: {
      if (b.length < 25) return null;
      const author = strAt(b, 19, 2), body = strAt(b, 21, 0);
      if (author == null || body == null) return null;
      return {
        kind: 'comment',
        comment: { id: u32(b, 7), ticketId: u32(b, 3), authorType: u32(b, 11), timestamp: u32(b, 15), author, body },
        chunked: b[23] !== 0,
        more: b[24] !== 0,
      };
    }
    case 0xb8: {
      if (b.length < 17) return null;
      const c = category(b, 2);
      if (!c) return null;
      const subs: { id: number; name: string }[] = [];
      const arr = u16(b, 14);
      if (arr) {
        if (arr + 2 > b.length) return null;
        for (let i = 0, n = u16(b, arr); i < n; i++) { const s = category(b, arr + 2 + i * 12); if (!s) return null; subs.push(s); }
      }
      return { kind: 'category', category: { ...c, subcategories: subs }, more: b[16] !== 0 };
    }
    case 0xba: {
      if (b.length < 13) return null;
      const title = strAt(b, 6), id = strAt(b, 8);
      return title == null || id == null ? null : { kind: 'searchResult', result: u32(b, 2), title, id, match: u16(b, 10), more: b[12] !== 0 };
    }
    case 0xbc: {
      if (b.length < 11) return null;
      const title = strAt(b, 6), body = strAt(b, 8);
      return title == null || body == null ? null : { kind: 'article', result: u32(b, 2), title, body, chunked: b[10] !== 0 };
    }
    case 0xbe: {
      if (b.length < 9) return null;
      const body = strAt(b, 6);
      return body == null ? null : { kind: 'policy', result: u32(b, 2), body, chunked: b[8] !== 0 };
    }
  }
  return null;
}
