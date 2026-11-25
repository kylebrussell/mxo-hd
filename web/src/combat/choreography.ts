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
import type { ClipEvent, EntityId, MoveSource, Vec3 } from './types';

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
  /** When the hit lands (ms from the entry's start): see `hitTime`. */
  hitAt: number;
  /** Where hitAt came from: an `ability_invoke` key, a hit/shot marker in the `.ana`, the reaction clip, or a fraction. */
  hitSource: HitSource;
  /** When the last clip of the entry ends (recoveries included), ms from the entry's start. */
  end: number;
  /** Moves referenced but missing from the database, and animation ids without a clip name. */
  missing: { moves: MoveRef[]; animIds: number[] };
  main?: IlMove;
}

/** Yaw (radians, 0 = +Z, increasing towards +X, the server's yaw byte direction) looking from a to b. */
export const yawTowards = (a: Vec3, b: Vec3) => Math.atan2(b[0] - a[0], b[2] - a[2]);

/** `.ana` events that mark the moment a blow or bullet lands: the reaction clip's hit/block sound or the shot impact. */
export const HIT_MARKER = /^\s*(mc\s+hit_|mc\s+block_|wc\s+shot_)/i;
/** The key the client reads for ability hits (62659db0). In 91 events of the 2,516 interlock clips. */
export const ABILITY_INVOKE = /ability_invoke/i;

export type HitSource = 'abilityInvoke' | 'marker' | 'reaction' | 'fraction' | 'none';

/**
 * When the hit lands inside the main exchange (ms from the exchange's start, before secondDelayMs for the defender
 * track), from the clips' `.ana` events when `events` knows them:
 *  1. the first `ability_invoke` key on the aggressor's clips (what the client uses, 62659db0);
 *  2. the first hit/block/shot marker (`mc hit_mf`, `wc shot_hf`, ...) on the track of the fighter who is hit:
 *     the defender for AHITS_*, the aggressor for AMISSES_DHITS, either for AHITS_DHITS and for moves with no outcome
 *     bit (opportunity attacks, specials). The install measures it:
 *     10,719 of 11,265 hit exchanges carry one; median 10 ms after the reaction clip starts (tools/probe-combat-events.ts);
 *  3. without events: the defender track's second clip (its reaction), else `fraction` of the exchange.
 */
export function hitTime(main: IlMove | undefined, fraction = 0.5, events?: (animId: number) => ClipEvent[] | undefined): number {
  return hitTiming(main, fraction, events).ms;
}

export function hitTiming(main: IlMove | undefined, fraction = 0.5, events?: (animId: number) => ClipEvent[] | undefined): { ms: number; source: HitSource; track?: 'aggressor' | 'defender' } {
  if (!main) return { ms: 0, source: 'none' };
  const first = (track: IlEvent[], re: RegExp): number | undefined => {
    let best: number | undefined;
    for (const e of track) {
      if ((e.kind !== 'anim' && e.kind !== 'refAnim') || !e.animId) continue;
      for (const ev of events?.(e.animId) ?? []) {
        if (!re.test(ev.text)) continue;
        const t = e.timeMs + ev.time * 1000;
        if (best === undefined || t < best) best = t;
      }
    }
    return best;
  };
  if (events) {
    const inv = first(main.aggressor, ABILITY_INVOKE);
    if (inv !== undefined) return { ms: Math.round(inv), source: 'abilityInvoke', track: 'aggressor' };
    // Moves without an outcome bit (opportunity attacks, specials such as ability moves) say nothing about who is
    // hit: the first marker on either track, the defender's first.
    const o = main.flagInfo.outcome;
    const d = o === undefined || o === 'AHITS_DMISSES' || o === 'AHITS_DHITS' ? first(main.defender, HIT_MARKER) : undefined;
    const a = o === undefined || o === 'AMISSES_DHITS' || o === 'AHITS_DHITS' ? first(main.aggressor, HIT_MARKER) : undefined;
    if (d !== undefined && (a === undefined || d <= a)) return { ms: Math.round(d), source: 'marker', track: 'defender' };
    if (a !== undefined) return { ms: Math.round(a), source: 'marker', track: 'aggressor' };
  }
  const reactions = main.defender.filter((e) => e.kind === 'anim' || e.kind === 'refAnim');
  if (reactions.length >= 2 && reactions[1].timeMs > 0) return { ms: reactions[1].timeMs, source: 'reaction', track: 'defender' };
  return { ms: Math.round(main.durationMs * fraction), source: 'fraction' };
}

export function planEntry(entry: RoundEntry, fighters: { first?: EntityId; second?: EntityId }, centre: Vec3, moves: MoveSource,
  opts: { hitFraction?: number } = {}): ChoreographyPlan {
  const eventsOf = moves.clipEvents ? (id: number) => moves.clipEvents!(id) : undefined;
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
  const ht = hitTiming(main, opts.hitFraction, eventsOf);
  const hitAt = mainAt + ht.ms + (ht.track === 'defender' ? entry.secondDelayMs : 0);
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
  const end = Math.max(mainEnd, mainEnd + (rA?.durationMs ?? 0), mainEnd + entry.secondDelayMs + (rB?.durationMs ?? 0));
  return { first, second, steps, mainAt, mainEnd, hitAt, hitSource: ht.source, end, missing, main };
}
