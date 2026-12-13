import { chatRecord, parseChat, unhex } from './protocol';

/**
 * The proxy's answer to an rpc or view message sent while no world session is open (proxy/BrowserSession.cs), e.g. the
 * HUD or an e2e sending while a select is still being refused with "already in use". It answers that message, never a
 * login, select, create or deselect.
 */
export const isStrayProxyError = (text: string) => /no world session/i.test(text);

/**
 * Whether a failed select is worth trying again (docs/SESSION.md): the server holds a character for 30 s after its
 * last UDP packet ("already in use"); a "no world session" seen after such a refusal is a stray message's answer
 * during that window, not a reason to give up.
 */
export function selectRetryable(message: string, sawInUse: boolean): boolean {
  if (/already in use/i.test(message)) return true;
  return sawInUse && isStrayProxyError(message);
}

/** Messages from the proxy (proxy/BrowserSession.cs). */
export type ProxyEvent =
  | { t: 'hello'; session: string; dev: boolean; observer: string | null; server: Record<string, unknown> }
  | { t: 'auth'; userId: number; characters: { handle: string; charId: number }[] }
  | { t: 'margin'; charId: number; sections: number[]; records?: { type: number; name: string; hex: string }[] }
  | { t: 'udp'; charId: number }
  | { t: 'rpc'; src: Source; n: number; hex: string }
  | { t: 'view'; src: Source; hex: string }
  | { t: 'creation'; src: Source; view: number; goid: number; spawn: number; name: string | null; attrs: Record<string, string> }
  | { t: 'problem'; src: Source; text: string }
  | { t: 'deselected'; charId: number }
  | { t: 'created'; charId: number; handle: string }
  | { t: 'error'; text: string };
export type Source = 'self' | 'observer';

export interface Rpc { src: Source; n: number; bytes: Uint8Array; at: number }
export interface ViewList {
  src: Source; bytes: Uint8Array; at: number;
  /** Play applied this list's parsed events to the HUD. Stale or incomplete parses leave it unset so the byte scan still runs. */
  parsed?: boolean;
  /** Non-guessed view-2 attributes from that parse (ItemsModel applies these without scanning the bytes). */
  selfAttrs?: Record<string, Uint8Array>;
}
export type Creation = Extract<ProxyEvent, { t: 'creation' }>;

/**
 * What arrived, newest last, keeping at most `capacity` records (docs/PERF.md frame round 25). `length` counts every
 * record ever pushed and indexes are positions in that whole sequence, so `mark = h.length; … h.slice(mark)` and
 * `h.at(-1)` mean what they did on the unbounded array; records older than the last `capacity` read as gone
 * (`at` → undefined, `slice` and iteration start at the oldest one kept).
 */
export class History<T> implements Iterable<T> {
  private buf: T[] = [];
  private total = 0;
  readonly capacity: number;

  constructor(capacity = Infinity) {
    this.capacity = Number.isFinite(capacity) && capacity >= 1 ? Math.floor(capacity) : Infinity;
  }

  /** Every record pushed so far (the next record's index). */
  get length() { return this.total; }
  /** Records still held. */
  get retained() { return Math.min(this.total, this.capacity); }
  /** Index of the oldest record still held. */
  get first() { return this.total - this.retained; }
  /** Records let go so far. */
  get dropped() { return this.first; }

  push(...items: T[]): number {
    for (const x of items) {
      if (this.total < this.capacity) this.buf.push(x);
      else this.buf[this.total % this.capacity] = x;
      this.total++;
    }
    return this.total;
  }

  /** The record at `i` (negative: from the newest), undefined when it was let go or doesn't exist yet. */
  at(i: number): T | undefined {
    const v = Math.trunc(i < 0 ? this.total + i : i);
    return v >= this.first && v < this.total ? this.buf[v % this.capacity] : undefined;
  }

  /** As Array.prototype.slice over the whole sequence, without the records already let go. */
  slice(start = 0, end = this.total): T[] {
    const n = this.total;
    const s = Math.max(this.first, start < 0 ? Math.max(0, n + start) : Math.min(n, start));
    const e = end < 0 ? Math.max(0, n + end) : Math.min(n, end);
    const out: T[] = [];
    for (let v = s; v < e; v++) out.push(this.buf[v % this.capacity]);
    return out;
  }

  *[Symbol.iterator](): IterableIterator<T> {
    // a push while iterating (a listener reacting to a replayed record) is seen, as on an array
    for (let v = this.first; v < this.total; v++) yield this.buf[v % this.capacity];
  }

  find<S extends T>(pred: (x: T) => x is S): S | undefined;
  find(pred: (x: T) => unknown): T | undefined;
  find(pred: (x: T) => unknown): T | undefined {
    for (const x of this) if (pred(x)) return x;
    return undefined;
  }
  some(pred: (x: T) => unknown): boolean { return this.find(pred) !== undefined; }
  filter<S extends T>(pred: (x: T) => x is S): S[];
  filter(pred: (x: T) => unknown): T[];
  filter(pred: (x: T) => unknown): T[] {
    const out: T[] = [];
    for (const x of this) if (pred(x)) out.push(x);
    return out;
  }
  map<U>(f: (x: T) => U): U[] {
    const out: U[] = [];
    for (const x of this) out.push(f(x));
    return out;
  }
  /** JSON.stringify sees the records held, as it saw the array. */
  toJSON(): T[] { return this.slice(); }
}

