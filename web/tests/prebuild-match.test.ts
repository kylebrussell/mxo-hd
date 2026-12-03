import { describe, expect, it } from 'vitest';
import { bundleCacheKey, type DerivedStore } from '../src/cache/opfs';
import { createHandler, lightmapCacheKey } from '../src/workers/handler';
import { MemoryFS } from '../src/vfs';
import { encodeTexture } from '../src/world/bundle';
import { tierParams } from '../src/world/sector-build';
import { PRESET_NAMES, defaultSettings, presetWorldQuality, worldQuality } from '../src/render/settings';
import { quality } from '../src/world/quality';

// docs/PERF.md frame round 29: prebuilt derived data keyed as the client asks for it.

class MapStore implements DerivedStore {
  m = new Map<string, Uint8Array>();
  async get(k: string) { return this.m.get(k)?.slice() ?? null; }
  async put(k: string, b: Uint8Array) { this.m.set(k, b); }
}

describe('prebuild keys match the client', () => {
  it('tier params come from the preset as the world streams it, not the QUALITY table', () => {
    const metr = 'resource/worlds/final_world/slums_barrens_full.metr';
    for (const name of PRESET_NAMES) {
      const client = tierParams(worldQuality(defaultSettings(name)));
      const prebuilt = tierParams(presetWorldQuality(name));
      for (let t = 0; t < 3; t++) expect(bundleCacheKey(metr, 915, 'ext', t, prebuilt[t]), `${name} tier ${t}`).toBe(bundleCacheKey(metr, 915, 'ext', t, client[t]));
    }
    // the bug: medium's drawDistance 1.25 moves tier 1 to 7500, the table says 6000
    expect(tierParams(presetWorldQuality('medium'))[1].lodDistance).toBe(7500);
    expect(tierParams(quality('medium'))[1].lodDistance).toBe(6000);
  });

  it('a baked room lightmap is served from the derived cache without opening the install', async () => {
    const store = new MapStore();
    store.m.set(lightmapCacheKey('a0001234:2'), encodeTexture({ key: 'a0001234:2', width: 4, height: 4, format: 'rgba8unorm', bytes: 64, mips: [{ data: new Uint8Array(64), bytesPerRow: 16, rowsPerImage: 4, width: 4, height: 4 }] }));
    store.m.set(lightmapCacheKey('a0001234:3'), new Uint8Array(0)); // known to have none
    const h = await createHandler({ fs: new MemoryFS(), supportsBC: true, cache: store, lazy: true });
    const r = await h.run({ type: 'lightmaps', keys: ['a0001234:2', 'a0001234:3'] });
    expect(r.result.type === 'textures' && r.result.textures.map((t) => t.key)).toEqual(['a0001234:2']);
    expect(() => h.ctx).toThrow(); // never opened
    expect(lightmapCacheKey('a0001234:2')).toBe('lm-a0001234-2');
  });
});
