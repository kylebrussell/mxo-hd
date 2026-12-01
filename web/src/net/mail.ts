/**
 * In-game email (mxo-hd hds/world/Structures/Mail.cs MailPackets / MailRequests, MailHandler.cs; docs/CLIENT-ACTIONS.md
 * "Email in detail"). Layouts are client.dll's: a fixed part whose u16 fields are offsets (from the record's first
 * byte) to data after it. A string there is `<u16 length with the NUL> text 00` (UTF-8); an array is `<u16 count>`
 * then its elements; a string array's element is `00 <u16 offset from the element's start>` (0: none).
 *
 *   client 81 ea +2 Category +4 MaxHeaders +8 StartTime +0c Descending         the inbox (retail: "", 50, 0x7ffffffe, 1)
 *   server 81 eb InboxLimit · 81 ef +2 PlayerName +4 Count +8 Status · 81 ed per message (below) · 81 ec Status (failed)
 *   server 81 ed +2 Sender +4 Folder +6 Category +8 Id +0c SentTime +10 Status +14 More +15 Notification +16 Subject
 *   client 81 f0 Id → server 81 f3 (+2..+14 as 81 ed, +15 strings [subject, body, OOB XML], +17 chunked flags) or 81 f2
 *          a body over 300 bytes comes first as 81 ab (TotalLength, ChunkSize, IsWide, IsMulti, Index) and 81 ac chunks
 *   client 81 f4 Id NewStatus (4 Delete, 3 Undelete) → 81 f5 · 81 f6 Old New (on closing: 4→5, 1→2) → 81 f7
 *   client 81 fc +2 Id +6 Items (offset 0: all) → 81 fd Status, then the message again (81 f3)
 *   client 81 e5 +2 SenderName +4 Category +6 CategoryLimit +0a Enforce +0b Strings [to, subject, body, OOB] +0d chunked
 *          (a chunked field went first as 81 ab <len> <chunk size> 0 0 <field index> and 81 ac chunks) → 81 e6 Id Status
 * Message status: 1 new, 2 seen, 3 read, 4 deleted (shown with Undelete), 5 gone.
 */
const enc = new TextEncoder(), dec = new TextDecoder();
const dv = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

export const STATUS = { new: 1, seen: 2, read: 3, deleted: 4, purged: 5 } as const;
/** LTOBJSRV_SOECHAT_* and the one inventory code the server answers with: the client prints the failures by name. */
export const RESULT = {
  success: 0x8e000084, recipientUnknown: 0x0e000041, notFound: 0x0e000052, ignoring: 0x0e000054, nothingToDo: 0x0e000077,
  inboxFull: 0x0e000081, duplicate: 0x0e000082, badData: 0x0e000068, inventoryFull: 0x0c0002ca,
} as const;
const RESULT_NAMES: Record<number, string> = {
  [RESULT.recipientUnknown]: 'DESTAVATARDOESNTEXIST', [RESULT.notFound]: 'PMSGNOTFOUND', [RESULT.ignoring]: 'IGNORING',
  [RESULT.nothingToDo]: 'NOTHINGTODO', [RESULT.inboxFull]: 'INBOXLIMITEXCEEDED', [RESULT.duplicate]: 'DUPLICATEDESTINATION',
  [RESULT.badData]: 'SUCCESSBADDATA', [RESULT.inventoryFull]: 'SPPERSONALINVENTORYFULL',
};
export const resultName = (s: number) => RESULT_NAMES[s >>> 0] ?? `0x${(s >>> 0).toString(16)}`;
export const isSuccess = (s: number) => (s >>> 0) === RESULT.success;

export interface MailHeader { id: number; sender: string; folder: string; category: string; sentTime: number; status: number; more: boolean; notification: boolean; subject: string }
export interface MailItem { classData: number; instanceData: number }
export interface MailMessage { id: number; sender: string; folder: string; category: string; sentTime: number; status: number; subject: string; body: string; items: MailItem[] }
export type MailRecord =
  | { kind: 'limit'; limit: number }
  | { kind: 'listEnd'; player: string; count: number; status: number }
  | { kind: 'listFailed'; status: number }
  | { kind: 'header'; header: MailHeader }
  | { kind: 'message'; message: MailMessage; bodyChunked: boolean }
  | { kind: 'longHeader'; total: number; chunkSize: number; index: number }
  | { kind: 'longChunk'; bytes: Uint8Array }
  | { kind: 'readFailed'; status: number }
  | { kind: 'sent'; id: number; status: number }
  | { kind: 'status'; op: 'f5' | 'f7' | 'f9' | 'fd'; status: number }
  | { kind: 'deleted'; player: string; count: number; status: number };

