import { afterEach, describe, expect, it, vi } from 'vitest';
import { HISTORY_CAPS, History, ProxyClient, setClientHistoryCaps, type ProxyEvent } from '../src/net/client';

// docs/PERF.md frame round 25: the proxy client's bounded history.

afterEach(() => setClientHistoryCaps(true));

class FakeSocket extends EventTarget {
  readyState = 1;
  sent: string[] = [];
  send(s: string) { this.sent.push(s); }
  close() { this.readyState = 3; }
  deliver(e: ProxyEvent) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(e) })); }
}
const client = (caps?: ConstructorParameters<typeof ProxyClient>[1]) => {
  const ws = new FakeSocket();
  return { ws, c: new ProxyClient(ws as unknown as WebSocket, caps) };
};

describe('session disconnects', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('reports a lost connection once, and stays quiet on logout', () => {
    vi.stubGlobal('WebSocket', { OPEN: 1 });
    let notices = 0;
    const { ws, c } = client();
    c.onDisconnect(() => notices++);
    ws.dispatchEvent(new Event('close'));
    ws.dispatchEvent(new Event('close'));
    expect(notices).toBe(1);
    const normal = client();
    normal.c.onDisconnect(() => notices++);
    normal.c.close();
    expect(normal.ws.sent).toEqual([JSON.stringify({ t: 'logout' })]);
    normal.ws.dispatchEvent(new Event('close'));
    expect(notices).toBe(1);
  });
});

describe('History', () => {
  it('reads like the unbounded array while under its capacity', () => {
    const h = new History<number>(8), a: number[] = [];
    for (let i = 0; i < 5; i++) { h.push(i * 10); a.push(i * 10); }
    expect(h.length).toBe(a.length);
    expect([...h]).toEqual(a);
    expect(h.slice()).toEqual(a.slice());
    for (const [s, e] of [[0, 5], [2, undefined], [-2, undefined], [1, -1], [4, 2], [9, undefined], [-9, 3]] as const) expect(h.slice(s, e), `${s},${e}`).toEqual(a.slice(s, e));
    for (const i of [0, 3, 4, 5, -1, -5, -6]) expect(h.at(i), String(i)).toBe(a.at(i));
    expect(h.find((x) => x > 15)).toBe(20);
    expect(h.some((x) => x === 40)).toBe(true);
    expect(h.filter((x) => x % 20 === 0)).toEqual([0, 20, 40]);
    expect(h.map((x) => x / 10)).toEqual([0, 1, 2, 3, 4]);
    expect(JSON.stringify(h)).toBe(JSON.stringify(a));
    expect([h.retained, h.dropped, h.first]).toEqual([5, 0, 0]);
  });

  it('keeps the newest `capacity` records with whole-sequence indexes across many wraps', () => {
    const h = new History<number>(4);
    for (let i = 0; i < 23; i++) h.push(i);
    expect([h.length, h.retained, h.dropped, h.first]).toEqual([23, 4, 19, 19]);
    expect([...h]).toEqual([19, 20, 21, 22]);
    expect(h.at(-1)).toBe(22);
    expect(h.at(-4)).toBe(19);
    expect(h.at(-5)).toBeUndefined(); // let go
    expect(h.at(18)).toBeUndefined();
    expect(h.at(19)).toBe(19);
    expect(h.at(23)).toBeUndefined(); // not yet
    expect(h.slice(0)).toEqual([19, 20, 21, 22]);
    expect(h.slice(21)).toEqual([21, 22]);
    expect(h.slice(-2)).toEqual([21, 22]);
    expect(h.slice(10, 21)).toEqual([19, 20]);
    expect(h.find((x) => x < 19)).toBeUndefined();
    // the mark-and-wait idiom: records after the mark, even once the mark itself has been let go
    const mark = h.length;
    h.push(23, 24, 25, 26, 27, 28);
    expect(h.slice(mark)).toEqual([25, 26, 27, 28]);
    expect(h.slice(h.length)).toEqual([]);
  });

  it('is an unbounded array without a finite capacity', () => {
    for (const cap of [undefined, Infinity, 0, -3, NaN]) {
      const h = new History<number>(cap);
      for (let i = 0; i < 3000; i++) h.push(i);
      expect([h.capacity, h.retained, h.dropped, h.at(0), h.at(-1)], String(cap)).toEqual([Infinity, 3000, 0, 0, 2999]);
    }
  });

  it('sees a push made while it is iterated (a listener reacting to a replayed record), as an array does', () => {
    const h = new History<number>(10);
    h.push(1, 2);
    const seen: number[] = [];
    for (const x of h) { seen.push(x); if (x === 2) h.push(3); }
    expect(seen).toEqual([1, 2, 3]);
  });
});

