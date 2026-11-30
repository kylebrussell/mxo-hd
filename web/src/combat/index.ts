/**
 * Stage 6 combat, for the host (play.ts) to plug in:
 *
 *   const moves = await loadInterlock(store);                      // master ILDB + animations.tbl, ~9 MB
 *   const combat = new CombatController({ moves, entities, sinks: { anim, place, fx, audio, camera, hud } });
 *   const parts = { [GOID_IL_COMBAT_HANDLER]: combatParts };       // pass in views.ts ViewContext.parts
 *   client.on(e => {
 *     if (e.t === 'rpc' && e.src === 'self') combat.rpcRecord(unhex(e.hex));
 *     if (e.t === 'view' && e.src === 'self') { const list = unhex(e.hex);
 *       for (const ev of parseViewList(list, { goidOf, hints, parts }).events) combat.view(combatEventsFromView(ev, list)); }
 *   });
 *   character.onClipEvent = (cmd) => combat.clipEvent(entityId, cmd);   // .ana event strings -> FX / sounds
 *
 * Encoders for the player's actions (target, close combat, tactic, withdraw, ability use, stance) are in
 * src/net/combat.ts.
 */
import { AssetStore } from '../assets';
import { COMBAT_MASTER_RID, InterlockLibrary, parseAnimationTable, parseIldb } from '../formats/ilb';
export { ClipEventCache, withClipEvents } from './clip-events';
import type { AnimationTable } from '../formats/ilb';
import type { MoveSource } from './types';

export * from './types';
export { CombatController, resultNames, conditionNames } from './controller';
export { planEntry, hitTime, hitTiming, yawTowards, HIT_MARKER, ABILITY_INVOKE } from './choreography';
export type { HitSource } from './choreography';
export type { ChoreographyPlan, PlanStep } from './choreography';
export { chooseExchange, openingTransition, outcomeCode, TACTIC_LETTER } from './exchange';

/** animations.tbl (resource/Characters/animations.tbl). */
export const ANIMATIONS_TBL_RID = 0x2400002d;

/** A MoveSource from the shipped data: the combat master ILDB and the animation table. */
export async function loadInterlock(store: AssetStore): Promise<MoveSource & { library: InterlockLibrary; table: AnimationTable }> {
  // docs/PERF.md "Laptop load": moves parsed when a fight first uses them (2 s of main thread at character select on a
  // 4-core laptop when all 25,695 were parsed up front)
  const library = new InterlockLibrary().add(COMBAT_MASTER_RID, parseIldb(await store.read(COMBAT_MASTER_RID), { lazy: true }));
  const table = parseAnimationTable(await store.read(ANIMATIONS_TBL_RID));
  return { library, table, move: (id, rid) => library.move(id, rid), clipName: (id) => table.names.get(id) };
}
