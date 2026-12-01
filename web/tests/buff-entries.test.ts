import { describe, expect, it } from 'vitest';
import { buffEntries, type BuffRecord } from '../src/ui/combat';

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
