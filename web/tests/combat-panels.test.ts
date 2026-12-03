import { describe, expect, it } from 'vitest';
import { COMBAT_ACTIONS_RECT, combatPanelMounted, forwardCombatLogToSystem, type CombatPanelId } from '../src/ui/uia/combat-panels';

describe('stock HUD combat panel lifecycle (client.dll 0x6219f1c7 / 0x621a090e)', () => {
  const ids: CombatPanelId[] = ['combat-log', 'combat-round', 'combat-buffs', 'combat-actions'];

  it('keeps all four panels mounted on the CSS fallback HUD', () => {
    for (const id of ids) {
      expect(combatPanelMounted(id, false, false)).toBe(true);
      expect(combatPanelMounted(id, false, true)).toBe(true);
    }
  });

  it('omits combat-log and the HTML tactics bar on the stock .uia HUD (Interlock.uia replaces it)', () => {
    expect(combatPanelMounted('combat-log', true, false)).toBe(false);
    expect(combatPanelMounted('combat-log', true, true)).toBe(false);
    expect(combatPanelMounted('combat-actions', true, false)).toBe(false);
    expect(combatPanelMounted('combat-actions', true, true)).toBe(false);
    expect(combatPanelMounted('combat-buffs', true, false)).toBe(true);
    expect(combatPanelMounted('combat-round', true, false)).toBe(true);
  });

  it('forwards combat lines to System chat while suppressing raw modifier debug lines', () => {
    expect(forwardCombatLogToSystem('buffl')).toBe(false);
    for (const cls of ['sys', 'round', 'hit', 'got', 'miss', 'buff']) {
      expect(forwardCombatLogToSystem(cls)).toBe(true);
    }
  });

  it('sizes the interlock tactics bar above the compass with room for its buttons', () => {
    expect(COMBAT_ACTIONS_RECT.w).toBeGreaterThanOrEqual(400);
    expect(COMBAT_ACTIONS_RECT.h).toBeGreaterThanOrEqual(28);
  });
});
