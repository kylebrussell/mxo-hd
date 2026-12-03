import { afterEach, describe, expect, it, vi } from 'vitest';
import { BLOCK_IDLE_MS, HttpRangeFS, getBlockIdleMs, setBlockIdleMs } from '../src/vfs';

// docs/PERF.md frame round 26: the install's read blocks are let go once idle.

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); setBlockIdleMs(BLOCK_IDLE_MS); });

const KB = 1024;
function serve(size: number) {
  const file = new Uint8Array(size).map((_, i) => (i * 7) & 255);
  const ranges: string[] = [];
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    const range = (init?.headers as Record<string, string> | undefined)?.Range;
    if (init?.method === 'HEAD') return new Response(null, { status: 200, headers: { 'content-length': String(size) } });
    const [s, e] = range!.slice(6).split('-').map(Number);
    ranges.push(range!);
    return new Response(file.slice(s, e + 1), { status: 206 });
  });
  return { file, ranges };
}

describe('HttpRangeFS block idle release', () => {
  it('keeps blocks while they are read and lets them go once idle', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    const { file, ranges } = serve(4096 * KB);
    const fs = new HttpRangeFS('/install/', 512 * KB, 64, 15000);
    const f = await fs.open('packmaps/a.pkb');
    expect([...(await f.read(10, 4))]).toEqual([...file.slice(10, 14)]);
    expect([...(await f.read(600 * KB, 4))]).toEqual([...file.slice(600 * KB, 600 * KB + 4)]);
    expect([fs.heldBlocks, ranges.length]).toEqual([2, 2]);
    // block 0 read again 10 s later: it stays; block 1 (idle 16 s) goes
    await vi.advanceTimersByTimeAsync(10000);
    await f.read(20, 4);
    expect(fs.blockStats).toMatchObject({ fetched: 2, hits: 1 });
    await vi.advanceTimersByTimeAsync(6000);
    expect(fs.heldBlocks).toBe(1);
    await vi.advanceTimersByTimeAsync(15000);
    expect(fs.heldBlocks).toBe(0);
    expect(fs.blockStats.released).toBe(2);
    // read again after the release: fetched again, correct bytes
    expect([...(await f.read(10, 4))]).toEqual([...file.slice(10, 14)]);
    expect(ranges.length).toBe(3);
  });

  it('idleMs 0 (&blockidle=0) keeps blocks until the LRU pushes them out, as before', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    serve(2048 * KB);
    setBlockIdleMs(0);
    expect(getBlockIdleMs()).toBe(0);
    const fs = new HttpRangeFS('/install/', 512 * KB, 2);
    const f = await fs.open('a.pkb');
    await f.read(0, 4); await f.read(600 * KB, 4); await f.read(1100 * KB, 4);
    await vi.advanceTimersByTimeAsync(120000);
    expect(fs.heldBlocks).toBe(2); // the LRU cap, nothing released for idleness
    expect(fs.blockStats.released).toBe(0);
  });
});
