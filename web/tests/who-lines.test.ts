import { describe, expect, it } from 'vitest';
import { fillFields, whoLines, whoTitleAbility } from '../src/ui/parity/who-lines';

const p = (handle: string, faction: string, level: number, discipline: number) => ({ handle, faction, level, discipline, onTeam: false });

describe('/who as client.dll prints it (0x621763d8, 0x625f9a50)', () => {
  it('prints a line per player, the faction in angle brackets when there is one, then the count', () => {
    const names: Record<number, string> = { 2: 'Awakened', 7: 'Hacker' };
    expect(whoLines({ players: [p('Neo', 'Zion Militia', 50, 7), p('WebScout', '', 12, 2)], tooMany: false }, (id) => names[id] ?? '')).toEqual([
      'Neo <Zion Militia> Level 50 Hacker', 'WebScout Level 12 Awakened', 'Found 2 players.',
    ]);
  });
  it('says when there were too many', () => {
    expect(whoLines({ players: [p('A', '', 1, 2)], tooMany: true }, () => 'Awakened')).toEqual(['A Level 1 Awakened', 'Too many names to display ... ', 'Found 1 players.']);
  });
  it('fills %s, %I and %1I in order and takes the ability from the low 12 bits', () => {
    expect(fillFields('%s has %I, %1I', ['x', 12345, 7])).toBe('x has 12,345, 7');
    expect(whoTitleAbility(0x12345007)).toBe(7);
  });
});
