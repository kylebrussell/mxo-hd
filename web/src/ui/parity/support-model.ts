/**
 * CS Assist, the stock client's help desk (docs/PARITY-GAPS.md #17), as client.dll 7.6005 drives it:
 *
 * Opening. The Options tab's Support item (0x620feff6), /ccr and /report call 0x6223ce60(0); /bug calls it with 1.
 * With the client's default cvars (UseCSAssist 1, UseRNT 1) Support, /ccr and /report open CCRPetition_Dialog.uia
 * instead, whose only action is "Go To Support Web Page": SOE's RightNow site, gone. The web client runs CS Assist as
 * the stock client does with UseRNT 0, the configuration whose tickets live on the game server (which mxo-hd serves).
 * Opening sends 81 b2 (the ticket list) and 81 b7 (the categories) and shows HELP_CS_Common.uia (view 0x54) at the
 * page last chosen this session (Instructions at first, 0x6298ab30); /bug goes to New Ticket with Bug checked.
 *
 * Pages (each its own layout drawn in Help_LayoutMarker):
 *  - Instructions (HELP_CS_topics.uia, 0x59): the server's support policy (81 bd → 81 be), or until it has come the
 *    client's bug-report format (0x0200018a). "Display Help" opens SOE's manual (lith.thematrixonline.net/manual) in
 *    the client's browser: gone, so it is off here.
 *  - Knowledge Base (HELP_CS_KB.uia, 0x55): Search (81 b9; "Searching knowledge base...", the button off until the
 *    answer) lists the 81 ba results (ID, title); a result's article (81 bb → 81 bc, kept once read; "Retrieving
 *    article text...", "Article is empty.", "No matching results found."). "Click here to enter a bug." opens New
 *    Ticket once the ticket list has come (0x62092190).
 *  - New Ticket (HELP_CS_new_ticket.uia, 0x56): Category and Subcategory (81 b8), Bug / Ticket, the details (4000
 *    characters; typing turns Submit on, 0x62094970). Ticket is allowed only while the ticket list is empty
 *    (0x62093c40); otherwise Bug is checked and the Ticket box explains "You have too many open tickets…". Submit
 *    asks "You are about to submit a bug report…" for a bug, sends 81 ae and goes to the Knowledge Base (0x620939e0);
 *    Cancel goes there too.
 *  - CS Tickets (HELP_CS_tickets.uia, 0x57): the 81 b3 list (ID, character, category, "%i:%.2i %i/%i/%i" modified,
 *    status 0 New … 5 Closed); the selected ticket (81 b4 → 81 b5) in Contents ("Category: %s…[%s:Your request]");
 *    Add Comment (HELP_CS_ticket_comments.uia, 0x58: Submit 81 b0 <id> <text>), Delete (81 b0 <id> Cancel), Refresh
 *    (81 b2). The buttons act on the selected ticket and are off while an answer is awaited (0x62095d40…0x62095e80).
 *  - 81 af / 81 b1 / 81 b5 / 81 ba / 81 bc with a nonzero result print that string id (or the number) as a System
 *    line (0x621b0fb0). 81 b1 opens CS Tickets again and reselects the commented ticket (0x621b13c0).
 */
import * as S from '../../net/support';

