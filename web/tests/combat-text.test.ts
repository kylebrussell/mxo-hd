import { describe, expect, it } from 'vitest';
import { stackCombatText } from '../src/ui/combat';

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

describe('combat text colours for the canvas (HUD round 5)', () => {
  it('matches the .dmg CSS by kind, and the safe palette', async () => {
    const { combatTextColor } = await import('../src/ui/combat');
    expect(combatTextColor('outgoing', false)).toBe('#ffd040');
    expect(combatTextColor('incoming', false)).toBe('#ff7070');
    expect(combatTextColor('miss', false)).toBe('#c0c0c0');
    expect(combatTextColor('heal', false)).toBe('#85efa7');
    expect(combatTextColor('xp', false)).toBe('#a3ccff');
    expect(combatTextColor('incoming', true)).toBe('#e69f00');
    expect(combatTextColor('outgoing', true)).toBe('#f0e442');
    expect(combatTextColor('heal', true)).toBe('#56b4e9');
    expect(combatTextColor('xp', true)).toBe('#56b4e9');
    expect(combatTextColor('miss', true)).toBe('#c0c0c0');
  });
});
