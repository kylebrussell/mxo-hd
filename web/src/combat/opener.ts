/**
 * At-rest sneak openers (mxo-hd PR 1194, `SneakOpenerRound`): an instant opener landed outside combat (abilities 152,
 * 153, 286–289, 385–388) shows as ONE Close Combat round naming the opener's ILDB "Sneak Attacks" move (19593 Twist
 * Throw; 19601–19616 the "Failed Sneak v <style>" moves), through a combat view of its own:
 *
 *   create view (GOID 55) + init  ->  one round entry (opening 0: no approach, no transitions)  ->  after the move
 *   (+0.7 s) the final record and the view's delete  ->  each fighter's real pose again: `01 0c <yaw> <xyz>` (player
 *   view to observers), the own-view stance reset `28 <ctr> 40 <stance> 00 <ability> <xyz> <time>` (the fighter
 *   itself) and the NPC update `0e <STAND> <rotation> <xyz>`.
 *
 * No fight starts: no combat mode, no RPC 45, no interlock RPCs. The client plays the move's clips with interlock
 * placement and facing, then lets go of that pose and takes the resynced position and heading. The dive and running
 * moves (385 Diving Frankensteiner, 387 Running Bulldog) leave the caster where its root motion ends: the client
 * reports that spot as ordinary movement before the server re-sends the pose (docs/COMBAT.md, "Sneak openers").
 */
import type { IlMove } from '../formats/ilb';
import type { RoundEntry } from '../net/combat';
import type { MoveSource, Vec3 } from './types';

/** The ILDB group of the openers' moves (19590–19616 in the combat master). */
export const OPENER_GROUP = 'Sneak Attacks';

/**
 * Moves whose caster ends where its root motion takes it (mxo-hd PR 1194: 385 and 387). Every other opener puts the
 * fighters back: the server re-sends the positions it holds. By name: the client numbers moves by file order.
 */
export const OPENER_TRAVEL = new Set(['Diving Frankensteiner', 'Running Bulldog']);

/** The opener abilities the server presents this way (SneakOpenerRound.Openers). */
export const OPENER_ABILITIES = [152, 153, 286, 287, 288, 289, 385, 386, 387, 388];

/**
 * Whether a combat view's first entry is an at-rest opener rather than a fight's opening round: it names a "Sneak
 * Attacks" move and has no opening transitions (a fight's first round always has them: CombatPresentation.Round with
 * opening true). A queued opener inside a fight is a round of that fight, never a first entry.
 */
export function isOpenerEntry(e: RoundEntry, moves: MoveSource): IlMove | undefined {
  if (e.firstTransition.id || e.secondTransition.id) return undefined;
  const m = moves.move(e.animation.id, e.animation.rid);
  return m && m.groupName === OPENER_GROUP ? m : undefined;
}

/**
 * World displacement of a clip's root motion for a fighter facing `yaw` (radians, 0 = +Z, increasing towards +X):
 * the character's model rotation (yawQuat) applied to the model-space motion, horizontal only.
 */
export function rootTravel(motion: Vec3, yaw: number): Vec3 {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return [motion[0] * c + motion[2] * s, 0, -motion[0] * s + motion[2] * c];
}
