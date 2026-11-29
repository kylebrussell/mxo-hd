import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProxyClient, isStrayProxyError, selectRetryable } from '../src/net/client';

/** A WebSocket stand-in: the test plays the proxy by calling deliver(). */
class FakeSocket extends EventTarget {
  static last: FakeSocket;
  readyState = 1;
  sent: any[] = [];
  constructor(readonly url: string) { super(); FakeSocket.last = this; queueMicrotask(() => this.deliver({ t: 'hello', session: 's', dev: true, observer: null, server: {} })); }
  send(s: string) { this.sent.push(JSON.parse(s)); }
  close() {}
  deliver(m: object) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(m) })); }
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('character select retry (docs/SESSION.md)', () => {
  it('classifies refusals', () => {
    expect(selectRetryable('Character 4101 is already in use', false)).toBe(true);
    expect(selectRetryable('no world session', true)).toBe(true);
    // Without an in-use refusal first, "no world session" is a real error.
    expect(selectRetryable('no world session', false)).toBe(false);
    expect(selectRetryable('not one of this account\'s characters', true)).toBe(false);
    expect(isStrayProxyError('no world session')).toBe(true);
  });

  it('a stray rpc\'s "no world session" does not fail a select still running on the proxy', async () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    const c = await ProxyClient.connect('ws://test/ws');
    const ws = FakeSocket.last;
    const p = c.select(4101);
    expect(ws.sent.at(-1)).toEqual({ t: 'select', charId: 4101 });
    ws.deliver({ t: 'error', text: 'no world session' }); // the answer to an rpc the HUD sent meanwhile
    ws.deliver({ t: 'margin', charId: 4101, sections: [] });
    await new Promise((r) => setTimeout(r, 0)); // select() now waits for the udp
    ws.deliver({ t: 'error', text: 'no world session' });
    ws.deliver({ t: 'udp', charId: 4101 });
    await expect(p).resolves.toMatchObject({ t: 'udp', charId: 4101 });
  });

  it('the select\'s own refusal still rejects', async () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    const c = await ProxyClient.connect('ws://test/ws');
    const p = c.select(4101);
    FakeSocket.last.deliver({ t: 'error', text: 'Character 4101 is already in use' });
    await expect(p).rejects.toThrow(/already in use/);
  });
});
