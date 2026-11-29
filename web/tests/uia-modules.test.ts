import { describe, expect, it } from 'vitest';
// Both Stage 8 lanes register with the one .uia module registry on import.
import '../src/ui/uia/missions';
import '../src/ui/items';
import { moduleLayouts, uiaModules } from '../src/ui/uia/modules';
import { HUD_LAYOUTS } from '../src/ui/uia/hud';

describe('the unified .uia module registry', () => {
  it('holds the missions and items modules', () => {
    expect(uiaModules().map((m) => m.id)).toEqual(expect.arrayContaining(['missions', 'items']));
  });
  it('gives every module layout a unique key that does not shadow a HUD layout', () => {
    const keys = moduleLayouts().map((l) => l.key);
    expect(keys).toEqual(expect.arrayContaining(['loot', 'levelup', 'levelupItem', 'storage', 'missionContact', 'container']));
    expect(new Set(keys).size).toBe(keys.length);
    for (const k of keys) expect(Object.keys(HUD_LAYOUTS)).not.toContain(k);
  });
});
