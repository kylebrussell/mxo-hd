import { describe, expect, it } from 'vitest';
import { CON_TIER_COLORS, conColorName, conTier, targetNameColor } from '../src/ui/uia/target-con';

describe('target window con-level name colour (client.dll 0x621014d3 -> 0x625a81d0 -> 0x6258dfa0 -> 0x6211b140)', () => {
  it('maps exact level differences to client.dll 0x6258dfa0 con tiers and colormap.xml keys', () => {
    const cases: [number, number, string][] = [
      [-10, 0, 'Char_Con_Unworthy'],
      [-5, 0, 'Char_Con_Unworthy'],
      [-4, 2, 'Char_Con_LotBelow'],
      [-3, 2, 'Char_Con_LotBelow'],
      [-2, 3, 'Char_Con_LittleBelow'],
      [-1, 3, 'Char_Con_LittleBelow'],
      [0, 4, 'Char_Con_YourLevel'],
      [1, 6, 'Char_Con_LotAbove'],
      [2, 6, 'Char_Con_LotAbove'],
      [3, 7, 'Char_Con_WayAbove'],
      [4, 7, 'Char_Con_WayAbove'],
      [5, 8, 'Char_Con_Impossible'],
      [40, 8, 'Char_Con_Impossible'],
    ];
    for (const [diff, tier, style] of cases) {
      const t = conTier(10, 10 + diff);
      expect(t).toBe(tier);
      expect(conColorName(t)).toBe(style);
    }
  });

  it('covers all 9 jump-table entries in 0x6211b140 and falls back to Char_Con_WayBelow out of range', () => {
    expect(CON_TIER_COLORS).toEqual([
      'Char_Con_Unworthy', 'Char_Con_WayBelow', 'Char_Con_LotBelow',
      'Char_Con_LittleBelow', 'Char_Con_YourLevel', 'Char_Con_LittleAbove',
      'Char_Con_LotAbove', 'Char_Con_WayAbove', 'Char_Con_Impossible',
    ]);
    expect(conColorName(9)).toBe('Char_Con_WayBelow');
    expect(conColorName(-1)).toBe('Char_Con_WayBelow');
  });

  it('chooses Char_Con_WayBelow when clear, Text_Normal for objects/level-less targets, and con colour for characters', () => {
    expect(targetNameColor(null, 10)).toBe('Char_Con_WayBelow');
    expect(targetNameColor(undefined, 10)).toBe('Char_Con_WayBelow');
    expect(targetNameColor({ kind: 'object' }, 10)).toBe('Text_Normal');
    expect(targetNameColor({ kind: 'object', level: 50 }, 10)).toBe('Text_Normal');
    expect(targetNameColor({ kind: 'npc' }, 10)).toBe('Text_Normal');
    expect(targetNameColor({ kind: 'npc', level: 50 }, 50)).toBe('Char_Con_YourLevel'); // native 06-combat.jpg Melee Dummy
    expect(targetNameColor({ kind: 'npc', level: 50 }, 10)).toBe('Char_Con_Impossible');
    expect(targetNameColor({ kind: 'npc', level: 4 }, 10)).toBe('Char_Con_Unworthy');
    expect(targetNameColor({ kind: 'player', level: 10 }, 10)).toBe('Char_Con_YourLevel');
  });
});
