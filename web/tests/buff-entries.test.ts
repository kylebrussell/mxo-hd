import { describe, expect, it } from 'vitest';
import { W } from './synth';
import { buffBarAbility, buffEntries, listedInBuffBar, STATUS_BUFF, STATUS_DEBUFF, stockBypass, type BuffRecord } from '../src/ui/combat';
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

describe('the stock buff bar rule (BuffsHud add-entry 0x6205e6a0 and row builder 0x6205e4d0)', () => {
  const UBF0 = STATUS_BUFF, UDB0 = STATUS_DEBUFF;
  /**
   * A synthetic GOB: one attribute table (u8 AbilityClass at 0, u8 HideFromBuffedUI at 1, u32 StatusCategory at 4) and
   * a record using it.
   */
  function fieldsOf(abilityClass: number, hide: number, category = 0) {
    const row = (w: W, name: string, type: number, off: number) => w.u32(name.length).str(name).u32(type).u32(off).u32(0);
    const t = new W().u32(1).u16(5);
    row(t, 'Ability/AbilityClass', 3, 0); row(t, 'Ability/HideFromBuffedUI', 3, 1); row(t, 'Ability/Pad', 3, 2);
    row(t, 'Ability/StatusCategory', 30, 4); row(t, 'Ability/Pad2', 30, 8);
    const storage = new W().u8(abilityClass).u8(hide).u8(0).u8(0).u32(category).u32(0).bytes();
    const rec = new W().u32(4).str('Test').u32(0).u32(0).u32(0).u32(0).u32(storage.length).u16(0).u16(0).u16(0).u16(0).u32(storage.length).raw(storage).bytes();
    return readRecordFields(rec, parseFieldTables(t.bytes(), ABILITY_FIELDS));
  }
  /** A record as the dispatcher sees it: kind = flags byte | locator type << 8. */
  const r = (kind: number, ability: number, until: number | null = null): BuffRecord => ({ record: 1, ability, kind, stat: 0, value: 1, until });

  it('reads the three fields from the GOB', () => {
    expect(fieldsOf(4, 1, UDB0)).toMatchObject({ 'Ability/AbilityClass': 4, 'Ability/HideFromBuffedUI': 1, 'Ability/StatusCategory': UDB0 });
  });

  it('takes the add-entry flag from the flags byte: (byte & 6) == 6 for modifiers, byte & 2 for grants', () => {
    // retail: 0x56 equipment modifiers and 0x46 equipment grants carry it; 0x15 / 0x45 / 0x55 / 0x1d / 0x09 don't
    expect(stockBypass(0x0056)).toBe(true);
    expect(stockBypass(0x0346)).toBe(true);
    for (const k of [0x0015, 0x0045, 0x0055, 0x001d, 0x0009, 0x0011, 0x0001, 0x0345]) expect(stockBypass(k)).toBe(false);
    expect(stockBypass(0x0346 & 0xff | 0x100)).toBe(false); // other locator types: the dispatcher drops them
  });

  it('lists a flagged record only while it is timed, whatever its source', () => {
    expect(listedInBuffBar(r(0x56, 45860), {})).toBe(false); // equipment stat bonus: untimed
    expect(listedInBuffBar(r(0x56, 45860, 9000), {})).toBe(true);
    expect(listedInBuffBar(r(0x56, 671, 9000), fieldsOf(4, 1, UDB0))).toBe(true); // no ability tests with the flag
  });

  it('lists an unflagged record by its ability: a buff or debuff category, not hidden, not class 4', () => {
    expect(listedInBuffBar(r(0x15, 187), fieldsOf(0, 0, UBF0))).toBe(true); // Health Bolster
    expect(listedInBuffBar(r(0x09, 202, 5000), fieldsOf(2, 0, UDB0))).toBe(true); // Death Effect (kind 0x09 in retail)
    expect(listedInBuffBar(r(0x15, 671), fieldsOf(4, 0, UDB0))).toBe(false); // sitting: class 4
    expect(listedInBuffBar(r(0x01, 203, 5000), fieldsOf(0, 1, UBF0))).toBe(false); // a tactic: HideFromBuffedUI
    expect(listedInBuffBar(r(0x45, 45), fieldsOf(0, 0))).toBe(false); // a loaded passive: no status category
    expect(listedInBuffBar(r(0x0345, 356), fieldsOf(0, 0))).toBe(false); // a passive's grant
    expect(listedInBuffBar(r(0x19, 217), fieldsOf(0, 0))).toBe(false); // EvadeCombat: no status category
  });

  it('only looks abilities up to 0x1000 (larger ids are never listed without the flag)', () => {
    expect(buffBarAbility(0x1001, fieldsOf(0, 0, UBF0))).toBe(false);
    expect(buffBarAbility(0x1000, fieldsOf(0, 0, UBF0))).toBe(true);
    expect(buffBarAbility(0x1000, fieldsOf(4, 0, UBF0))).toBe(false);
  });

  it('filters records before grouping them by ability', () => {
    const recs = [rec(1, 671, 114, 200), rec(2, 49, 520, 25, 5000), rec(3, 671, 112, 300), rec(4, 203, 1, 1)];
    const hidden = new Set([671, 203]);
    expect(buffEntries(recs, (x) => !hidden.has(x.ability)).map((e) => e.ability)).toEqual([49]);
  });
});
