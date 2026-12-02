import { describe, expect, it } from 'vitest';
import { EXP_CAP_LEVEL, expTotal } from '../src/ui/uia/player-experience';
import {
  STATUS_ATTR_COLORS, STATUS_BASE_ATTRIBUTES, STATUS_BASE_STRINGS,
  statusAttributeDisplay, statusExperienceText,
} from '../src/ui/uia/status-base';

describe('Status_Base.uia formatting (client.dll viewstatusbase.cpp 0x620f1c60 / 0x620f1a90)', () => {
  const strings = new Map<number, string>([
    [STATUS_BASE_STRINGS.expFmt, '%U/%U'],
    [STATUS_BASE_STRINGS.expMax, 'XP at Maximum'],
    [STATUS_BASE_STRINGS.attrTip, 'Base: {c:00FFFF}%i{/c}\r\nBonus: {c:00FFFF}%i{/c}'],
    [0x7a000205, 'Belief'],
    [0x7a000207, 'Perception'],
    [0x7a000206, 'Focus'],
    [0x7a000208, 'Reason'],
    [0x7a000209, 'Vitality'],
  ]);
  const str = (id: number) => strings.get(id);

  it('formats Experience as cur/next comma-grouped and shows XP at Maximum at cap (0x620f1e74)', () => {
    expect(statusExperienceText(str, 0)).toBe(`0/${expTotal(2).toLocaleString('en-US')}`);
    // Native 04-hud-status.jpg: level 50 character at 296,082,500 -> "296,082,500/314,625,000"
    expect(statusExperienceText(str, 296_082_500)).toBe('296,082,500/314,625,000');
    expect(statusExperienceText(str, expTotal(EXP_CAP_LEVEL) - 1)).toBe('XP at Maximum');
    expect(statusExperienceText(() => undefined, 296_082_500)).toBe('296,082,500/314,625,000');
    expect(statusExperienceText(() => undefined, expTotal(EXP_CAP_LEVEL))).toBe('XP at Maximum');
  });

  it('formats attributes as plain integers with buff/debuff colour and Base/Bonus tooltip (0x620f1a90)', () => {
    const belief = STATUS_BASE_ATTRIBUTES[0];
    expect(statusAttributeDisplay(str, belief, 25)).toEqual({
      text: '25',
      color: STATUS_ATTR_COLORS.normal,
      tooltip: 'Belief\nBase: 25\nBonus: 0',
    });
    expect(statusAttributeDisplay(str, belief, 25, 4)).toEqual({
      text: '29',
      color: STATUS_ATTR_COLORS.buffed,
      tooltip: 'Belief\nBase: 25\nBonus: 4',
    });
    expect(statusAttributeDisplay(str, belief, 25, -3)).toEqual({
      text: '22',
      color: STATUS_ATTR_COLORS.debuffed,
      tooltip: 'Belief\nBase: 25\nBonus: -3',
    });
    expect(statusAttributeDisplay(str, belief, undefined)).toEqual({
      text: '?',
      color: STATUS_ATTR_COLORS.normal,
      tooltip: 'Belief',
    });
  });

  it('lists all five stock Status_Base attributes with their viewstatusbase.cpp ids and tooltip string ids', () => {
    expect(STATUS_BASE_ATTRIBUTES.map((a) => [a.name, a.id, a.titleId])).toEqual([
      ['Belief', 0x52, 0x7a000205],
      ['Perception', 0x4f, 0x7a000207],
      ['Focus', 0x4e, 0x7a000206],
      ['Reason', 0x51, 0x7a000208],
      ['Vitality', 0x54, 0x7a000209],
    ]);
  });
});