describe('ProxyClient history', () => {
  it('caps each stream and keeps the listener idiom (at(-1) is the event just received)', () => {
    const { ws, c } = client({ rpcs: 16, views: 8, creations: 12, problems: 4 });
    const lastRpcs: number[] = [], lastViews: number[] = [];
    c.on((e) => {
      if (e.t === 'rpc') lastRpcs.push(c.rpcs.at(-1)!.n);
      if (e.t === 'view') lastViews.push(c.views.at(-1)!.bytes[0]);
    });
    for (let i = 0; i < 60; i++) {
      ws.deliver({ t: 'view', src: 'self', hex: (i & 0xff).toString(16).padStart(2, '0') + '01' });
      ws.deliver({ t: 'rpc', src: 'self', n: i, hex: '0600' });
    }
    for (let i = 0; i < 30; i++) ws.deliver({ t: 'creation', src: 'self', view: 100 + i, goid: 1, spawn: i, name: `npc${i}`, attrs: {} });
    for (let i = 0; i < 10; i++) ws.deliver({ t: 'problem', src: 'self', text: `bad ${i}` });
    expect(lastRpcs).toEqual(Array.from({ length: 60 }, (_, i) => i));
    expect(lastViews).toEqual(Array.from({ length: 60 }, (_, i) => i));
    expect([c.rpcs.length, c.rpcs.retained, c.views.length, c.views.retained]).toEqual([60, 16, 60, 8]);
    expect([c.creations.length, c.creations.retained, c.problems.length, c.problems.retained]).toEqual([30, 12, 10, 4]);
    expect(c.creations.at(-1)!.view).toBe(129);
    expect([...c.problems]).toEqual(['self: bad 6', 'self: bad 7', 'self: bad 8', 'self: bad 9']);
  });

  it('waitFor over slice(mark) finds a record that arrives after many wraps (play.ts enterLoaded, the e2e waits)', async () => {
    const { ws, c } = client({ rpcs: 8, creations: 4 });
    for (let i = 0; i < 50; i++) ws.deliver({ t: 'rpc', src: 'self', n: i, hex: '0600' });
    const mark = c.rpcs.length;
    const waiting = c.waitFor(() => c.rpcs.slice(mark).find((r) => r.bytes[0] === 0x81), 'rpc 81', 1000);
    for (let i = 0; i < 5; i++) ws.deliver({ t: 'rpc', src: 'observer', n: 50 + i, hex: '0600' });
    ws.deliver({ t: 'rpc', src: 'self', n: 99, hex: '8107' });
    expect((await waiting).n).toBe(99);
    const cmark = c.creations.length;
    for (let i = 0; i < 3; i++) ws.deliver({ t: 'creation', src: 'self', view: 7 + i, goid: 1, spawn: 0, name: null, attrs: {} });
    ws.deliver({ t: 'creation', src: 'self', view: 2, goid: 12, spawn: 0, name: 'WebRunner', attrs: { Position: '00' } });
    expect(c.creations.slice(cmark).find((x) => x.view === 2)?.name).toBe('WebRunner');
  });

  it('a model built later replays what is still held (HudState / ItemsModel construction)', () => {
    const { ws, c } = client({ rpcs: 100 });
    for (let i = 0; i < 30; i++) ws.deliver({ t: 'rpc', src: i % 2 ? 'observer' : 'self', n: i, hex: '2e00' });
    const replayed: number[] = [];
    for (const r of c.rpcs) if (r.src === 'self') replayed.push(r.n);
    expect(replayed).toEqual(Array.from({ length: 15 }, (_, i) => i * 2));
  });

  it('uses HISTORY_CAPS on the page and nothing with &clientcap=0', () => {
    const capped = client().c;
    expect([capped.rpcs.capacity, capped.views.capacity, capped.creations.capacity, capped.problems.capacity])
      .toEqual([HISTORY_CAPS.rpcs, HISTORY_CAPS.views, HISTORY_CAPS.creations, HISTORY_CAPS.problems]);
    setClientHistoryCaps(false);
    const { ws, c } = client();
    for (let i = 0; i < HISTORY_CAPS.views + 50; i++) ws.deliver({ t: 'view', src: 'self', hex: '01' });
    expect([c.views.capacity, c.views.retained, c.views.dropped]).toEqual([Infinity, HISTORY_CAPS.views + 50, 0]);
    // &clientcaps=views:3 (?e2e=history): the rest stay at HISTORY_CAPS
    setClientHistoryCaps({ views: 3 });
    const o = client().c;
    expect([o.views.capacity, o.rpcs.capacity, o.creations.capacity]).toEqual([3, HISTORY_CAPS.rpcs, HISTORY_CAPS.creations]);
  });
});
