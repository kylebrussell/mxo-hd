import { describe, expect, it } from 'vitest';
import { CONDITION_ICONS, conditionsOf } from '../src/ui/uia/conditions';

// The player's and target's condition icons: ConditionStateFlags bits (client.dll ST_* values) to state icons.
describe('condition icons', () => {
  it('maps the client ST_* bits seen on the wire', () => {
    const bit = (k: string) => CONDITION_ICONS.find((c) => c.key === k)!.bit;
    expect(bit('dazed')).toBe(0x02);
    expect(bit('offBalance')).toBe(0x04);
    expect(bit('staggered')).toBe(0x08);
    expect(bit('inCombat')).toBe(0x00100000);
    expect(bit('sitting')).toBe(0x00200000);
    expect(bit('concealed')).toBe(0x00040000);
  });

  it('shows one icon per set bit, most limiting first, and none for PvP, stealth or unknown bits', () => {
    expect(conditionsOf(0)).toEqual([]);
    expect(conditionsOf(null)).toEqual([]);
    expect(conditionsOf(0x01000000 | 0x02000000 | 0x00020000 | 0x0000e000 | 0x01 | 0x10 | 0x40 | 0x800)).toEqual([]);
    expect(conditionsOf(0x00200000 | 0x02 | 0x20).map((c) => c.key)).toEqual(['stunned', 'dazed', 'sitting']);
  });

  it('has one icon per bit, with distinct keys and rids', () => {
    expect(new Set(CONDITION_ICONS.map((c) => c.bit)).size).toBe(CONDITION_ICONS.length);
    expect(new Set(CONDITION_ICONS.map((c) => c.key)).size).toBe(CONDITION_ICONS.length);
    expect(new Set(CONDITION_ICONS.map((c) => c.rid)).size).toBe(CONDITION_ICONS.length);
    for (const c of CONDITION_ICONS) expect(c.bit & (c.bit - 1)).toBe(0);
  });
});
