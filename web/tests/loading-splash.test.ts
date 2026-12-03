import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { SPLASH_RID, SPLASH_STR, SPLASH_FALLBACK, SPLASH_STAGES, splashPos, splashScale } from '../src/ui/uia/loading-splash';
import { AssetStore } from '../src/assets';
import { NodeFS } from '../tools/nodefs';
import { parseUia, walkUia } from '../src/formats/uia';
import { loadSta, STA } from '../src/ui/install/sta';

describe('Splash.uia loading screen (client.dll viewsplash.cpp)', () => {
  it('places the bar at the stage base + width x fraction, truncated, within 0..100 (0x6216bb08)', () => {
    expect(splashPos('negotiating', 0)).toBe(0);
    expect(splashPos('loadingWorld', 0)).toBe(SPLASH_STAGES.loadingWorld.base);
    expect(splashPos('loadingWorld', 0.5)).toBe(50);
    expect(splashPos('loadingWorld', 1)).toBe(90);
    expect(splashPos('startingWorld', 1)).toBe(100);
    expect(splashPos('loadingWorld', 7)).toBe(90);
    expect(splashPos('negotiating', -1)).toBe(0);
  });
  it('fits the 800x600 page to the screen, never below the HUD scale', () => {
    expect(splashScale(1024, 768, 800, 600, 1)).toBeCloseTo(1.28);
    expect(splashScale(1600, 900, 800, 600, 1)).toBe(1.5);
    expect(splashScale(640, 480, 800, 600, 1)).toBe(1);
  });
  it('stages run in the client order and tile the bar', () => {
    const order = ['negotiating', 'loadingWorld', 'creatingRsi', 'startingWorld'] as const;
    let at = 0;
    for (const s of order) { expect(SPLASH_STAGES[s].base).toBe(at); at += SPLASH_STAGES[s].width; }
    expect(at).toBe(100);
  });

  const installDir = 'C:/Users/russe/Developer/mxo-client/MxO';
  const itWithInstall = existsSync(installDir) ? it : it.skip;
  itWithInstall('7.6005 Splash.uia has the widgets viewsplash.cpp binds and the stage strings', async () => {
    const store = await AssetStore.open(new NodeFS(installDir));
    const uia = parseUia(await store.read(SPLASH_RID));
    const byName = new Map([...walkUia(uia.roots)].map((w) => [w.name, w]));
    for (const n of ['Background_Image', 'Splash_Image', 'Splash_Progress', 'Splash_Label']) expect(byName.has(n)).toBe(true);
    expect(byName.get('Splash_Progress')!.className).toBe('Progress');
    expect(byName.get('Background_Image')!.snapTL).toBe(13);
    const strings = await loadSta(store, STA.client);
    for (const [k, id] of Object.entries(SPLASH_STR)) expect(strings.get(id)).toBe(SPLASH_FALLBACK[k as keyof typeof SPLASH_FALLBACK]);
  });
});
