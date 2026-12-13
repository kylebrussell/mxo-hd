import { afterEach, describe, expect, it, vi } from 'vitest';
import { HostedFS, type HostedManifest } from '../src/vfs';
import { AssetStore } from '../src/assets';
import { assetHealth, resetAssetHealth } from '../src/platform/asset-health';

/** docs/PERF.md "Hosted load": the install's browser layout (tools/host-install.ts) read through HostedFS. */
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); resetAssetHealth(); });

function host(files: Record<string, Uint8Array>, manifest: Partial<HostedManifest>) {
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    asked.push(`${init?.method ?? 'GET'} ${url}${(init?.headers as Record<string, string> | undefined)?.Range ? ' ' + (init!.headers as Record<string, string>).Range : ''}`);
    const path = url.replace('https://cdn.test/', '');
    if (path === 'hosted/files.json') return new Response(JSON.stringify({ version: 1, files: {}, whole: [], extents: [], records: false, ...manifest }));
    const range = (init?.headers as Record<string, string> | undefined)?.Range;
    const b = files[path];
    if (!b) return new Response(null, { status: 404 });
    if (range) { const [s, e] = range.slice(6).split('-').map(Number); return new Response(b.slice(s, e + 1), { status: 206 }); }
    return new Response(b);
  });
  return asked;
}

