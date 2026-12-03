import { describe, expect, it } from 'vitest';
import { AGENT_MIN_PLAYER_LEVEL, E2E_TARGET_LEVEL_GAP, killableAtLevel } from '../src/game/e2e-targets';

/** hds KillExperience.ForKill (retail experience.ComputeExperience), for the numbers the e2e-targets comment cites. */
function forKill(npcLevel: number, playerLevel: number, rank = 135): number {
  const xp = rank * Math.pow(3, (1 + npcLevel - playerLevel) / 7);
  const level = playerLevel !== 1 ? playerLevel - 1 : playerLevel;
  return Math.trunc(xp + (level * xp * 5 - xp));
}

describe('e2e kill targets', () => {
  it('skips the level 79 Crusader that took WebRunner from 10 to 50', () => {
    // the server log of the hang: "Kill of E Pluribus Neo Crusader (level 79, rank 1) paid 4101=358722675"
    expect(forKill(79, 10)).toBe(358722675);
    expect(killableAtLevel(79, 10)).toBe(false);
  });

  it('allows NPCs up to the gap above the character', () => {
    expect(killableAtLevel(10 + E2E_TARGET_LEVEL_GAP, 10)).toBe(true);
    expect(killableAtLevel(11 + E2E_TARGET_LEVEL_GAP, 10)).toBe(false);
    expect(killableAtLevel(3, 10)).toBe(true);
  });

  it('a kill at the gap stays far below the Agents\' level', () => {
    // level 10 needs 1,282,500 (proxy/DevServer.cs Level10Experience); a boss at the gap pays well under that
    expect(forKill(10 + E2E_TARGET_LEVEL_GAP, 10)).toBeLessThan(40000);
    expect(AGENT_MIN_PLAYER_LEVEL).toBe(50);
  });

  it('does not pick an NPC whose level has not arrived', () => {
    expect(killableAtLevel(undefined, 10)).toBe(false);
  });

  it('treats an unknown own level as 1', () => {
    expect(killableAtLevel(11, 0)).toBe(true);
    expect(killableAtLevel(12, undefined)).toBe(false);
  });
});
