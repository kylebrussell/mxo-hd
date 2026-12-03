import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import {
  MOUSE_TEXT_RID,
  MT_QUANTITY_STR,
  TOOLTIP_DELAY_MS,
  hasMouseText,
  mouseTextLayout,
  mouseTextPosition,
  type MeasureText,
} from '../src/ui/uia/mouse-text';
import { abilityMouseText, weaponMouseText, TOOLBAR_TIP_STR } from '../src/ui/uia/toolbar-tooltips';
import { AssetStore } from '../src/assets';
import { NodeFS } from '../tools/nodefs';
import { parseUia, walkUia } from '../src/formats/uia';
import { loadSta, STA } from '../src/ui/install/sta';

// MouseText.uia's own rects relative to MT_Frame (300,200): MT_Image 306,206 64x64, MT_Quantity 541,204 33x20
const base = { image: { x: 6, y: 6, w: 64, h: 64 }, quantity: { x: 241, y: 4, w: 33, h: 20 } };
const fonts = { title: 0, description: 2, statistics: 1 };
/** 6 px a character, 15 px a line; wraps at `wrap` like the font's line layout. */
const measure: MeasureText = (text, _font, wrap) => {
  if (!text) return { w: 0, h: 0 };
  const lines = text.split('\n').flatMap((l) => {
    if (!wrap) return [l];
    const per = Math.max(1, Math.floor(wrap / 6));
    const out: string[] = [];
    for (let i = 0; i < l.length; i += per) out.push(l.slice(i, i + per));
    return out.length ? out : [''];
  });
  return { w: Math.max(...lines.map((l) => l.length * 6)), h: lines.length * 15 };
};

describe('MouseText.uia layout (client.dll 0x6209f090)', () => {
  it('title-only (mode 0): image hidden, text 4 px right of MT_Image\'s left edge, frame = text + 16 by text + 12', () => {
    const p = mouseTextLayout({ title: 'Options Panel' }, base, measure, fonts);
    expect(p.image).toBe(false);
    expect(p.quantity).toBe(false);
    expect(p.title).toEqual({ x: 10, y: 6, w: 78, h: 15 });
    expect(p.frame).toEqual({ w: 78 + 16, h: 15 + 12 });
  });

  it('icon + description + statistics (the ToolBar ability record): texts right of the 64x64 image, stacked', () => {
    const p = mouseTextLayout({ title: 'Hyper-Sprint', description: 'Level 1/50', statistics: 'IS Cost: 5\nRe-use Timer: 30secs', icon: 'data:x' }, base, measure, fonts);
    expect(p.image).toBe(true);
    expect(p.title).toEqual({ x: 74, y: 6, w: 72, h: 15 });
    expect(p.description).toEqual({ x: 74, y: 21, w: 60, h: 15 });
    expect(p.statistics).toEqual({ x: 74, y: 36, w: 120, h: 30 });
    // height: max(64, 15 + 15 + 30) + 12; width: 64 + max(72, 60, 120) + 20
    expect(p.frame).toEqual({ w: 204, h: 76 });
  });

  it('wraps the description and statistics at 256 in mode 0, never the title', () => {
    const long = 'x'.repeat(100);
    const p = mouseTextLayout({ title: long, statistics: long }, base, measure, fonts);
    expect(p.title.w).toBe(600);
    expect(p.statistics.w).toBeLessThanOrEqual(256);
    expect(p.frame.w).toBe(600 + 16);
  });

  it('mode 1 (Force Combat / Free Fire): no image even with an icon, title at 130 and the rest at 167, MT_Quantity\'s width counted', () => {
    const p = mouseTextLayout({ title: 'Self Defense', statistics: 'You are using basic hand to hand combat.', mode: 1, icon: 'data:x' }, base, measure, fonts);
    expect(p.image).toBe(false);
    expect(p.title.x).toBe(10);
    expect(p.statistics.w).toBeLessThanOrEqual(0xa7);
    expect(p.frame.w).toBe(-4 + Math.max(72 + 33 + 4, p.statistics.w) + 20);
  });

  it('shows MT_Quantity for a stack above 1 and counts its width', () => {
    expect(mouseTextLayout({ title: 'Code Bit', quantity: 1 }, base, measure, fonts).quantity).toBe(false);
    const p = mouseTextLayout({ title: 'Code Bit', quantity: 10, icon: 'data:x' }, base, measure, fonts);
    expect(p.quantity).toBe(true);
    expect(p.frame.w).toBe(64 + 48 + 37 + 20);
  });

  it('hides when the title and description are both empty (0x62099900)', () => {
    expect(hasMouseText({ title: '' })).toBe(false);
    expect(hasMouseText({ title: '', description: 'x' })).toBe(true);
    expect(hasMouseText(undefined)).toBe(false);
  });
});

