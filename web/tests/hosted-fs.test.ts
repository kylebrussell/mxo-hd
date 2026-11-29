import { afterEach, describe, expect, it, vi } from 'vitest';
import { HostedFS, type HostedManifest } from '../src/vfs';
import { AssetStore } from '../src/assets';

/** docs/PERF.md "Hosted load": the install's browser layout (tools/host-install.ts) read through HostedFS. */
afterEach(() => vi.unstubAllGlobals());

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
    (store as any).rez = { get: () => ({ rid: 0x2a, flags: 4, type: 0, pack: 'p.pkb', offset: 0, size: 4 }) };
    await expect(store.read(0x2a)).rejects.toThrow(/host sent 3 bytes/);
  });
});
