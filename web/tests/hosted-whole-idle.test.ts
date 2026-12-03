import { afterEach, describe, expect, it, vi } from 'vitest';
import { BLOCK_IDLE_MS, HostedFS, setBlockIdleMs } from '../src/vfs';

// docs/PERF.md frame round 28: a hosted whole file is let go once nobody has read it for the idle time.

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); setBlockIdleMs(BLOCK_IDLE_MS); });

function host() {
  const whole = new Uint8Array(1000).map((_, i) => i & 255);
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url);
    if (url.endsWith('files.json')) return new Response(JSON.stringify({ version: 1, files: { 'resource/a.metr': 1000 }, whole: ['resource/a.metr'], extents: [], records: false }));
    if (url.endsWith('files/resource/a.metr')) return new Response(whole);
    return new Response(null, { status: 404 });
  });
  return { whole, asked };
}
const fake = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });

describe('HostedFS whole-file idle release', () => {
  it('keeps a whole file while it is read, lets it go once idle, fetches it again on a later read', async () => {
    fake();
    const { whole, asked } = host();
    const fs = await HostedFS.open('https://cdn.test/install/', 'https://cdn.test/hosted');
    const f = await fs.open('resource/a.metr');
    expect([...(await f.read(10, 3))]).toEqual([...whole.slice(10, 13)]);
    await vi.advanceTimersByTimeAsync(10000);
    expect([...(await f.read(20, 3))]).toEqual([...whole.slice(20, 23)]);
    expect(fs.wholeStats()).toMatchObject({ fetched: 1, hits: 1, held: 1, heldBytes: 1000 });
    await vi.advanceTimersByTimeAsync(20000);
    expect(fs.wholeStats()).toMatchObject({ released: 1, held: 0, heldBytes: 0 });
    expect([...(await f.read(30, 3))]).toEqual([...whole.slice(30, 33)]);
    expect(asked.filter((u) => u.endsWith('a.metr'))).toHaveLength(2);
  });

  it('idle 0 (&blockidle=0) keeps whole files for the session, as before', async () => {
    fake();
    setBlockIdleMs(0);
    const { asked } = host();
    const fs = await HostedFS.open('https://cdn.test/install/', 'https://cdn.test/hosted');
    const f = await fs.open('resource/a.metr');
    await f.read(0, 4);
    await vi.advanceTimersByTimeAsync(600000);
    await f.read(5, 4);
    expect(fs.wholeStats()).toMatchObject({ fetched: 1, held: 1, released: 0 });
    expect(asked.filter((u) => u.endsWith('a.metr'))).toHaveLength(1);
  });
});
