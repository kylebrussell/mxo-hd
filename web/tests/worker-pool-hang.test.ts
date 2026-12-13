import { afterEach, describe, expect, it, vi } from 'vitest';
import { CancelledError, WorkerPool } from '../src/workers/pool';

/** Stands in for the asset worker: init replies, jobs wait until the test says so. */
class FakeWorker {
  static made: FakeWorker[] = [];
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: { message?: string }) => void) | null = null;
  onmessageerror: ((e: { data?: unknown }) => void) | null = null;
  sent: { id: number; init?: unknown; job?: { type: string; rid: number } }[] = [];
  terminated = false;

  constructor(_url: string | URL, _opts?: { type?: string; name?: string }) {
    FakeWorker.made.push(this);
  }

  postMessage(data: { id: number; init?: unknown; job?: { type: string; rid: number } }) {
    this.sent.push(data);
    if (data.init) this.onmessage?.({ data: { id: data.id, ok: true } });
  }

  terminate() { this.terminated = true; }
}

const INIT = { source: { kind: 'http' as const, base: 'http://x/' }, supportsBC: false, cache: false };

function postedJobs() {
  return FakeWorker.made.flatMap((w) => w.sent.filter((m) => m.job).map((m) => m.job));
}

async function makePool() {
  FakeWorker.made = [];
  vi.stubGlobal('Worker', FakeWorker);
  return WorkerPool.create(INIT, 1, 4);
}

afterEach(() => {
  FakeWorker.made = [];
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('WorkerPool hang', () => {
  it('rejects an urgent job when its worker errors so a quieter job can start', async () => {
    const pool = await makePool();
    try {
      pool.urgentBelow = 1600;
      const urgent = pool.submit('urgent', { type: 'uiArt', rid: 1 }, 100);
      const failed = urgent.then(() => { throw new Error('resolved'); }, (e: unknown) => e);
      const quiet = pool.submit('ui', { type: 'uiArt', rid: 2 }, 1700);
      void quiet.catch(() => {});
      expect(postedJobs()).toEqual([{ type: 'uiArt', rid: 1 }]);
      FakeWorker.made[0].onerror?.({ message: 'crashed' });
      expect(await failed).toMatchObject({ message: 'crashed' });
      expect(postedJobs()).toEqual([{ type: 'uiArt', rid: 1 }, { type: 'uiArt', rid: 2 }]);
    } finally { pool.dispose(); }
  });

  it('rejects an urgent job when it times out so a quieter job can start', async () => {
    vi.useFakeTimers();
    const pool = await makePool();
    try {
      pool.urgentBelow = 1600;
      const urgent = pool.submit('urgent', { type: 'uiArt', rid: 1 }, 100);
      const failed = urgent.then(() => { throw new Error('resolved'); }, (e: unknown) => e);
      const quiet = pool.submit('ui', { type: 'uiArt', rid: 2 }, 1700);
      void quiet.catch(() => {});
      expect(postedJobs()).toEqual([{ type: 'uiArt', rid: 1 }]);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(await failed).toMatchObject({ message: 'worker timed out' });
      expect(postedJobs()).toEqual([{ type: 'uiArt', rid: 1 }, { type: 'uiArt', rid: 2 }]);
    } finally {
      pool.dispose();
      vi.useRealTimers();
    }
  });

  it('replaces a worker that errors after create', async () => {
    const pool = await makePool();
    try {
      expect(FakeWorker.made).toHaveLength(1);
      FakeWorker.made[0].onerror?.({ message: 'crashed' });
      expect(FakeWorker.made).toHaveLength(2);
      expect(pool.size).toBe(1);
    } finally { pool.dispose(); }
  });

  it('dispose rejects an in-flight job with CancelledError', async () => {
    const pool = await makePool();
    const job = pool.submit('urgent', { type: 'uiArt', rid: 1 }, 100);
    const failed = job.then(() => { throw new Error('resolved'); }, (e: unknown) => e);
    expect(postedJobs()).toEqual([{ type: 'uiArt', rid: 1 }]);
    pool.dispose();
    expect(await failed).toBeInstanceOf(CancelledError);
    pool.dispose();
  });
});
