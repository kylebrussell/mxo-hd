import { describe, expect, it } from 'vitest';
import { MissionState, type MissionEvent } from '../src/game/missions';
import { parseToggleView, togglesSkipTutorial, SKIP_TUTORIAL } from '../src/net/mission';
import type { ProxyClient, ProxyEvent } from '../src/net/client';

function fakeClient() {
  const listeners = new Set<(e: ProxyEvent) => void>();
  const c = {
    rpcs: [] as { src: 'self'; n: number; bytes: Uint8Array; at: number }[], views: [] as unknown[], creations: [] as unknown[], sent: [] as string[], open: true,
    on(f: (e: ProxyEvent) => void) { listeners.add(f); return () => listeners.delete(f); },
    rpc(b: Uint8Array) { c.sent.push(Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ')); },
    server(b: Uint8Array) { c.rpcs.push({ src: 'self', n: 0, bytes: b, at: performance.now() }); for (const l of listeners) l({ t: 'rpc', src: 'self', n: 0, hex: '' }); },
  };
  return c;
}
const toggle = (view: number, show: number) => new Uint8Array([0x81, 0x02, view & 0xff, view >> 8, show]);
const loadWorld = () => new Uint8Array([0x06, 0, 0, 0, 0]);

describe('81 02 and the chat window\'s Skip Tutorial button (client.dll 0x62021e40)', () => {
  it('reads 81 02 <view u16> <show u8> (retail 81 02 0e 00 01)', () => {
    expect(parseToggleView(toggle(0x0e, 1))).toEqual({ view: 0x0e, show: true });
    expect(parseToggleView(toggle(0x27, 0))).toEqual({ view: 0x27, show: false });
    expect(parseToggleView(new Uint8Array([0x81, 0x02, 0x0e]))).toBeNull();
    expect(parseToggleView(new Uint8Array([0x81, 0x45, 0, 0, 1]))).toBeNull();
  });

  it('shows Skip for every view but 0x1d..0x22, whatever the show byte', () => {
    expect([0x01, 0x0e, 0x1c, 0x23, 0x27].every(togglesSkipTutorial)).toBe(true);
    expect([0x1d, 0x1f, 0x22].some(togglesSkipTutorial)).toBe(false);
  });

  it('uses the stock strings: Skip Tutorial, and the Leave the Tutorial? question', () => {
    expect(SKIP_TUTORIAL).toEqual({ button: 0x7a0002c0, help: 0x7a0002c1, title: 0x80000005, text: 0x80000006 });
  });

  it('raises Skip on the first 81 02, keeps it until a world load, and Yes sends 80 a6 then 80 fc 01', () => {
    const c = fakeClient();
    const s = new MissionState(c as unknown as ProxyClient);
    const seen: boolean[] = [];
    s.on((e: MissionEvent) => { if (e.t === 'tutorialSkip') seen.push(e.shown); });
    c.server(toggle(0x1d, 1));
    expect(s.tutorialSkip).toBe(false);
    c.server(toggle(0x0e, 0));
    expect(s.tutorialSkip).toBe(true);
    c.server(toggle(0x15, 1));
    expect(seen).toEqual([true]);
    s.skipTutorial();
    expect(c.sent.slice(-2)).toEqual(['80 a6', '80 fc 01']);
    c.server(loadWorld());
    expect(s.tutorialSkip).toBe(false);
    expect(seen).toEqual([true, false]);
  });

  it('rebuilds the same state from records received before it was made', () => {
    const c = fakeClient();
    c.server(toggle(0x0e, 1));
    expect(new MissionState(c as unknown as ProxyClient).tutorialSkip).toBe(true);
    c.server(loadWorld());
    expect(new MissionState(c as unknown as ProxyClient).tutorialSkip).toBe(false);
  });
});