/** The sized string at the u16 offset held at `field` (offset 0: ""), or null when it runs past the record. */
function str(b: Uint8Array, field: number): string | null {
  if (field + 2 > b.length) return null;
  const at = b[field] | (b[field + 1] << 8);
  return at === 0 ? '' : sizedAt(b, at);
}
function sizedAt(b: Uint8Array, at: number): string | null {
  if (at + 2 > b.length) return null;
  const n = b[at] | (b[at + 1] << 8);
  if (n < 1 || at + 2 + n > b.length) return n === 0 ? '' : null;
  return dec.decode(b.subarray(at + 2, at + 2 + n - 1));
}
function strings(b: Uint8Array, field: number): (string | null)[] | null {
  const at = b[field] | (b[field + 1] << 8);
  if (!at || at + 2 > b.length) return null;
  const n = b[at] | (b[at + 1] << 8), out: (string | null)[] = [];
  for (let i = 0; i < n; i++) {
    const e = at + 2 + i * 3;
    if (e + 3 > b.length) return null;
    const rel = b[e + 1] | (b[e + 2] << 8);
    out.push(rel ? sizedAt(b, e + rel) : null);
  }
  return out;
}
function bytesAt(b: Uint8Array, field: number): Uint8Array | null {
  const at = b[field] | (b[field + 1] << 8);
  if (!at || at + 2 > b.length) return null;
  const n = b[at] | (b[at + 1] << 8);
  return at + 2 + n <= b.length ? b.subarray(at + 2, at + 2 + n) : null;
}

/** The attachments in a received message's out-of-band XML (`<ItemList><Item ClassData=".." InstanceData=".."/>`). */
export function parseReceivedItems(xml: string | null | undefined): MailItem[] {
  const out: MailItem[] = [];
  for (const m of (xml ?? '').matchAll(/<Item\b([^>]*)\/?>/g)) {
    const c = /ClassData="(-?\d+)"/.exec(m[1]), i = /InstanceData="(-?\d+)"/.exec(m[1]);
    if (c) out.push({ classData: Number(c[1]) >>> 0, instanceData: Number(i?.[1] ?? 0) >>> 0 });
  }
  return out;
}

/** One server mail record, or null. */
export function parseMail(b: Uint8Array): MailRecord | null {
  if (b.length < 2 || b[0] !== 0x81) return null;
  const v = dv(b), u32 = (o: number) => (o + 4 <= b.length ? v.getUint32(o, true) : 0);
  switch (b[1]) {
    case 0xeb: return b.length >= 6 ? { kind: 'limit', limit: u32(2) } : null;
    case 0xef: return b.length >= 12 ? { kind: 'listEnd', player: str(b, 2) ?? '', count: u32(4), status: u32(8) } : null;
    case 0xec: return b.length >= 6 ? { kind: 'listFailed', status: u32(2) } : null;
    case 0xed: {
      if (b.length < 0x19) return null;
      const subject = str(b, 0x16);
      return { kind: 'header', header: {
        sender: str(b, 2) ?? '', folder: str(b, 4) ?? '', category: str(b, 6) ?? '', id: u32(8), sentTime: u32(0x0c), status: u32(0x10),
        more: b[0x14] !== 0, notification: b[0x15] !== 0, subject: subject ?? '',
      } };
    }
    case 0xf3: {
      if (b.length < 0x19) return null;
      const s = strings(b, 0x15) ?? [], flags = bytesAt(b, 0x17);
      return { kind: 'message', bodyChunked: !!flags?.[1], message: {
        sender: str(b, 2) ?? '', folder: str(b, 4) ?? '', category: str(b, 6) ?? '', id: u32(8), sentTime: u32(0x0c), status: u32(0x10),
        subject: s[0] ?? '', body: s[1] ?? '', items: parseReceivedItems(s[2]),
      } };
    }
    case 0xab: return b.length >= 13 ? { kind: 'longHeader', total: u32(2), chunkSize: u32(6), index: b[12] } : null;
    case 0xac: { const x = b.length >= 4 ? bytesAt(b, 2) : null; return x ? { kind: 'longChunk', bytes: x } : null; }
    case 0xf2: return b.length >= 6 ? { kind: 'readFailed', status: u32(2) } : null;
    case 0xe6: return b.length >= 10 ? { kind: 'sent', id: u32(2), status: u32(6) } : null;
    case 0xf5: case 0xf7: case 0xf9: case 0xfd:
      return b.length >= 6 ? { kind: 'status', op: b[1].toString(16) as 'f5' | 'f7' | 'f9' | 'fd', status: u32(2) } : null;
    case 0xfb: return b.length >= 12 ? { kind: 'deleted', player: str(b, 2) ?? '', count: u32(4), status: u32(8) } : null;
    default: return null;
  }
}

// ---------------------------------------------------------------- client records

