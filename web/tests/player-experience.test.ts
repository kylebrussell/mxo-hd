import { describe, expect, it } from 'vitest';
import { EXP_CAP_LEVEL, EXP_STRINGS, expDisplay, expTooltip, expTotal, levelForExp } from '../src/ui/uia/player-experience';
import { expForLevel } from '../src/ui/social';
import { fillParams } from '../src/ui/uia/render';

const TABLE = new Map<number, string>([[0xb2000059, 'Experience'], [0x600000ef, 'XP %U / %U'], [0x0200014d, 'XP at Maximum']]);
const str = (id: number, ...args: (string | number)[]) => { const t = TABLE.get(id); return t === undefined ? undefined : args.length ? fillParams(t, ...args) : t; };

describe("the player window's experience pips (client.dll 0x620e9520)", () => {
  it('reads the level table past 50: the cap is one below level 51', () => {
    expect(expTotal(50)).toBe(296082500);
    expect(expTotal(EXP_CAP_LEVEL)).toBe(314625000);
    for (const L of [1, 2, 10, 11, 49, 50]) expect(expTotal(L)).toBe(expForLevel(L));
    expect(levelForExp(0)).toBe(1);
    expect(levelForExp(expTotal(12) - 1)).toBe(11);
    expect(levelForExp(expTotal(12))).toBe(12);
    expect(levelForExp(296082500)).toBe(50);
  });

  it('lights one pip at exactly a level, as native shows a level-50 character at 296,082,500', () => {
    expect(expDisplay(296082500)).toEqual({ pips: 1, bar: 0, next: 314625000, atMax: false });
    expect(expDisplay(expTotal(10)).pips).toBe(1);
    expect(expDisplay(0)).toMatchObject({ pips: 1, bar: 0, next: 500 });
  });

  it('adds a pip per tenth of the level, the bar filling within it', () => {
    const cur = expTotal(12), next = expTotal(13), step = (next - cur) / 10;
    expect(expDisplay(cur + Math.ceil(step * 0.37))).toMatchObject({ pips: 1, bar: 37 });
    expect(expDisplay(cur + Math.ceil(step * 4.5))).toMatchObject({ pips: 5, bar: 50 });
    expect(expDisplay(next - 1)).toMatchObject({ pips: 10, bar: 99 });
    expect(expDisplay(next)).toMatchObject({ pips: 1, bar: 0 });
  });

  it('lights all ten only at the experience cap', () => {
    expect(expDisplay(314625000 - 2).atMax).toBe(false);
    expect(expDisplay(314625000 - 1)).toEqual({ pips: 10, bar: 100, next: null, atMax: true });
    expect(expDisplay(400000000).atMax).toBe(true);
    // float rounding near the end of a long level (49 -> 50 spans more than 2^24) never lights more than ten
    expect(expDisplay(296082500 - 1).pips).toBe(10);
  });

  it("gives the level label, the bar and the pips the client's tooltip", () => {
    expect(expTooltip(str, 296082500)).toBe('Experience\nXP 296082500 / 314625000');
    expect(expTooltip(str, 314625000)).toBe('Experience\nXP at Maximum');
    expect(Object.values(EXP_STRINGS).every((id) => TABLE.has(id))).toBe(true);
  });
});
