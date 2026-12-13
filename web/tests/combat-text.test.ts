import { describe, expect, it } from 'vitest';
import { buffIcons, roundOutcome, stackCombatText } from '../src/ui/combat';

it('describes both hits on the last round against Watchman without declaring a loss', () => {
  expect(roundOutcome(9, 14, false)).toBe('Both hit');
  expect(roundOutcome(0, 14, false)).toBe('You took a hit');
  expect(roundOutcome(9, 0, false)).toBe('You hit');
  expect(roundOutcome(0, 0, false)).toBe('No hits');
});

describe('effect icons', () => {
  it('groups simultaneous modifiers and keeps the longest timer until its record is removed', () => {
    const short = { ability: 17, value: 4, until: 1200 };
    const long = { ability: 17, value: 2, until: 3200 };
    const permanent = { ability: 17, value: 0, until: null };
    const negative = { ...short, value: -1 };
    const other = { ...short, ability: 18 };
    expect(buffIcons([short, permanent, long, negative, other])).toEqual([permanent, negative, other]);
    expect(buffIcons([short, long])).toEqual([long]);
    expect(buffIcons([short])).toEqual([short]);
    expect(buffIcons([])).toEqual([]);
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