export type Page = 'topics' | 'kb' | 'newTicket' | 'tickets' | 'comments';
export const STR = {
  bugFormat: 0x0200018a, bugConfirm: 0x0200018b, tooMany: 0x0200018f, csAssist: 0x02000190,
  searching: 0x02000177, noResults: 0x02000179, retrievingArticle: 0x02000178, emptyArticle: 0x0200017a,
  retrievingTicket: 0x02000187, deleting: 0x02000188, refreshing: 0x02000189,
  requestHead: 0x02000183, commentHead: 0x02000184, csrComment: 0x02000185, yourComment: 0x02000186, unknown: 0x02000182,
  status: [0x0200017b, 0x0200017c, 0x0200017d, 0x02000181, 0x0200017f, 0x02000180],
} as const;
export const FALLBACK: Record<number, string> = {
  [STR.bugFormat]: 'Please use the following format when filing bugs as it will help us reproduce any issues that are filed.\r\n\r\nDescription: <Briefly describe what the issue is.>\r\n\r\nSteps: <List all steps to reproduce the issue or describe what was occurring at the time. Be specific.>\r\n1. <Step 1>\r\n2. <Step 2>\r\n3. <Step 3>\r\nEtc.\r\n\r\nTimes Reproduced: <How many times has it occurred or have you gotten it to occur on purpose?>\r\n\r\nNotes:\r\n<Additional information that may help us reproduce the issue.>\r\n\r\nPlease be aware that bug submissions go directly to the QA team and are not responded to by customer service. \r\n',
  [STR.bugConfirm]: 'You are about to submit a bug report. Please note that bugs are not CS issues: they will not appear in your list of open tickets and you cannot receive a response from CS personnel. If you want to submit a CS issue, select "Ticket" in the submission dialog. Do you wish to continue with your bug submission?',
  [STR.tooMany]: 'You have too many open tickets to create a new one.  You can still submit bugs, but if you want to create a new ticket you must delete an open issue or wait until it is resolved.',
  [STR.csAssist]: 'CS Assist', [STR.searching]: 'Searching knowledge base...', [STR.noResults]: 'No matching results found.',
  [STR.retrievingArticle]: 'Retrieving article text...', [STR.emptyArticle]: 'Article is empty.', [STR.retrievingTicket]: 'Retrieving ticket...',
  [STR.deleting]: 'Deleting ticket...', [STR.refreshing]: 'Refreshing tickets...',
  [STR.requestHead]: 'Category: %s\r\nSubcategory: %s\r\n\r\n[%s:Your request]\r\n', [STR.commentHead]: '\r\n[%s%s]\r\n',
  [STR.csrComment]: ':CSR Comment', [STR.yourComment]: ':Your comment', [STR.unknown]: 'Unknown',
  0x0200017b: 'New', 0x0200017c: 'Unused', 0x0200017d: 'Player', 0x02000181: 'CSR', 0x0200017f: 'Pending Closed', 0x02000180: 'Closed',
};

