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

/**
 * The browser end of the proxy: a WebSocket with JSON messages. Keeps everything received so waits can look back
 * (the server sends world setup RPCs before the page has asked for them).
 */
export class ProxyClient {
  readonly rpcs: Rpc[] = [];
  readonly views: { src: Source; bytes: Uint8Array; at: number }[] = [];
  readonly creations: Extract<ProxyEvent, { t: 'creation' }>[] = [];
  readonly problems: string[] = [];
  hello?: Extract<ProxyEvent, { t: 'hello' }>;
  sent = { rpcs: 0, views: 0 };
  /** Frames that weren't a proxy message (e.g. Node 20 delivering a WebSocket pong as a null message). */
  dropped = 0;
  private listeners = new Set<(e: ProxyEvent) => void>();

  private constructor(private ws: WebSocket) {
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

  static connect(url: string): Promise<ProxyClient> {
    return new Promise((ok, fail) => {
      const ws = new WebSocket(url);
      const c = new ProxyClient(ws);
      const off = c.on((e) => { if (e.t === 'hello') { off(); ok(c); } });
      ws.addEventListener('error', () => fail(new Error('proxy connection failed: ' + url)));
      ws.addEventListener('close', () => fail(new Error('proxy closed the connection')));
    });
  }

  on(f: (e: ProxyEvent) => void): () => void {
    this.listeners.add(f);
    return () => this.listeners.delete(f);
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
      const timer = setTimeout(() => { off(); fail(new Error('timed out waiting for the proxy')); }, timeoutMs);
      const off = this.on((e) => {
        if (pred(e)) { clearTimeout(timer); off(); ok(e); }
        else if (e.t === 'error' && !isStrayProxyError(e.text)) { clearTimeout(timer); off(); fail(new Error(e.text)); }
      });
    });
  }

  /** Waits until `find` returns something over what has arrived (including what arrived before the call). */
  waitFor<T>(find: () => T | undefined | null, what: string, timeoutMs = 20000): Promise<T> {
    return new Promise((ok, fail) => {
      const first = find();
      if (first != null) return ok(first);
      const timer = setTimeout(() => { off(); fail(new Error('timed out waiting for ' + what)); }, timeoutMs);
      const off = this.on(() => {
        const v = find();
        if (v != null) { clearTimeout(timer); off(); ok(v); }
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