describe('HostedFS', () => {
  it('opens files with no request, reads loose files whole once, packs by range', async () => {
    const pack = new Uint8Array(1 << 20).map((_, i) => i & 255);
    const asked = host({ 'hosted/files/resource/a.metr': new Uint8Array([1, 2, 3, 4]), 'install/packmaps/p.pkb': pack },
      { files: { 'resource/a.metr': 4, 'packmaps/p.pkb': pack.length }, whole: ['resource/a.metr'] });
    const fs = await HostedFS.open('https://cdn.test/install/', 'https://cdn.test/hosted');
    const a = await fs.open('Resource/A.metr');
    expect(a.size).toBe(4);
    expect([...(await a.read(1, 2))]).toEqual([2, 3]);
    expect([...(await a.read(0, 4))]).toEqual([1, 2, 3, 4]);
    const p = await fs.open('packmaps/p.pkb');
    expect([...(await p.read(600000, 3))]).toEqual([...pack.slice(600000, 600003)]);
    expect(asked.filter((x) => x.startsWith('HEAD'))).toEqual([]);
    expect(asked.filter((x) => x.includes('a.metr'))).toHaveLength(1);
    await expect(fs.open('missing.txt')).rejects.toThrow(/not found/);
  });

  it('serves reads inside an extent from its whole file', async () => {
    const asked = host({ 'hosted/extent/x.bin': new Uint8Array([7, 8, 9, 10]) },
      { files: { 'packmaps/g.pkb': 1000 }, extents: [{ path: 'packmaps/g.pkb', start: 100, end: 104, file: 'extent/x.bin' }] });
    const fs = await HostedFS.open('https://cdn.test/install/', 'https://cdn.test/hosted/');
    const g = await fs.open('packmaps/g.pkb');
    expect([...(await g.read(101, 2))]).toEqual([8, 9]);
    expect(asked.some((x) => x.includes('install/packmaps/g.pkb'))).toBe(false);
  });

  it('reads rezmap records from rec/<rid> and checks their size', async () => {
    host({ 'hosted/rec/0000002a': new Uint8Array([5, 6, 7]) }, { files: {}, records: true });
    const fs = await HostedFS.open('https://cdn.test/install/', 'https://cdn.test/hosted/');
    // a store over a fake rezmap with one packed record of 3 bytes
    const store = Object.create(AssetStore.prototype) as AssetStore;
    Object.assign(store, { fs, rez: { get: (rid: number) => (rid === 0x2a ? { rid, flags: 4, type: 0, pack: 'p.pkb', offset: 0, size: 3 } : undefined) }, packs: new Map(), bytesRead: 0, reads: 0 });
    expect([...(await store.read(0x2a))]).toEqual([5, 6, 7]);
    // the wrong size: a fallback to the pack, which this install doesn't have either: failed, and thrown
    (store as any).rez = { get: () => ({ rid: 0x2a, flags: 4, type: 0, pack: 'p.pkb', offset: 0, size: 4 }) };
    await expect(store.read(0x2a)).rejects.toThrow(/not found/);
    expect(assetHealth.fallbacks.map((e) => e.file)).toEqual(['rec/0000002a']);
    expect(assetHealth.failures).toHaveLength(1);
  });

  it('falls back to the raw install when a hosted record, loose file or extent is missing, reported once each', async () => {
    const pack = new Uint8Array(4096).map((_, i) => (i * 7) & 255);
    const metr = new Uint8Array([1, 2, 3, 4, 5]);
    const gob = new Uint8Array(1000).map((_, i) => i & 255);
    // nothing under hosted/ but the manifest: every hosted file is "missing"
    const asked = host({ 'install/packmaps/p.pkb': pack, 'install/resource/a.metr': metr, 'install/packmaps/g.pkb': gob },
      { files: { 'packmaps/p.pkb': pack.length, 'resource/a.metr': metr.length, 'packmaps/g.pkb': gob.length }, whole: ['resource/a.metr'],
        extents: [{ path: 'packmaps/g.pkb', start: 100, end: 200, file: 'extent/x.bin' }], records: true });
    const fs = await HostedFS.open('https://cdn.test/install/', 'https://cdn.test/hosted/');
    const store = Object.create(AssetStore.prototype) as AssetStore;
    Object.assign(store, { fs, rez: { get: (rid: number) => (rid === 0x2a ? { rid, flags: 4, type: 0, pack: 'p.pkb', offset: 1000, size: 16 } : undefined) }, packs: new Map(), bytesRead: 0, reads: 0 });
    expect([...(await store.read(0x2a))]).toEqual([...pack.slice(1000, 1016)]);
    expect([...(await store.read(0x2a))]).toEqual([...pack.slice(1000, 1016)]);
    const a = await fs.open('resource/a.metr');
    expect([...(await a.read(1, 3))]).toEqual([2, 3, 4]);
    expect([...(await a.read(0, 5))]).toEqual([1, 2, 3, 4, 5]);
    const g = await fs.open('packmaps/g.pkb');
    expect([...(await g.read(150, 4))]).toEqual([150, 151, 152, 153]);
    expect(assetHealth.fallbacks.map((e) => e.file).sort()).toEqual(['extent/x.bin', 'files/resource/a.metr', 'rec/0000002a']);
    expect(assetHealth.failures).toEqual([]);
    // the missing whole file was asked for once, not per read
    expect(asked.filter((x) => x === 'GET https://cdn.test/hosted/files/resource/a.metr')).toHaveLength(1);
  });

  it('reports a failure (for the player) when neither the host nor the raw install has the bytes', async () => {
    host({}, { files: { 'resource/a.metr': 5 }, whole: ['resource/a.metr'] });
    const fs = await HostedFS.open('https://cdn.test/install/', 'https://cdn.test/hosted/');
    const a = await fs.open('resource/a.metr');
    await expect(a.read(0, 5)).rejects.toThrow();
    expect(assetHealth.fallbacks).toHaveLength(1);
    expect(assetHealth.failures.map((e) => e.file)).toEqual(['resource/a.metr']);
  });

  it('fetches a whole file again after a 500 and then returns the hosted bytes', async () => {
    const hosted = new Uint8Array([9, 8, 7, 6]);
    const raw = new Uint8Array([1, 2, 3, 4]);
    const asked: string[] = [];
    let tries = 0;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      asked.push(`${init?.method ?? 'GET'} ${url}${(init?.headers as Record<string, string> | undefined)?.Range ? ' ' + (init!.headers as Record<string, string>).Range : ''}`);
      const path = url.replace('https://cdn.test/', '');
      if (path === 'hosted/files.json') return new Response(JSON.stringify({ version: 1, files: { 'resource/a.metr': 4 }, whole: ['resource/a.metr'], extents: [], records: false }));
      if (path === 'hosted/files/resource/a.metr') {
        tries++;
        if (tries === 1) return new Response(null, { status: 500 });
        return new Response(hosted);
      }
      const range = (init?.headers as Record<string, string> | undefined)?.Range;
      if (path === 'install/resource/a.metr' && range) {
        const [s, e] = range.slice(6).split('-').map(Number);
        return new Response(raw.slice(s, e + 1), { status: 206 });
      }
      return new Response(null, { status: 404 });
    });
    const fs = await HostedFS.open('https://cdn.test/install/', 'https://cdn.test/hosted/');
    const a = await fs.open('resource/a.metr');
    expect([...(await a.read(0, 4))]).toEqual([1, 2, 3, 4]);
    expect([...(await a.read(0, 4))]).toEqual([9, 8, 7, 6]);
    expect(asked.filter((x) => x === 'GET https://cdn.test/hosted/files/resource/a.metr')).toHaveLength(2);
  });

  it('does not reuse a whole-file fetch that timed out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    const asked: string[] = [];
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      const path = url.replace('https://cdn.test/', '');
      if (path === 'hosted/files.json') {
        return Promise.resolve(new Response(JSON.stringify({ version: 1, files: { 'resource/a.metr': 4 }, whole: ['resource/a.metr'], extents: [], records: false })));
      }
      if (path === 'hosted/files/resource/a.metr') {
        asked.push(`GET ${url}`);
        const signal = init?.signal;
        return new Promise((_resolve, reject) => {
          if (!signal) { reject(new Error('missing abort signal')); return; }
          const abort = () => reject(new Error('aborted'));
          if (signal.aborted) abort();
          else signal.addEventListener('abort', abort, { once: true });
        });
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    const fs = await HostedFS.open('https://cdn.test/install/', 'https://cdn.test/hosted/');
    const a = await fs.open('resource/a.metr');
    // Attach before advancing: the abort rejects during the timer flush, and a later catch is an unhandled rejection.
    const first = a.read(0, 4);
    const firstFailed = expect(first).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(120_000);
    await firstFailed;
    expect(asked).toHaveLength(1);
    const second = a.read(0, 4);
    expect(asked).toHaveLength(2);
    const secondFailed = expect(second).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(120_000);
    await secondFailed;
  });
});