/**
 * How many of each the page keeps (docs/PERF.md frame round 25). Every reader takes the newest record from a listener
 * (`at(-1)`), looks back over a short wait (`mark = length; slice(mark)`, `at >= since`), or replays the history once
 * when it is built: missions at connect, the HUD state at select, items with the `.uia` view (after the first world
 * load), social at the first world load (later loads carry its model on: play.ts startSocial). A world entry is a few
 * hundred RPCs and creations, far inside these caps; views (the stream that grows fastest, ~5 lists/s at Mara) are only
 * ever read as the newest, and by missions' replay at connect.
 */
export const HISTORY_CAPS = { rpcs: 5000, views: 500, creations: 2000, problems: 500 } as const;

export type HistoryCaps = Partial<Record<keyof typeof HISTORY_CAPS, number>>;
let historyCaps: HistoryCaps = HISTORY_CAPS;
/**
 * docs/PERF.md frame round 25, for clients connected after the call: false keeps everything, as before (`&clientcap=0`,
 * the A/B); caps override some of {@link HISTORY_CAPS} (`&clientcaps=views:100,rpcs:150`, ?e2e=history).
 */
export function setClientHistoryCaps(on: boolean | HistoryCaps): void {
  historyCaps = on === true ? HISTORY_CAPS : on === false ? {} : { ...HISTORY_CAPS, ...on };
}

/**
 * The browser end of the proxy: a WebSocket with JSON messages. Keeps what was received (bounded: {@link HISTORY_CAPS})
 * so waits can look back (the server sends world setup RPCs before the page has asked for them).
 */
export class ProxyClient {
  readonly rpcs: History<Rpc>;
  readonly views: History<ViewList>;
  readonly creations: History<Creation>;
  readonly problems: History<string>;
  hello?: Extract<ProxyEvent, { t: 'hello' }>;
  sent = { rpcs: 0, views: 0 };
  /** Frames that weren't a proxy message (e.g. Node 20 delivering a WebSocket pong as a null message). */
  dropped = 0;
  private listeners = new Set<(e: ProxyEvent) => void>();
  private closeListeners = new Set<(err: Error) => void>();
  /** Reject callbacks for `next` / `waitFor` still in flight. */
  private pending = new Set<(err: Error) => void>();
  /** Set by the first socket error or close after hello. */
  private closed?: Error;

  /** `caps`: tests; otherwise {@link setClientHistoryCaps}'s (by default {@link HISTORY_CAPS}). */
  constructor(private ws: WebSocket, caps: HistoryCaps = historyCaps) {
    this.rpcs = new History(caps.rpcs);
    this.views = new History(caps.views);
    this.creations = new History(caps.creations);
    this.problems = new History(caps.problems);
    ws.addEventListener('message', (m) => {
      const e = parseProxyMessage(m.data);
      if (!e) { this.dropped++; return; }
      const at = performance.now();
      if (e.t === 'hello') this.hello = e;
      else if (e.t === 'rpc') this.rpcs.push({ src: e.src, n: e.n, bytes: unhex(e.hex), at });
      else if (e.t === 'view') this.views.push({ src: e.src, bytes: unhex(e.hex), at });
      else if (e.t === 'creation') this.creations.push(e);
      else if (e.t === 'problem') this.problems.push(`${e.src}: ${e.text}`);
      for (const l of this.listeners) l(e);
    });
  }

