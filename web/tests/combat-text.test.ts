import { describe, expect, it } from 'vitest';
import { buffEntries, roundOutcome, stackCombatText } from '../src/ui/combat';

it('describes both hits on the last round against Watchman without declaring a loss', () => {
  expect(roundOutcome(9, 14, false)).toBe('Both hit');
  expect(roundOutcome(0, 14, false)).toBe('You took a hit');
  expect(roundOutcome(9, 0, false)).toBe('You hit');
  expect(roundOutcome(0, 0, false)).toBe('No hits');
});

describe('effect icons', () => {
  it('groups simultaneous modifiers and keeps the longest timer until its record is removed', () => {
    const short = { record: 1, stat: 1, kind: 0x56, ability: 17, value: 4, until: 1200 };
    const long = { ...short, record: 2, value: 2, until: 3200 };
    const permanent = { ...short, record: 3, value: 0, until: null };
    const negative = { ...short, record: 4, value: -1 };
    const other = { ...short, record: 5, ability: 18 };
    const icons = buffEntries([short, permanent, long, negative, other]);
    expect(icons.map(i => i.ability)).toEqual([17, 18]);
    expect(icons[0].records).toEqual([short, permanent, long, negative]);
    expect(icons[0].until).toBe(long.until);
    expect(buffEntries([short])[0].until).toBe(short.until);
    expect(buffEntries([permanent])[0].until).toBeNull();
    expect(buffEntries([])).toEqual([]);
  });
});

describe('floating combat text at a shared anchor', () => {
  it('makes room for simultaneous XP, heal, and damage at maximum text scale', () => {
    const height = 40 * 1.6 * 1.3;
    const xp = stackCombatText(400, height);
    const heal = stackCombatText(400, height, xp.nextBottom);
    const damage = stackCombatText(400, height, heal.nextBottom);
    expect(xp.bottom).toBe(400);
    expect(heal.bottom).toBeLessThan(xp.bottom - height);
    expect(damage.bottom).toBeLessThan(heal.bottom - height);
  });

  it('keeps a naturally separated line at its requested height', () => {
    const xp = stackCombatText(400, 20);
    expect(stackCombatText(350, 20, xp.nextBottom).bottom).toBe(350);
    expect(stackCombatText(400, 20).bottom).toBe(400);
  });
});