class Rec {
  private parts: number[] = [];
  constructor(op: number) { this.parts.push(0x81, op); }
  get at() { return this.parts.length; }
  offset() { const at = this.parts.length; this.parts.push(0, 0); return at; }
  u8(n: number) { this.parts.push(n & 0xff); return this; }
  u32(n: number) { this.parts.push(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff); return this; }
  private patch(field: number, value: number) { this.parts[field] = value & 0xff; this.parts[field + 1] = (value >>> 8) & 0xff; }
  private sized(s: string) { const t = enc.encode(s); const n = t.length + 1; this.parts.push(n & 0xff, n >>> 8, ...t, 0); }
  str(field: number, s: string) { this.patch(field, this.parts.length); this.sized(s); return this; }
  bytes(field: number, b: ArrayLike<number>) { this.patch(field, this.parts.length); this.parts.push(b.length & 0xff, (b.length >>> 8) & 0xff, ...Array.from(b)); return this; }
  strs(field: number, list: (string | null)[]) {
    this.patch(field, this.parts.length);
    this.parts.push(list.length & 0xff, list.length >>> 8);
    const first = this.parts.length;
    for (let i = 0; i < list.length; i++) this.parts.push(0, 0, 0);
    list.forEach((s, i) => { if (s === null) return; const e = first + i * 3; this.patch(e + 1, this.parts.length - e); this.sized(s); });
    return this;
  }
  done() { return new Uint8Array(this.parts); }
}

/** 81 ea: the inbox's headers (retail: every category, 50, from 0x7ffffffe down). */
export function headersRecord(max = 50, startTime = 0x7ffffffe, descending = true): Uint8Array {
  const r = new Rec(0xea);
  r.offset(); // Category: none
  return r.u32(max).u32(startTime).u8(descending ? 1 : 0).done();
}
export const readRecord = (id: number) => new Rec(0xf0).u32(id).done();
export const setStatusRecord = (id: number, status: number) => new Rec(0xf4).u32(id).u32(status).done();
export const changeAllRecord = (from: number, to: number) => new Rec(0xf6).u32(from).u32(to).done();
/** 81 fc <id> with no item list: take every attachment. */
export function takeAllRecord(id: number): Uint8Array { const r = new Rec(0xfc).u32(id); r.offset(); return r.done(); }

export interface Outgoing { to: string; subject: string; body: string; info: number; slots: number[] }
/** The out-of-band XML the stock client writes on sending (client.dll 0x620c8b40); the Info amount is in `Slot`. */
export function outgoingOob(m: Pick<Outgoing, 'to' | 'info' | 'slots'>): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const names = recipients(m.to);
  let x = '<MXO_Mail_OOB>';
  if (names.length) x += '<RecipientList>' + names.map((n) => `<Recipient Name="${esc(n)}"/>`).join('') + '</RecipientList>';
  if (m.info > 0) x += `<Info Slot="${Math.floor(m.info)}"/>`;
  if (m.slots.length) x += '<ItemList>' + m.slots.map((s) => `<Item FromPI="True" Slot="${s}"/>`).join('') + '</ItemList>';
  return x + '</MXO_Mail_OOB>';
}
export const recipients = (to: string) => to.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);

/** A field longer than this goes ahead of 81 e5 as 81 ab / 81 ac (the server answers long bodies the same way). */
export const CHUNK = 300;
/**
 * The records of one send: for each long field, 81 ab and its 81 ac chunks (split on UTF-8 character boundaries),
 * then 81 e5 with the short fields inline and the long ones flagged.
 */
export function sendRecords(m: Outgoing): Uint8Array[] {
  const fields = [m.to, m.subject, m.body, outgoingOob(m)];
  const out: Uint8Array[] = [];
  const chunked = fields.map((f, index) => {
    const bytes = enc.encode(f);
    if (bytes.length <= CHUNK) return false;
    // IsWide / IsMulti set, as the stock mail sender's: a 00 00 00 header is a background upload to the server
    // (RpcManager: BackgroundChunkUpload.Start takes it), which a long To field (index 0) would otherwise look like.
    out.push(new Rec(0xab).u32(bytes.length).u32(CHUNK).u8(1).u8(1).u8(index).done());
    for (let start = 0; start < bytes.length;) {
      let end = Math.min(start + CHUNK, bytes.length);
      while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--;
      const r = new Rec(0xac); const f2 = r.offset();
      out.push(r.bytes(f2, bytes.subarray(start, end)).done());
      start = end;
    }
    return true;
  });
  const r = new Rec(0xe5);
  r.offset(); r.offset(); // SenderName, Category: none
  r.u32(0).u8(0);
  const chunks = r.offset(), flags = r.offset();
  r.strs(chunks, fields.map((f, i) => (chunked[i] ? null : f)));
  r.bytes(flags, chunked.map((c) => (c ? 1 : 0)));
  out.push(r.done());
  return out;
}

/** "SOE+MXO+Recursion+MailBot" → "MailBot". */
export const handleOf = (address: string) => { const t = address.trim(); const i = t.lastIndexOf('+'); return i >= 0 ? t.slice(i + 1) : t; };
