/**
 * Email state from the server's records (../../net/mail.ts): the inbox's headers, the open message, sends and claims.
 * Lines the stock client prints come from client.dll's own strings (0x88cc98…0x88d110 and 0x877a60…0x877ee0).
 */
import * as M from '../../net/mail';

/** Same wait as ProxyClient.next before an unanswered request is dropped. */
const PENDING_MS = 20000;

export const MAIL_TEXT = {
  newMail: 'You have new mail from %s.',
  sent: 'Mail sent successfully.',
  sendFailed: 'Failed to send mail.  Reason: %s.',
  headersFailed: 'Failed to retrieve mail headers.  Reason: %s.',
  readFailed: 'Failed to retrieve mail.  Reason: %s.',
  updateFailed: 'Failed to update mail.  Reason: %s.  Retrieving full headers.',
  taken: 'Attachments retrieved successfully.',
  takeFailed: 'Failed to retrieve item attachment.  Reason: %s.',
  tooManyItems: 'You may only send up to %d items in a single message.',
  notEnoughInfo: 'You do not have enough $info to send this email.',
  multipleWithAttachments: "You can't send attachments to multiple recipients.  Either remove the attachments from your message or limit it to a single reciepient.",
  deadWithItems: 'Mail not sent: You may not send items through email while dead.',
  itemsAwayFromHardline: 'You may only send items from near a hardline or the loading area.',
  ignored: "Message could not be sent because recipient '%s' is on your ignore list.",
} as const;
export const fill = (t: string, ...a: (string | number)[]) => { let i = 0; return t.replace(/%[sd]/g, () => String(a[i++] ?? '')); };
/** MailService.MaxAttachments (the client's MailMaxAttachments). */
export const MAX_ATTACHMENTS = 8;

export interface MailDeps {
  send(b: Uint8Array, note: string): void;
  sys(text: string): void;
  changed?(): void;
}

export class MailModel {
  limit = 300;
  /** The server's message count (81 ef) and the headers listed, newest first. */
  total = 0;
  headers: M.MailHeader[] = [];
  listing = false;
  more = false;
  /** The open message (81 f3) and whether a claim (81 fc) is waiting for its answer. */
  message: M.MailMessage | null = null;
  selected: number | null = null;
  claiming = false;
  sending = false;
  /** Ids sent and answered, for evidence. */
  log: { at: number; what: string }[] = [];
  private long: { total: number; parts: Uint8Array[] } | null = null;
  private pendingRead: number | null = null;
  onSent?: (ok: boolean) => void;
  constructor(private deps: MailDeps) {}

  private note(what: string) { this.log.push({ at: performance.now(), what }); if (this.log.length > 200) this.log.shift(); }
  private changed() { this.deps.changed?.(); }
  private wait: Partial<Record<'listing' | 'claiming' | 'sending' | 'read', ReturnType<typeof setTimeout>>> = {};
  private arm(kind: 'listing' | 'claiming' | 'sending' | 'read') {
    this.disarm(kind);
    this.wait[kind] = setTimeout(() => this.timedOut(kind), PENDING_MS);
  }
  private disarm(kind: 'listing' | 'claiming' | 'sending' | 'read') {
    const t = this.wait[kind];
    if (t) { clearTimeout(t); delete this.wait[kind]; }
  }
  private timedOut(kind: 'listing' | 'claiming' | 'sending' | 'read') {
    delete this.wait[kind];
    if (kind === 'listing') { if (!this.listing) return; this.listing = false; this.deps.sys('The mail list did not finish.'); }
    else if (kind === 'claiming') { if (!this.claiming) return; this.claiming = false; this.deps.sys('The claim did not finish.'); }
    else if (kind === 'sending') { if (!this.sending) return; this.sending = false; this.deps.sys('The mail was not sent.'); }
    else { if (this.pendingRead === null) return; this.pendingRead = null; this.deps.sys('The message did not open.'); }
    this.changed();
  }
  /** Drop in-flight list, claim, send and read waits (a disconnect). No system line and no record. */
  releasePending() {
    const pending = this.listing || this.claiming || this.sending || this.pendingRead !== null;
    this.disarm('listing'); this.disarm('claiming'); this.disarm('sending'); this.disarm('read');
    this.listing = false; this.claiming = false; this.sending = false; this.pendingRead = null;
    if (pending) this.changed();
  }

