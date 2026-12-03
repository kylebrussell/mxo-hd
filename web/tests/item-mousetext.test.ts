import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { isStackable, itemMouseText } from '../src/ui/items/item-mousetext';
import { MT_STABILITY_SRC, mouseTextLayout, mtPuritySrc, type MeasureText } from '../src/ui/uia/mouse-text';
import { AssetStore } from '../src/assets';
import { NodeFS } from '../tools/nodefs';
import { Gob, GOB_PACK } from '../src/ui/install/gob';
import { AbilityFields } from '../src/ui/install/gob-fields';

const deps = { str: (id: number) => (id === 0x7a000267 ? '{c:DDE205}Range: {/c}%Im' : undefined), abilityName: (id: number) => `ability ${id}` };
const base = { image: { x: 6, y: 6, w: 64, h: 64 }, quantity: { x: 241, y: 4, w: 33, h: 20 } };
const fonts = { title: 0, description: 2, statistics: 1 };
const measure: MeasureText = (t) => (t ? { w: Math.max(...t.split('\n').map((l) => l.length * 6)), h: t.split('\n').length * 15 } : { w: 0, h: 0 });

describe('item tooltip record (client.dll FormatTooltip 0x621eea70, item path)', () => {
  it('stacks: IsAConsumable, a CodeFragment component or IsStackable (0x625d9f90)', () => {
    expect(isStackable({ 'CodeFragment/FragmentType': 0 })).toBe(true);
    expect(isStackable({ 'InvItem/IsAConsumable': 1 })).toBe(true);
    expect(isStackable({ 'InvItem/IsStackable': 1 })).toBe(true);
    expect(isStackable({ 'Tool/Range': 6 })).toBe(false);
    expect(isStackable(undefined)).toBe(false);
  });

  it('a non-stackable item: stability (top byte >> 4 & 7) and purity (>> 2 & 3), no quantity', () => {
    const r = itemMouseText({ name: 'Code Compiler Tool', icon: 'data:i', fields: { 'Tool/Range': 6 }, count: 1, purityByte: 0x58, deps });
    expect(r.title).toBe('Code Compiler Tool');
    expect(r.statistics).toBe('{c:DDE205}Range: {/c}6m');
    expect(r.quantity).toBeUndefined();
    expect(r.stability).toBe(5);
    expect(r.purity).toBe(2);
    expect(itemMouseText({ name: 'x', fields: {}, purityByte: 0x00, deps }).stability).toBe(0);
    // a set sign bit reads as 0 / 0 (0x621eedc6)
    expect(itemMouseText({ name: 'x', fields: {}, purityByte: 0xd8, deps })).toMatchObject({ stability: 0, purity: 0 });
  });

  it('a stack: quantity from the count, no stability or purity', () => {
    const r = itemMouseText({ name: 'Code Bit', fields: { 'CodeFragment/FragmentType': 12 }, count: 5, purityByte: 0x58, deps });
    expect(r).toMatchObject({ quantity: 5, stability: undefined, purity: undefined });
  });

  it('MouseText lays the stability pips out with MT_Quantity\'s width counted (0x6209f7fa)', () => {
    const p = mouseTextLayout({ title: 'Code Compiler Tool', icon: 'data:i', stability: 0, purity: 0 }, base, measure, fonts);
    expect(p.stability).toBe(true);
    expect(p.quantity).toBe(false);
    expect(p.frame.w).toBe(64 + 18 * 6 + 37 + 20);
    const q = mouseTextLayout({ title: 'Code Bit', icon: 'data:i', quantity: 5, stability: 0 }, base, measure, fonts);
    expect(q.quantity).toBe(true);
    expect(q.stability).toBe(false);
  });

  it('the stability and purity source rects (0x6209f6c4 table, 0x6209f768)', () => {
    expect(MT_STABILITY_SRC).toEqual([
      { x: 14, y: 43 }, { x: 1, y: 15 }, { x: 1, y: 1 }, { x: 1, y: 43 }, { x: 1, y: 29 }, { x: 14, y: 15 }, { x: 14, y: 1 }, { x: 14, y: 29 },
    ]);
    expect([0, 1, 2].map((i) => mtPuritySrc(i, 2).x)).toEqual([7, 7, 1]);
    expect(mtPuritySrc(0, 0)).toEqual({ x: 1, y: 58, w: 4, h: 4 });
  });
});

describe('stackability in the 7.6005 GOB', () => {
  const installDir = 'C:/Users/russe/Developer/mxo-client/MxO';
  const itWithInstall = existsSync(installDir) ? it : it.skip;
  itWithInstall('Code Bit (7332) stacks through its CodeFragment component; the Code Compiler Tool (1271) does not', async () => {
    const store = await AssetStore.open(new NodeFS(installDir));
    const src = await store.fs.open(GOB_PACK);
    const reader = new AbilityFields(src, await Gob.open(src));
    expect(isStackable(await reader.ofGoid(7332))).toBe(true);
    expect(isStackable(await reader.ofGoid(1271))).toBe(false);
    expect(isStackable(await reader.ofGoid(9942))).toBe(true);
  });
});
