import { describe, expect, it } from 'vitest';
import { uiArtCacheKey, UI_ART_CACHE_VERSION } from '../src/ui/uia/art';

// docs/PERF.md "HUD round 7": the asset workers write the PNG where the page reads it on a warm load.
describe('UI art cache key shared with the asset workers', () => {
  it('names a texture by its rid, zero-padded, under the cache version', () => {
    expect(uiArtCacheKey(0x28000b57)).toBe(`uiart${UI_ART_CACHE_VERSION}-28000b57`);
    expect(uiArtCacheKey(0xabc)).toBe(`uiart${UI_ART_CACHE_VERSION}-00000abc`);
    expect(uiArtCacheKey(-1)).toBe(`uiart${UI_ART_CACHE_VERSION}-ffffffff`);
  });
});