  /** Every server record; true when it was a mail record. */
  onRpc(b: Uint8Array): boolean {
    const r = M.parseMail(b);
    if (!r) return false;
    switch (r.kind) {
      case 'limit': this.limit = r.limit; break;
      case 'listEnd': this.disarm('listing'); this.total = r.count; this.listing = false; if (!M.isSuccess(r.status)) this.deps.sys(fill(MAIL_TEXT.headersFailed, M.resultName(r.status))); break;
      case 'listFailed': this.disarm('listing'); this.listing = false; this.deps.sys(fill(MAIL_TEXT.headersFailed, M.resultName(r.status))); break;
      case 'header': this.onHeader(r.header); break;
      case 'longHeader': this.long = { total: r.total, parts: [] }; break;
      case 'longChunk': this.long?.parts.push(r.bytes.slice()); break;
      case 'message': {
        const m = r.message;
        if (r.bodyChunked && this.long) {
          const all = new Uint8Array(this.long.parts.reduce((n, p) => n + p.length, 0));
          let o = 0; for (const p of this.long.parts) { all.set(p, o); o += p.length; }
          m.body = new TextDecoder().decode(all).replace(/\0+$/, '');
        }
        this.long = null;
        this.disarm('read'); this.message = m; this.pendingRead = null;
        const h = this.headers.find((x) => x.id === m.id);
        if (h) h.status = m.status;
        this.disarm('claiming'); this.claiming = false;
        this.note(`<- 81 f3 ${m.id} "${m.subject}" ${m.items.length} item(s)`);
        break;
      }
      case 'readFailed': this.disarm('read'); this.pendingRead = null; this.deps.sys(fill(MAIL_TEXT.readFailed, M.resultName(r.status))); break;
      case 'sent':
        this.disarm('sending'); this.sending = false;
        this.note(`<- 81 e6 ${M.isSuccess(r.status) ? 'sent' : M.resultName(r.status)}`);
        this.deps.sys(M.isSuccess(r.status) ? MAIL_TEXT.sent : fill(MAIL_TEXT.sendFailed, M.resultName(r.status)));
        this.onSent?.(M.isSuccess(r.status));
        break;
      case 'status':
        if (r.op === 'fd') {
          this.note(`<- 81 fd ${M.isSuccess(r.status) ? 'taken' : M.resultName(r.status)}`);
          this.deps.sys(M.isSuccess(r.status) ? MAIL_TEXT.taken : fill(MAIL_TEXT.takeFailed, M.resultName(r.status)));
          if (!M.isSuccess(r.status)) { this.disarm('claiming'); this.claiming = false; } // 81 f3 follows a success
        } else if (r.op === 'f5' && !M.isSuccess(r.status)) {
          this.deps.sys(fill(MAIL_TEXT.updateFailed, M.resultName(r.status)));
          this.refresh();
        }
        break;
      case 'deleted': this.refresh(); break;
    }
    this.changed();
    return true;
  }

  private onHeader(h: M.MailHeader) {
    const i = this.headers.findIndex((x) => x.id === h.id);
    // 81 ef (with the count) comes before a list's headers: only a live arrival adds to it.
    if (i >= 0) this.headers[i] = h; else { this.headers.push(h); if (h.notification) this.total++; }
    this.headers.sort((a, b) => b.sentTime - a.sentTime || b.id - a.id);
    this.more = h.more;
    if (h.notification) {
      this.note(`<- 81 ed new mail ${h.id} from ${M.handleOf(h.sender)}`);
      this.deps.sys(fill(MAIL_TEXT.newMail, M.handleOf(h.sender)));
    }
  }

