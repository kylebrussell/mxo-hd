import { describe, expect, it } from 'vitest';
import { W } from './synth';
import { buffEntries, hiddenFromBuffBar, type BuffRecord } from '../src/ui/combat';
import { ABILITY_FIELDS, parseFieldTables, readRecordFields } from '../src/ui/install/gob-fields';

const rec = (record: number, ability: number, stat: number, value: number, until: number | null = null): BuffRecord =>
  ({ record, ability, kind: 0x15, stat, value, until });

describe('buff bar entries (client.dll BuffsHud: one per ability)', () => {
  it('groups the six stat records of sitting (ability 671) into one entry', () => {
    const sit = [[1009, -200], [114, 200], [1010, -200], [112, 300], [1011, -200], [183, -200]]
      .map(([stat, value], i) => rec(100 + i, 671, stat, value));
    const entries = buffEntries(sit);
    expect(entries).toHaveLength(1);
    expect(entries[0].ability).toBe(671);
    expect(entries[0].records.map((r) => r.record)).toEqual([100, 101, 102, 103, 104, 105]);
    expect(entries[0].debuff).toBe(false);
    expect(entries[0].until).toBeNull();
  });

  it('keeps abilities apart, in the order they first appear', () => {
    const entries = buffEntries([rec(1, 49, 520, 25, 5000), rec(2, 671, 114, 200), rec(3, 49, 521, 10, 9000), rec(4, 548, 30, -5)]);
    expect(entries.map((e) => [e.ability, e.records.length])).toEqual([[49, 2], [671, 1], [548, 1]]);
  });

  it('times an entry by its latest timed record, and marks it a debuff only when every record lowers a stat', () => {
    const [a, b] = buffEntries([rec(1, 7, 1, -5, 3000), rec(2, 7, 2, -1), rec(3, 7, 3, -2, 8000), rec(4, 8, 1, -5), rec(5, 8, 2, 0)]);
    expect(a.until).toBe(8000);
    expect(a.debuff).toBe(true);
    expect(b.until).toBeNull();
    expect(b.debuff).toBe(false);
  });

  it('is empty for no records', () => {
    expect(buffEntries([])).toEqual([]);
  });
});

describe('abilities the stock buff bar leaves out (BuffsHud add-entry: HideFromBuffedUI, AbilityClass 4)', () => {
  /** A synthetic GOB: one attribute table (u8 AbilityClass at 0, u8 HideFromBuffedUI at 1) and a record using it. */
  function fieldsOf(abilityClass: number, hide: number) {
    const row = (w: W, name: string, type: number, off: number) => w.u32(name.length).str(name).u32(type).u32(off).u32(0);
    const t = new W().u32(1).u16(3);
    row(t, 'Ability/AbilityClass', 3, 0); row(t, 'Ability/HideFromBuffedUI', 3, 1); row(t, 'Ability/Pad', 3, 2);
    const storage = new W().u8(abilityClass).u8(hide).u8(0).u8(0).bytes();
    const rec = new W().u32(4).str('Test').u32(0).u32(0).u32(0).u32(0).u32(storage.length).u16(0).u16(0).u16(0).u16(0).u32(storage.length).raw(storage).bytes();
    return readRecordFields(rec, parseFieldTables(t.bytes(), ABILITY_FIELDS));
  }

  it('reads both fields from the GOB', () => {
    expect(fieldsOf(4, 1)).toMatchObject({ 'Ability/AbilityClass': 4, 'Ability/HideFromBuffedUI': 1 });
  });

  it('hides condition-state abilities (class 4: sitting 671) and HideFromBuffedUI ones (the tactics), keeps the rest', () => {
    expect(hiddenFromBuffBar(671, fieldsOf(4, 0))).toBe(true);
    expect(hiddenFromBuffBar(203, fieldsOf(0, 1))).toBe(true);
    expect(hiddenFromBuffBar(49, fieldsOf(0, 0))).toBe(false);
    expect(hiddenFromBuffBar(49, fieldsOf(2, 0))).toBe(false);
    expect(hiddenFromBuffBar(49, {})).toBe(false);
  });

  it('only for ids the client looks up (up to 0x1000)', () => {
    expect(hiddenFromBuffBar(0x1001, fieldsOf(4, 1))).toBe(false);
    expect(hiddenFromBuffBar(0x1000, fieldsOf(4, 0))).toBe(true);
  });

  it('leaves hidden abilities out of the entries', () => {
    const recs = [rec(1, 671, 114, 200), rec(2, 49, 520, 25, 5000), rec(3, 671, 112, 300), rec(4, 203, 1, 1)];
    const hidden = new Set([671, 203]);
    expect(buffEntries(recs, (a) => hidden.has(a)).map((e) => e.ability)).toEqual([49]);
  });
});
