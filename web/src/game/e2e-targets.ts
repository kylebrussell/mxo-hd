/**
 * Which NPCs the e2e scenarios that kill one (?e2e=fight, ?e2e=worldmenu's corpse Search) may pick.
 *
 * A kill pays retail's experience.ComputeExperience (hds KillExperience.ForKill): rank multiplier x 3^((1 + NPC level -
 * player level) / 7) x 5 x (level - 1). Near WebRunner's home spot the nearest non-Agent NPC was often an E Pluribus Neo
 * Crusader, level 79 and rank 1 (boss, 135): 135 x 3^10 x 45 = 358,722,675 experience for a level-10 character, which
 * the server pays as a jump to level 50. At 50 the Richland Agents beside the home spot (MobBehaviour.HighLevelPlayersOnly,
 * AgentMinPlayerLevel 50) open fire on the next login and kill the character; dead, the server puts back every position
 * it sends (PlayerCharacter.parseAutoView: ControlActions.CanMove is false), about ten times a second, so the next
 * scenario on the same database (`base` after `fight` or `worldmenu`) never moved and timed out after 400 s.
 *
 * So a scenario only kills NPCs up to {@link E2E_TARGET_LEVEL_GAP} levels above the character: a level 20 boss pays a
 * level-10 character 135 x 3^(11/7) x 45, about 34,000, and a run never gets near 50.
 */

/** Levels above the character an NPC a scenario kills may be. */
export const E2E_TARGET_LEVEL_GAP = 10;

/** The level at which the Richland Agents attack a player (hds MobBehaviour.AgentMinPlayerLevel). */
export const AGENT_MIN_PLAYER_LEVEL = 50;

/**
 * Whether a scenario may kill an NPC of `npcLevel` with a character of `selfLevel`. An NPC whose level hasn't arrived
 * (no Level attribute yet) is not picked: it may be the level 79 one.
 */
export function killableAtLevel(npcLevel: number | undefined, selfLevel: number | undefined, gap = E2E_TARGET_LEVEL_GAP): boolean {
  if (npcLevel === undefined || !Number.isFinite(npcLevel)) return false;
  const self = selfLevel && selfLevel > 0 ? selfLevel : 1;
  return npcLevel <= self + gap;
}