  /** 81 ea from the top: the whole inbox again. */
  refresh() {
    this.listing = true; this.headers = [];
    this.arm('listing');
    this.deps.send(M.headersRecord(), '81 ea headers');
    this.changed();
  }
  /** Get Next: the next page, older than the oldest shown (the stock button subtracts one). */
  next(n = 50) {
    const oldest = this.headers.at(-1);
    if (!oldest) return this.refresh();
    this.listing = true;
    this.arm('listing');
    this.deps.send(M.headersRecord(n, oldest.sentTime - 1), `81 ea next ${n}`);
  }
  read(id: number) {
    this.selected = id;
    if (this.message?.id !== id) this.message = null;
    this.pendingRead = id;
    this.arm('read');
    this.deps.send(M.readRecord(id), `81 f0 read ${id}`);
    this.changed();
  }
  /** Delete / Undelete the selected message (81 f4 <id> 4 / 3); the row shows it until the inbox closes. */
  toggleDelete(id = this.selected) {
    const h = this.headers.find((x) => x.id === id);
    if (!h) return;
    const to = h.status === M.STATUS.deleted ? M.STATUS.read : M.STATUS.deleted;
    h.status = to;
    if (this.message?.id === h.id) this.message.status = to;
    this.deps.send(M.setStatusRecord(h.id, to), `81 f4 ${h.id} ${to}`);
    this.changed();
  }
  takeAll() {
    const m = this.message;
    if (!m || !m.items.length || this.claiming) return false;
    this.claiming = true;
    this.arm('claiming');
    this.deps.send(M.takeAllRecord(m.id), `81 fc take all ${m.id}`);
    this.changed();
    return true;
  }
  /** Closing the inbox: deleted messages go (4 → 5), new ones become seen (1 → 2). */
  closeInbox() {
    this.deps.send(M.changeAllRecord(M.STATUS.deleted, M.STATUS.purged), '81 f6 4 5');
    this.deps.send(M.changeAllRecord(M.STATUS.new, M.STATUS.seen), '81 f6 1 2');
    this.headers = this.headers.filter((h) => h.status !== M.STATUS.deleted).map((h) => (h.status === M.STATUS.new ? { ...h, status: M.STATUS.seen } : h));
    this.message = null; this.selected = null;
  }

  /**
   * Send, after the stock compose window's own checks (client.dll 0x620c8b40). `ctx` is what the client knows of the
   * sender: their information, whether they are dead or near a hardline, and whom they ignore.
   */
  send(m: M.Outgoing, ctx: { info: number; dead: boolean; nearHardline: boolean; ignores(handle: string): boolean }): string | null {
    const names = M.recipients(m.to);
    const refuse = (t: string) => { this.deps.sys(t); return t; };
    if (!names.length) return refuse(fill(MAIL_TEXT.sendFailed, M.resultName(M.RESULT.recipientUnknown)));
    const ignored = names.find((n) => ctx.ignores(M.handleOf(n)));
    if (ignored) return refuse(fill(MAIL_TEXT.ignored, ignored));
    const attachments = m.info > 0 || m.slots.length > 0;
    if (attachments && names.length > 1) return refuse(MAIL_TEXT.multipleWithAttachments);
    if (m.slots.length > MAX_ATTACHMENTS) return refuse(fill(MAIL_TEXT.tooManyItems, MAX_ATTACHMENTS));
    if (m.info > ctx.info) return refuse(MAIL_TEXT.notEnoughInfo);
    if (m.slots.length && ctx.dead) return refuse(MAIL_TEXT.deadWithItems);
    if (m.slots.length && !ctx.nearHardline) return refuse(MAIL_TEXT.itemsAwayFromHardline);
    this.sending = true;
    this.arm('sending');
    const recs = M.sendRecords(m);
    recs.forEach((r, i) => this.deps.send(r, i === recs.length - 1 ? `81 e5 send to ${names.join(', ')} (${m.slots.length} item(s), ${m.info} info, ${recs.length - 1} chunk record(s))` : `81 ${r[1].toString(16)} long field`));
    this.changed();
    return null;
  }
}

/** The client's text markup ({i} … {/i}, {c:RRGGBB} … {/c}, {b} …): a plain text box shows the text without it. */
export const stripMarkup = (s: string) => s.replace(/\{\/?[a-z]+(?::[^{}]*)?\}/gi, '');
/**
 * The body to send from what the compose box holds: when the quoted block (shown without its markup) is still at the
 * end, unchanged, it goes back in with its markup, so the recipient sees the quote in italics as the stock client's.
 */
export function withQuoteMarkup(text: string, quote: { plain: string; marked: string } | null): string {
  return quote && quote.plain && text.endsWith(quote.plain) ? text.slice(0, text.length - quote.plain.length) + quote.marked : text;
}

/** A reply's or forward's subject and quoted body, as the stock compose window fills them (client.dll 0x87776e…). */
export function quote(m: M.MailMessage, me: string, kind: 'reply' | 'forward'): { to: string; subject: string; body: string } {
  const sent = new Date(m.sentTime * 1000).toUTCString();
  const prefix = kind === 'reply' ? 'RE: ' : 'FWD: ';
  const subject = m.subject.startsWith(prefix) ? m.subject : prefix + m.subject;
  const body = `\n\n{i}--------------------------------------\nFrom: ${M.handleOf(m.sender)}\nSent: ${sent}\nTo: ${me}\nSubject: ${m.subject}\n\n${m.body}{/i}`;
  return { to: kind === 'reply' ? M.handleOf(m.sender) : '', subject, body };
}
