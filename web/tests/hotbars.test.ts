import { describe, expect, it } from 'vitest';
import { HOTBAR_KEY, HotbarStore, barGrid, sanitizeHotbars, shortcutAvailable } from '../src/ui/hotbar-prefs';

describe('local hotbars', () => {
  const ability = { kind: 'ability', id: 2 } as const;
  const item = { kind: 'item', slot: 4, goid: 2399 } as const;
  const first = { bar: 0, slot: 0 };
  const second = { bar: 1, slot: 2 };

  it('bounds saved dimensions and rejects malformed shortcuts', () => {
    const prefs = sanitizeHotbars({ count: 99, bars: [
      { rows: 0, columns: 12, vertical: true, visible: false, slots: [ability, { ...item, slot: 107 }] },
    ] });
    expect(prefs.count).toBe(8);
    expect(barGrid(prefs.bars[0])).toEqual({ columns: 1, rows: 10, flow: 'column' });
    expect(prefs.bars[0].slots.slice(0, 2)).toEqual([ability, null]);
  });

  it('swaps and persists assignments through hidden or smaller grids', () => {
    const data = new Map<string, string>();
    const storage = { getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => { data.set(key, value); } };
    const store = new HotbarStore(storage);
    store.setGlobal({ count: 2 });
    expect(store.assign(first, ability)).toBe(true);
    expect(store.assign(second, item)).toBe(true);
    expect(store.swap(first, second)).toBe(true);
    store.setBar(1, { columns: 1, visible: false });
    store.setGlobal({ count: 1 });
    expect(data.has(HOTBAR_KEY)).toBe(true);
    const restored = new HotbarStore(storage);
    restored.setGlobal({ count: 2 });
    restored.setBar(1, { columns: 3, visible: true });
    expect(restored.prefs.bars[0].slots[0]).toEqual(item);
    expect(restored.prefs.bars[1].slots[2]).toEqual(ability);
  });

  it('locks the grid and slot edits until explicitly unlocked', () => {
    const store = new HotbarStore();
    store.setGlobal({ count: 2, locked: true });
    store.setBar(0, { rows: 4 });
    store.setGlobal({ count: 0 });
    expect(store.assign(first, ability)).toBe(false);
    expect(store.swap(first, second)).toBe(false);
    expect(store.prefs.count).toBe(2);
    expect(store.prefs.bars[0].rows).toBe(1);
    store.setGlobal({ locked: false });
    expect(store.assign(first, ability)).toBe(true);
  });

  it('requires the live loadout and the same item in the saved bag slot', () => {
    const bag = new Map([[4, { goid: 2399 }], [3, { goid: 970 }]]);
    const loadout = new Map([[5, { id: 2 }]]);
    expect(shortcutAvailable(item, bag, loadout)).toBe(true);
    expect(shortcutAvailable({ ...item, slot: 3 }, bag, loadout)).toBe(false);
    expect(shortcutAvailable(ability, bag, loadout)).toBe(true);
    expect(shortcutAvailable({ ...ability, id: 5 }, bag, loadout)).toBe(false);
  });
});