/** "%i:%.2i %i/%i/%i" of a time (0x62096904: hour, minute, month, day, year; local time). */
export function modifiedText(unix: number): string {
  const d = new Date(unix * 1000);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')} ${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`;
}
/** _wasctime of a time, without its newline ("Wed Jan 02 02:03:05 1980"; 0x620971f7). */
export function asctimeText(unix: number): string {
  const d = new Date(unix * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]} ${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())} ${d.getFullYear()}`;
}
/** The client's printf-style %s / %i / %d / %.2i fill, in order. */
export function fill(t: string, ...a: (string | number)[]): string { let i = 0; return t.replace(/%(?:\.\d+)?[sidu]/g, () => String(a[i++] ?? '')); }

export interface SupportDeps {
  send(b: Uint8Array, note: string): void;
  str(id: number): string | undefined;
  sys(t: string): void;
  changed(): void;
}

export interface TicketDetail { id: number; body: string; comments: S.TicketComment[]; text: string }

export class SupportModel {
  open = false;
  page: Page = 'topics';
  /** The page the tabs last chose (0x6298ab30): CS Assist reopens at it. */
  lastTab: 'topics' | 'kb' | 'tickets' = 'topics';
  // the server's caches (the support client 0x629e9d48)
  policy = '';
  categories: S.Category[] = [];
  private categoriesNext: S.Category[] = [];
  tickets: S.TicketHeader[] = [];
  private ticketsNext: S.TicketHeader[] = [];
  /** The list has come since it was last asked for (+5, 0x629e9d4d). */
  ticketsLoaded = false;
  results: { id: string; title: string }[] = [];
  private resultsNext: { id: string; title: string }[] = [];
  articles = new Map<string, { title: string; body: string }>();
  // Knowledge Base
  kbText = '';
  searching = false;
  // New Ticket
  category = -1;
  subcategory = -1;
  bug = false;
  details = '';
  submitOn = false;
  // CS Tickets
  selected: number | null = null;
  ticketText = '';
  waiting = false;
  detail: TicketDetail | null = null;
  /** Add Comment's ticket and text. */
  commentFor: number | null = null;
  comment = '';
  commentSubmitOn = true;
  /** Records sent, for checks. */
  readonly sent: string[] = [];

  constructor(private d: SupportDeps) {}

  str(id: number, ...a: (string | number)[]) { const t = this.d.str(id) ?? FALLBACK[id] ?? ''; return a.length ? fill(t, ...a) : t; }
  private send(b: Uint8Array, note: string) { this.sent.push(note); this.d.send(b, note); }
  private sendAll(bs: Uint8Array[], note: string) { bs.forEach((b, i) => this.send(b, i === bs.length - 1 ? note : `long text ${i}`)); }

  /** 0x6223ce60: Support, /ccr and /report (bug false) or /bug (bug true). */
  openAssist(bug: boolean) {
    this.ticketsLoaded = false; // 0x621b27c0 empties the cached list
    this.tickets = [];
    this.send(S.listRecord(), '81 b2 tickets');
    this.send(S.categoriesRecord(), '81 b7 categories');
    const wasOpen = this.open;
    this.open = true;
    if (!wasOpen) this.showPage(this.lastTab);
    if (bug) this.showNewTicket(true);
    this.d.changed();
  }
  close() { this.open = false; this.d.changed(); }

  /** A tab (CsCT / CsCB / CsCI): remembered for the next opening. */
  tab(t: 'topics' | 'kb' | 'tickets') { this.lastTab = t; this.showPage(t); this.d.changed(); }

  private showPage(p: Page) {
    this.page = p;
    if (p === 'topics' && !this.policy) this.send(S.policyRecord(), '81 bd policy');
    if (p === 'tickets') { this.waiting = false; this.ticketText = ''; this.reselect(); }
  }
  /** The CS Tickets view built or its list redrawn: the last selected ticket (or the first) is asked for (0x62096b9d). */
  private reselect() {
    const keep = this.tickets.find((t) => t.id === this.selected) ?? this.tickets[0];
    if (keep) this.selectTicket(keep.id); else { this.selected = null; this.ticketText = ''; }
  }

  // ---------------------------------------------------------------- Instructions
  get topicsText() { return this.policy || this.str(STR.bugFormat); }

  // ---------------------------------------------------------------- Knowledge Base
  search(q: string) {
    this.kbText = this.str(STR.searching);
    this.results = []; this.resultsNext = [];
    this.searching = true;
    this.send(S.searchRecord(q), `81 b9 "${q}"`);
    this.d.changed();
  }
  /** The article asked for (81 bc carries only its title). */
  private articleFor: string | null = null;
  readArticle(id: string) {
    const a = this.articles.get(id);
    if (a) { this.kbText = a.body || this.str(STR.emptyArticle); this.d.changed(); return; }
    this.kbText = this.str(STR.retrievingArticle);
    this.articleFor = id;
    this.send(S.articleRecord(id), `81 bb "${id}"`);
    this.d.changed();
  }
  /** "Click here to enter a bug." is there once the ticket list has come (0x62092190). */
  get createOn() { return this.ticketsLoaded; }
  createTicket() { if (this.createOn) { this.showNewTicket(false); this.d.changed(); } }

  // ---------------------------------------------------------------- New Ticket
  /** 0x620911d0: New Ticket fresh (its view is built again), Bug checked for /bug (0x620938f0). */
  showNewTicket(bug: boolean) {
    this.page = 'newTicket';
    this.bug = false;
    this.details = '';
    this.allowance();
    this.selectCategory(this.categories.length ? 0 : -1);
    this.submitOn = false;
    if (bug) this.bug = true;
  }
  /** Ticket allowed only with the list in and empty (0x62093c40); it may turn Submit on. */
  get ticketAllowed() { return this.ticketsLoaded && this.tickets.length < 1; }
  private allowance() {
    if (this.ticketAllowed) this.submitOn = true;
    else { if (this.ticketsLoaded) this.bug = true; this.submitOn = false; }
  }
  selectCategory(i: number) {
    this.category = i;
    this.subcategory = this.categories[i]?.subcategories.length ? 0 : -1;
    this.d.changed();
  }
  selectSubcategory(i: number) { this.subcategory = i; this.d.changed(); }
  setBug(bug: boolean) { if (!bug && !this.ticketAllowed) return false; this.bug = bug; this.d.changed(); return true; }
  /** Typing in the details: up to 4000 characters, and Submit comes on. */
  type(text: string) { this.details = text.slice(0, S.DETAILS_MAX); this.submitOn = true; this.d.changed(); }
  /** Submit: a bug asks first (the caller shows the box); `confirmed` sends. */
  get submitNeedsConfirm() { return this.bug; }
  submit() {
    if (!this.submitOn) return false;
    const c = this.categories[this.category], sc = c?.subcategories[this.subcategory];
    const t: S.NewTicket = { category: c?.id ?? 0, subcategory: sc?.id ?? 0, details: this.details, bug: this.bug };
    this.sendAll(S.newTicketRecords(t), `81 ae ${t.bug ? 'bug' : 'ticket'} ${t.category}/${t.subcategory}`);
    this.submitOn = false;
    this.tab('kb'); // 0x620910e0, which also becomes the remembered page
    return true;
  }
  cancelNewTicket() { this.tab('kb'); }

  // ---------------------------------------------------------------- CS Tickets
  categoryName(id: number) { return this.categories.find((c) => c.id === id)?.name ?? this.str(STR.unknown); }
  subcategoryName(cat: number, id: number) { return this.categories.find((c) => c.id === cat)?.subcategories.find((s) => s.id === id)?.name ?? this.str(STR.unknown); }
  statusName(s: number) { const id = STR.status[s]; return id ? this.str(id) : this.str(STR.unknown); }
  selectTicket(id: number) {
    this.selected = id;
    this.detail = null;
    this.ticketText = this.str(STR.retrievingTicket);
    this.waiting = true;
    this.send(S.ticketRecord(id), `81 b4 ${id}`);
    this.d.changed();
  }
  /** Add Comment on the selected ticket. */
  addComment() {
    if (this.selected == null || this.waiting) return false;
    this.commentFor = this.selected; this.comment = ''; this.commentSubmitOn = true;
    this.page = 'comments';
    this.d.changed();
    return true;
  }
  deleteTicket() {
    if (this.selected == null || this.waiting) return false;
    this.ticketText = this.str(STR.deleting);
    this.waiting = true;
    this.send(S.deleteRecord(this.selected), `81 b0 ${this.selected} delete`);
    this.d.changed();
    return true;
  }
  /** Refresh acts only with a ticket selected (0x62095e80). */
  refresh() {
    if (this.selected == null || this.waiting) return false;
    this.ticketText = this.str(STR.refreshing);
    this.waiting = true;
    this.ticketsLoaded = false;
    this.tickets = [];
    this.send(S.listRecord(), '81 b2 tickets');
    this.d.changed();
    return true;
  }
  submitComment(text: string) {
    if (this.commentFor == null || !this.commentSubmitOn || !text.trim()) return false;
    this.commentSubmitOn = false;
    this.sendAll(S.commentRecords(this.commentFor, text), `81 b0 ${this.commentFor} comment`);
    this.d.changed();
    return true;
  }
  typeComment(text: string) { this.comment = text.slice(0, S.DETAILS_MAX); }
  cancelComment() { this.tab('tickets'); }

  /** The selected ticket and its 81 b6 comments as client.dll 0x62096e80 / 0x62097152..0x620972e4 write them. */
  private format(t: S.TicketHeader | undefined, body: string, comments: readonly S.TicketComment[] = []) {
    let out = t
      ? this.str(STR.requestHead, this.categoryName(t.category), this.subcategoryName(t.category, t.subcategory), asctimeText(t.created)) + body
      : body;
    for (const c of comments) {
      const label = c.authorType === 1 ? this.str(STR.csrComment) : c.authorType === 2 ? this.str(STR.yourComment) : '';
      out += this.str(STR.commentHead, asctimeText(c.timestamp), label) + c.body + '\n';
    }
    return out;
  }

  private error(result: number) { this.d.sys(this.d.str(result >>> 0) || String(result >>> 0)); }

  onRpc(b: Uint8Array): boolean {
    const r = S.parseSupport(b);
    if (!r) return false;
    switch (r.kind) {
      case 'newTicket': if (r.result) this.error(r.result); break;
      case 'ack':
        if (r.result) { this.error(r.result); break; }
        if (this.open && (this.page === 'comments' || this.page === 'tickets')) {
          this.tab('tickets');
          if (!r.cancel && r.id) this.selectTicket(r.id);
        }
        break;
      case 'header':
        this.ticketsLoaded = true;
        if (!r.ticket) this.ticketsNext = [];
        else { this.ticketsNext = this.ticketsNext.filter((t) => t.id !== r.ticket!.id); this.ticketsNext.push(r.ticket); }
        if (!r.more) {
          this.tickets = this.ticketsNext.sort((a, b) => a.id - b.id); this.ticketsNext = [];
          if (this.page === 'tickets') { this.waiting = false; this.reselect(); }
          if (this.page === 'newTicket') this.allowance();
        }
        break;
      case 'detail': {
        if (r.result) { this.error(r.result); this.waiting = false; break; }
        const t = this.tickets.find((x) => x.id === r.id);
        this.detail = { id: r.id, body: r.body, comments: [], text: this.format(t, r.body) };
        // client.dll 0x621b2f43: when CommentCount > 0, wait for the trailing 81 b6 (HasMore == 0) before redrawing.
        if (this.selected === r.id && r.comments === 0) { this.ticketText = this.detail.text; this.waiting = false; }
        break;
      }
      case 'comment': {
        if (this.detail?.id !== r.comment.ticketId) break;
        const next = this.detail.comments.filter((c) => c.id !== r.comment.id);
        next.push(r.comment);
        next.sort((a, b) => a.id - b.id);
        this.detail.comments = next;
        const t = this.tickets.find((x) => x.id === this.detail!.id);
        this.detail.text = this.format(t, this.detail.body, this.detail.comments);
        if (!r.more && this.selected === this.detail.id) { this.ticketText = this.detail.text; this.waiting = false; }
        break;
      }
      case 'category':
        this.categoriesNext.push(r.category);
        if (!r.more) {
          this.categories = this.categoriesNext; this.categoriesNext = [];
          if (this.page === 'newTicket' && this.category < 0) this.selectCategory(this.categories.length ? 0 : -1);
        }
        break;
      case 'searchResult':
        if (r.result) { this.error(r.result); this.searching = false; break; }
        if (r.title) this.resultsNext.push({ id: r.id, title: r.title });
        if (!r.more) {
          this.results = this.resultsNext; this.resultsNext = [];
          this.searching = false;
          if (!this.results.length) this.kbText = this.str(STR.noResults);
        }
        break;
      case 'article': {
        if (r.result) { this.error(r.result); break; }
        if (this.articleFor != null) this.articles.set(this.articleFor, { title: r.title, body: r.body });
        this.articleFor = null;
        this.kbText = r.body || this.str(STR.emptyArticle);
        break;
      }
      case 'policy': if (!r.result) this.policy = r.body; break;
    }
    this.d.changed();
    return true;
  }
}
