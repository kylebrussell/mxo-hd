/**
 * Interlock choreography: turns one 121-byte round entry (src/net/combat.ts RoundEntry) into a timed plan of
 * placements, clips and camera events for the two fighters, using the ILDB moves it references.
 *
 * Timing model (client.dll 625f6580 schedules approach, transition, main exchange, recovery and timed result commands;
 * the exact client arithmetic is not traced, so this is the reading that fits mxo-hd's entries and the ILDB):
 *   t = 0                      both fighters start moving to centre + offset, facing each other (approach ms each)
 *   t = approach               each fighter's transition move (opening rounds: `Trans Stand-<style><tactic>`)
 *   t = main                   the paired exchange: AGGR track on the first slot, DEFE track on the second;
 *                              main = max over fighters of approach + transition duration; the second fighter's
 *                              events are delayed by secondDelayMs
 *   t = main + exchange        each fighter's recovery move, if any
 * mxo-hd sends approach 300 ms and duration = exchange + 1300 ms on opening rounds, 0 and the exchange's duration
 * otherwise; with the Self-Defense transitions (about 1,000 ms) both readings agree within the transition's length.
 * The first slot is the round's winner (the server swaps the slots when the defender wins).
 */
import type { IlCameraEvent, IlEvent, IlMove } from '../formats/ilb';
import type { MoveRef, RoundEntry } from '../net/combat';
import type { EntityId, MoveSource, Vec3 } from './types';

export type PlanStep =
  | { at: number; kind: 'place'; entity: EntityId; position: Vec3; yaw: number; overMs: number }
  | { at: number; kind: 'clip'; entity: EntityId; clip: string; animId: number; move: number; phase: Phase }
  | { at: number; kind: 'camera'; event: IlCameraEvent; move: number }
  | { at: number; kind: 'dilate'; duration: number; scale: number; move: number }
  | { at: number; kind: 'hit'; entity: EntityId };

export type Phase = 'transition' | 'main' | 'recovery';

export interface ChoreographyPlan {
  first?: EntityId; second?: EntityId;
  steps: PlanStep[];
  /** Main exchange start and end (ms from the entry's start). */
  mainAt: number; mainEnd: number;
  /** When the defender is hit (ms from the entry's start): see `hitTime`. */
  hitAt: number;
  /** Moves referenced but missing from the database, and animation ids without a clip name. */
  missing: { moves: MoveRef[]; animIds: number[] };
  main?: IlMove;
}

/** Yaw (radians, 0 = +Z, increasing towards +X, the server's yaw byte direction) looking from a to b. */
export const yawTowards = (a: Vec3, b: Vec3) => Math.atan2(b[0] - a[0], b[2] - a[2]);

/**
 * When the defender takes the hit inside the main exchange. The client times it with the `ability_invoke` key of the
 * aggressor's animation (62659db0), which lives in the `.ana` file, not the ILDB. Without that, use the defender
 * track's second clip (its reaction) when there is one, else `fraction` of the exchange.
 */
export function hitTime(main: IlMove | undefined, fraction = 0.5): number {
  if (!main) return 0;
  const reactions = main.defender.filter((e) => e.kind === 'anim' || e.kind === 'refAnim');
  if (reactions.length >= 2 && reactions[1].timeMs > 0) return reactions[1].timeMs;
  return Math.round(main.durationMs * fraction);
}

export function planEntry(entry: RoundEntry, fighters: { first?: EntityId; second?: EntityId }, centre: Vec3, moves: MoveSource,
  opts: { hitFraction?: number } = {}): ChoreographyPlan {
  const steps: PlanStep[] = [];
  const missing = { moves: [] as MoveRef[], animIds: [] as number[] };
  const look = (r: MoveRef) => {
    if (!r.id && !r.rid) return undefined;
    const m = moves.move(r.id, r.rid);
    if (!m) missing.moves.push(r);
    return m;
  };
  const add = (v: Vec3, o: [number, number, number]): Vec3 => [v[0] + o[0], v[1] + o[1], v[2] + o[2]];
  const posA = add(centre, entry.firstOffset), posB = add(centre, entry.secondOffset);
  const { first, second } = fighters;
  if (first !== undefined) steps.push({ at: 0, kind: 'place', entity: first, position: posA, yaw: yawTowards(posA, posB), overMs: entry.firstApproachMs });
  if (second !== undefined) steps.push({ at: 0, kind: 'place', entity: second, position: posB, yaw: yawTowards(posB, posA), overMs: entry.secondApproachMs });

  const clips = (entity: EntityId | undefined, track: IlEvent[], at: number, move: IlMove, phase: Phase) => {
    for (const e of track) {
      if (e.kind === 'anim' || e.kind === 'refAnim') {
        if (!e.animId) continue; // empty slot (2,437 references to id 0 in the shipped data)
        const clip = moves.clipName(e.animId);
        if (!clip) { missing.animIds.push(e.animId); continue; }
        if (entity !== undefined) steps.push({ at: at + e.timeMs, kind: 'clip', entity, clip, animId: e.animId, move: move.id ?? -1, phase });
      } else if (e.kind === 'camera') steps.push({ at: at + e.timeMs, kind: 'camera', event: e, move: move.id ?? -1 });
      else if (e.kind === 'dilateTime' && e.scale > 0) steps.push({ at: at + e.timeMs, kind: 'dilate', duration: e.duration, scale: e.scale, move: move.id ?? -1 });
    }
  };

  const tA = look(entry.firstTransition), tB = look(entry.secondTransition);
  if (tA) clips(first, tA.aggressor, entry.firstApproachMs, tA, 'transition');
  if (tB) clips(second, tB.aggressor, entry.secondApproachMs + entry.secondDelayMs, tB, 'transition');
  const mainAt = Math.max(entry.firstApproachMs + (tA?.durationMs ?? 0), entry.secondApproachMs + (tB?.durationMs ?? 0));
  const main = look(entry.animation);
  let mainEnd = mainAt;
  if (main) {
    clips(first, main.aggressor, mainAt, main, 'main');
    clips(second, main.defender, mainAt + entry.secondDelayMs, main, 'main');
    mainEnd = mainAt + main.durationMs;
  }
  const hitAt = mainAt + hitTime(main, opts.hitFraction);
  if (main && second !== undefined && (main.flagInfo.outcome === 'AHITS_DMISSES' || main.flagInfo.outcome === 'AHITS_DHITS')) {
    steps.push({ at: hitAt, kind: 'hit', entity: second });
  }
  if (main && first !== undefined && (main.flagInfo.outcome === 'AMISSES_DHITS' || main.flagInfo.outcome === 'AHITS_DHITS')) {
    steps.push({ at: hitAt, kind: 'hit', entity: first });
  }
  const rA = look(entry.firstRecovery), rB = look(entry.secondRecovery);
  if (rA) clips(first, rA.aggressor, mainEnd, rA, 'recovery');
  if (rB) clips(second, rB.aggressor, mainEnd + entry.secondDelayMs, rB, 'recovery');
  steps.sort((a, b) => a.at - b.at);
  return { first, second, steps, mainAt, mainEnd, hitAt, missing, main };
}