describe('MouseText.uia placement (client.dll 0x62099640)', () => {
  const screen = { w: 1024, h: 768 };
  it('sits 16 right and 48 below the mouse (the 32x32 cursor box)', () => {
    expect(mouseTextPosition(100, 100, { w: 94, h: 27 }, screen)).toEqual({ x: 116, y: 148 });
  });
  it('is pulled left to fit the screen', () => {
    expect(mouseTextPosition(1000, 100, { w: 94, h: 27 }, screen)).toEqual({ x: 1024 - 94, y: 148 });
  });
  it('goes above the cursor past the bottom, never off the top', () => {
    expect(mouseTextPosition(100, 740, { w: 94, h: 27 }, screen)).toEqual({ x: 116, y: 740 - 27 - 32 });
    expect(mouseTextPosition(100, 20, { w: 94, h: 760 }, screen)).toEqual({ x: 116, y: 0 });
  });
  it('waits the ToolTipDelay cvar (0.66 s)', () => {
    expect(TOOLTIP_DELAY_MS).toBe(660);
  });
});

describe('ToolBar records for MouseText.uia (FormatTooltip 0x621eea70)', () => {
  const strs: Record<number, string> = {
    [TOOLBAR_TIP_STR.levelCap]: 'Level %I/%I',
    [TOOLBAR_TIP_STR.isCost]: '{c:DDE205}IS Cost: {/c}%i',
    [TOOLBAR_TIP_STR.reuseTimer]: '{c:DDE205}Re-use Timer: {/c}%gsecs',
    [TOOLBAR_TIP_STR.range]: '{c:DDE205}Range: {/c}%Im',
    0x8800006b: 'You are using basic hand to hand combat.',
  };
  const str = (id: number) => strs[id];
  it('ability: name as title, level as description, costs (markup kept) and the addition as statistics, icon', () => {
    const r = abilityMouseText({ name: 'Awakened', level: 3, icon: 'data:i', str, fields: {
      'Ability/AbilityLevelCap': 50, 'Ability/AbilityInnerStrengthCost': 12, 'Ability/RecastTime': 1.5, 'Ability/MouseOverTextAddition': 0x8800006b } });
    expect(r).toEqual({
      title: 'Awakened',
      description: 'Level 3/50',
      statistics: '{c:DDE205}IS Cost: {/c}12\n{c:DDE205}Re-use Timer: {/c}1.5secs\nYou are using basic hand to hand combat.',
      icon: 'data:i',
    });
  });
  it('weapon: name and the Range line', () => {
    expect(weaponMouseText({ name: 'Pistol', range: 39.6, str })).toEqual({ title: 'Pistol', statistics: '{c:DDE205}Range: {/c}40m', icon: undefined });
    expect(weaponMouseText({ name: 'Fists', str }).statistics).toBe('');
  });
});

describe('MouseText.uia in the 7.6005 install', () => {
  const installDir = 'C:/Users/russe/Developer/mxo-client/MxO';
  const itWithInstall = existsSync(installDir) ? it : it.skip;
  itWithInstall('has MT_Frame and the widgets client.dll binds (0x620a4dd0), at the rects the layout uses', async () => {
    const store = await AssetStore.open(new NodeFS(installDir));
    const uia = parseUia(await store.read(MOUSE_TEXT_RID));
    const byName = new Map([...walkUia(uia.roots)].map((w) => [w.name, w]));
    for (const n of ['MT_Frame', 'MT_Image', 'MT_Title', 'MT_Description', 'MT_Statistics', 'MT_Quantity', 'MT_Stability', 'MT_Purity0', 'MT_Purity1', 'MT_Purity2']) expect(byName.has(n)).toBe(true);
    const f = byName.get('MT_Frame')!, im = byName.get('MT_Image')!, q = byName.get('MT_Quantity')!;
    expect({ x: im.x - f.x, y: im.y - f.y, w: im.w, h: im.h }).toEqual(base.image);
    expect(q.w).toBe(base.quantity.w);
    expect([byName.get('MT_Title')!.font, byName.get('MT_Description')!.font, byName.get('MT_Statistics')!.font]).toEqual([0, 2, 1]);
    const strings = await loadSta(store, STA.client);
    expect(strings.get(MT_QUANTITY_STR)).toMatch(/%I/);
  });
});
