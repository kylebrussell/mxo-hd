import { afterEach, describe, expect, it, vi } from 'vitest';
import { DerivedCache, bundleCacheKey, derivedDirName, type DerivedStore } from '../src/cache/opfs';
import { createHandler } from '../src/workers/handler';
import { MemoryFS } from '../src/vfs';
import { encodeBundle, encodeTexture, type SectorBundle } from '../src/world/bundle';
import { DEFAULT_TIERS, tierParams } from '../src/world/sector-build';

/** docs/PERF.md "Hosted load": prebuilt derived data read from a host, and workers that only open the install to build. */
const bundle = (sector: number): SectorBundle => ({
  sector, layer: 'ext', tier: 0, batches: [], styles: [], min: [0, 0, 0], max: [1, 1, 1], stats: { buildMs: 1 } as SectorBundle['stats'],
  vertices: new Float32Array([1, 2, 3]), indices: new Uint32Array([0, 1, 2]), lmVertices: new Float32Array(0), lmIndices: new Uint32Array(0),
});

class MapStore implements DerivedStore {
  m = new Map<string, Uint8Array>();
  async get(k: string) { return this.m.get(k)?.slice() ?? null; }
  async put(k: string, b: Uint8Array) { this.m.set(k, b); }
}

afterEach(() => vi.unstubAllGlobals());

describe('hosted derived data', () => {
  it('reads only the keys the host lists, from <base><version-install>/', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url);
      if (url.endsWith('/index.json')) return new Response(JSON.stringify({ keys: ['a-1-ext0'] }));
      if (url.endsWith('/a-1-ext0.bin')) return new Response(new Uint8Array([7, 8, 9]));
      return new Response(null, { status: 404 });
    });
    const c = await DerivedCache.open('k1', 'https://cdn.test/derived');
    expect(c).not.toBeNull();
    expect([...(await c!.get('a-1-ext0'))!]).toEqual([7, 8, 9]);
    expect(await c!.get('not-there')).toBeNull();
    expect(asked).toEqual([`https://cdn.test/derived/${derivedDirName('k1')}/index.json`, `https://cdn.test/derived/${derivedDirName('k1')}/a-1-ext0.bin`]);
  });

  it('writes through with a writable stream, not the worker-blocking sync handle', async () => {
    const used: string[] = [];
    const files = new Map<string, Uint8Array>();
    const handle = (name: string) => ({
      async getFile() { const b = files.get(name); if (!b) throw new Error('missing'); return new Blob([b]); },
      async createWritable() { used.push('writable ' + name); let got = new Uint8Array(0); return { async write(b: Uint8Array) { got = b.slice(); }, async close() { files.set(name, got); } }; },
      async createSyncAccessHandle() { used.push('sync ' + name); throw new Error('must not block the worker'); },
    });
    const dir = { async getDirectoryHandle() { return dir; }, async getFileHandle(name: string, o?: { create?: boolean }) { if (!o?.create && !files.has(name)) throw new Error('missing'); return handle(name); } };
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => dir } });
    vi.stubGlobal('WorkerGlobalScope', class {}); // as in the asset worker
    vi.stubGlobal('fetch', async (url: string) => url.endsWith('/index.json') ? new Response(JSON.stringify({ keys: ['tex-1-bc'] })) : new Response(new Uint8Array([4, 5, 6])));
    const c = (await DerivedCache.open('k1', 'https://cdn.test/derived'))!;
    expect([...(await c.get('tex-1-bc'))!]).toEqual([4, 5, 6]);
    await vi.waitFor(() => expect(c.writes).toBe(1));
    expect(used).toEqual(['writable tex-1-bc.bin']);
    expect([...(await c.get('tex-1-bc'))!]).toEqual([4, 5, 6]); // from OPFS now
  });

  it('is null without OPFS and without a host', async () => {
    expect(await DerivedCache.open('k1')).toBeNull();
  });

  it('serves cached jobs without opening the install when lazy', async () => {
    const store = new MapStore();
    const metr = 'resource/worlds/x.metr';
    const params = tierParams({ near: 6000, lodBias: 1 });
    store.m.set(bundleCacheKey(metr, 3, 'ext', 0, params[0]), encodeBundle(bundle(3)));
    store.m.set('tex-2a-bc', encodeTexture({ key: 0x2a, width: 4, height: 4, format: 'rgba8unorm', bytes: 64, mips: [{ data: new Uint8Array(64), bytesPerRow: 16, rowsPerImage: 4, width: 4, height: 4 }] }));
    // an empty install: opening it (rezmap.ltb) would throw
    const h = await createHandler({ fs: new MemoryFS(), supportsBC: true, cache: store, lazy: true });
    const r = await h.run({ type: 'ext', sector: { index: 3 } as any, tier: 0, params: params[0], metr });
    expect(r.result.type === 'bundle' && r.result.bundle.sector).toBe(3);
    const t = await h.run({ type: 'textures', rids: [0x2a] });
    expect(t.result.type === 'textures' && t.result.textures.length).toBe(1);
    expect(() => h.ctx).toThrow();
    // a job that has to build opens it then (and fails here: there is no install)
    await expect(h.run({ type: 'ext', sector: { index: 4 } as any, tier: 0, params: params[0], metr })).rejects.toThrow();
  });

  it('takes an empty texture entry as "not in the install" without opening it', async () => {
    const store = new MapStore();
    store.m.set('tex-2b-bc', new Uint8Array(0));
    const h = await createHandler({ fs: new MemoryFS(), supportsBC: true, cache: store, lazy: true });
    const t = await h.run({ type: 'textures', rids: [0x2b] });
    expect(t.result.type === 'textures' && t.result.textures.length).toBe(0);
    expect(() => h.ctx).toThrow();
  });

  it('keeps the tier params the world used', () => {
    expect(tierParams({ near: 6000, lodBias: 1 })).toEqual([DEFAULT_TIERS[0], { ...DEFAULT_TIERS[1], lodDistance: 6000 }, DEFAULT_TIERS[2]]);
  });
});