  /**
   * Resolves once the proxy's hello arrives. If `timeoutMs` passes first the socket is closed and this rejects;
   * an error or close before hello rejects too, and only once. After hello, error and close do not touch this
   * promise: they fail in-flight waits and `onClose` once.
   */
  static connect(url: string, timeoutMs = 15000): Promise<ProxyClient> {
    return new Promise((ok, fail) => {
      const ws = new WebSocket(url);
      const c = new ProxyClient(ws);
      let settled = false;
      let opened = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        ws.close();
        fail(new Error('timed out waiting for the proxy'));
      }, timeoutMs);
      const off = c.on((e) => {
        if (e.t !== 'hello' || settled) return;
        settled = true;
        opened = true;
        clearTimeout(timer);
        off();
        ok(c);
      });
      const lost = (err: Error) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          fail(err);
        } else if (opened) c.failClosed(err);
      };
      ws.addEventListener('error', () => lost(new Error('proxy connection failed: ' + url)));
      ws.addEventListener('close', () => lost(new Error('proxy closed the connection')));
    });
  }

  on(f: (e: ProxyEvent) => void): () => void {
    this.listeners.add(f);
    return () => this.listeners.delete(f);
  }

  /** Fires once if the socket errors or closes after hello (not when `connect` itself rejects). Returns an unsubscribe. */
  onClose(f: (err: Error) => void): () => void {
    this.closeListeners.add(f);
    return () => this.closeListeners.delete(f);
  }

  /** First socket error or close after hello: reject waits still in flight, then `onClose`. Later events do nothing. */
  private failClosed(err: Error) {
    if (this.closed) return;
    this.closed = err;
    const waiting = [...this.pending];
    this.pending.clear();
    for (const reject of waiting) reject(err);
    for (const l of [...this.closeListeners]) l(err);
  }

  get open() { return this.ws.readyState === WebSocket.OPEN; }
  private send(m: object) { this.ws.send(JSON.stringify(m)); }

  /**
   * Resolves with the first event the predicate accepts (or rejects on a proxy error). Errors that answer a stray rpc
   * or view message sent while no world session is open (isStrayProxyError) are not the waited-for request's answer
   * and are skipped: they used to fail a select that was still running on the proxy.
   */
  next<T extends ProxyEvent>(pred: (e: ProxyEvent) => e is T, timeoutMs = 20000): Promise<T> {
    return new Promise((ok, fail) => {
      if (this.closed) return fail(this.closed);
      let done = false;
      const end = (fn: () => void) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.pending.delete(reject);
        off();
        fn();
      };
      const reject = (err: Error) => end(() => fail(err));
      this.pending.add(reject);
      const timer = setTimeout(() => end(() => fail(new Error('timed out waiting for the proxy'))), timeoutMs);
      const off = this.on((e) => {
        if (pred(e)) end(() => ok(e));
        else if (e.t === 'error' && !isStrayProxyError(e.text)) end(() => fail(new Error(e.text)));
      });
    });
  }

  /** Waits until `find` returns something over what has arrived (including what arrived before the call). */
  waitFor<T>(find: () => T | undefined | null, what: string, timeoutMs = 20000): Promise<T> {
    return new Promise((ok, fail) => {
      if (this.closed) return fail(this.closed);
      const first = find();
      if (first != null) return ok(first);
      let done = false;
      const end = (fn: () => void) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.pending.delete(reject);
        off();
        fn();
      };
      const reject = (err: Error) => end(() => fail(err));
      this.pending.add(reject);
      const timer = setTimeout(() => end(() => fail(new Error('timed out waiting for ' + what))), timeoutMs);
      const off = this.on(() => {
        const v = find();
        if (v != null) end(() => ok(v));
      });
    });
  }

  async login(user: string, pass: string) {
    this.send({ t: 'login', user, pass });
    return this.next((e): e is Extract<ProxyEvent, { t: 'auth' }> => e.t === 'auth');
  }

  async select(charId: number) {
    this.send({ t: 'select', charId });
    await this.next((e): e is Extract<ProxyEvent, { t: 'margin' }> => e.t === 'margin', 30000);
    return this.next((e): e is Extract<ProxyEvent, { t: 'udp' }> => e.t === 'udp', 30000);
  }

  /** Back to character select: the proxy closes this character's world and margin sessions; the login stays. */
  async deselect() {
    this.send({ t: 'deselect' });
    return this.next((e): e is Extract<ProxyEvent, { t: 'deselected' }> => e.t === 'deselected', 10000);
  }

  /**
   * Margin character creation (proxy: 0a reserve, 0c create, then into the world on the same margin, as select does).
   * `appearance`: the sixteen u32 appearance fields of the 0c body (omitted: HeadlessClient's male defaults).
   */
  async create(c: { handle: string; first: string; last: string; background: string; trait: number; appearance?: number[] }) {
    this.send({ t: 'create', ...c });
    const created = await this.next((e): e is Extract<ProxyEvent, { t: 'created' }> => e.t === 'created', 30000);
    await this.next((e): e is Extract<ProxyEvent, { t: 'margin' }> => e.t === 'margin', 30000);
    await this.next((e): e is Extract<ProxyEvent, { t: 'udp' }> => e.t === 'udp', 30000);
    return created;
  }

  rpc(bytes: Uint8Array | string) {
    this.send({ t: 'rpc', hex: typeof bytes === 'string' ? bytes : hexOf(bytes) });
    this.sent.rpcs++;
  }
  view(bytes: Uint8Array) {
    this.send({ t: 'view', hex: hexOf(bytes) });
    this.sent.views++;
  }
  chat(text: string) { this.rpc(chatRecord(text)); }

  /** System/chat lines received from the server for this player, oldest first. */
  chatLines(since = 0) {
    return this.rpcs.filter((r) => r.src === 'self' && r.at >= since).map((r) => ({ at: r.at, msg: parseChat(r.bytes) })).filter((c) => c.msg);
  }

  close() { if (this.open) this.send({ t: 'logout' }); this.ws.close(); }
}

/**
 * One WebSocket message as a proxy event, or null when it isn't one: a non-string payload (Node 20's WebSocket hands
 * a control-frame Pong over as `data === null`), unparsable JSON, or JSON that isn't an object with a string `t`.
 */
export function parseProxyMessage(data: unknown): ProxyEvent | null {
  if (typeof data !== 'string') return null;
  let v: unknown;
  try { v = JSON.parse(data); } catch { return null; }
  return v && typeof v === 'object' && typeof (v as { t?: unknown }).t === 'string' ? v as ProxyEvent : null;
}

const hexOf = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
