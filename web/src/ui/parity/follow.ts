/**
 * [parity] PARITY-GAPS #36: Follow, as client.dll's movement manager (0x629eca58) does it. The stock client offers it
 * three ways: "Follow" (`CFlw`, 0x3a000034) in a player's right-click menu (CharacterComponent::GetContextActions
 * 0x625af980 adds it first when CanFollow 0x6221dd60(target, -1) passes; the default-action sort lifts Details above it), `/follow [handle]` (0x6000005e, 0x62258c4b: a handle
 * that isn't around is "Target %s could not be found." 0x3a00002e), and the 3D menu's action handler (0x62023c67).
 *
 * CanFollow 0x6221dd60, each refusal printed as a system line (0x62224288 -> 0x6216a790):
 *   frozen by an admin            "You are frozen by an admin.  You cannot move." 0x3a0000d5
 *   no target                     "You must select a target to follow." 0x3a000029
 *   yourself                      "You cannot follow yourself." 0x3a00002c
 *   not a character               "Follow target is not a character." 0x3a000028
 *   no route                      "Follow target can not be reached." 0x3a00002b
 *   a hostile player              "This command does not work on hostile players." 0xc60027b9
 *   farther than the start range  "Follow target is too far away." 0x3a000027
 *     (FollowAllyMaxStartDistance 10000; FollowOpponentMaxStartDistance 400 for an opponent)
 * While following, every FollowTargetRepathTime (0.25 s) the route is renewed toward the target, and movement stops
 * within FollowTargetStopDistance (150) of it. Losing the target ends it with "Follow target could not be found."
 * (0x3a00002a, 0x62223064); a route that stops making progress with "Follow target can not be reached." (0x3a00002b,
 * 0x6222348e). Moving yourself cancels it. The cvars' defaults are registered at 0x627dac20..0x627dadac.
 */

export const FOLLOW_STR = {
  follow: 0x3a000034, frozen: 0x3a0000d5, noTarget: 0x3a000029, self: 0x3a00002c, notCharacter: 0x3a000028,
  unreachable: 0x3a00002b, hostile: 0xc60027b9, tooFar: 0x3a000027, lost: 0x3a00002a, namedNotFound: 0x3a00002e,
} as const;
const FALLBACK: Record<number, string> = {
  [FOLLOW_STR.follow]: 'Follow',
  [FOLLOW_STR.frozen]: 'You are frozen by an admin.  You cannot move.',
  [FOLLOW_STR.noTarget]: 'You must select a target to follow.',
  [FOLLOW_STR.self]: 'You cannot follow yourself.',
  [FOLLOW_STR.notCharacter]: 'Follow target is not a character.',
  [FOLLOW_STR.unreachable]: 'Follow target can not be reached.',
  [FOLLOW_STR.hostile]: 'This command does not work on hostile players.',
  [FOLLOW_STR.tooFar]: 'Follow target is too far away.',
  [FOLLOW_STR.lost]: 'Follow target could not be found.',
  [FOLLOW_STR.namedNotFound]: 'Target %s could not be found.',
};
type Str = (id: number) => string | undefined;
export const followStr = (id: number, str?: Str) => (str?.(id) ?? FALLBACK[id] ?? '').trim();

/** client.dll's cvar defaults (0x627dac20..). */
export const FOLLOW_CVARS = { repathTime: 0.25, stopDistance: 150, allyMaxStart: 10000, opponentMaxStart: 400 } as const;

export interface FollowTarget { view: number; kind: string; name: string; pos: readonly number[] | null | undefined; dead?: boolean; conditions?: number }
export interface FollowHost {
  /** The entity with that view, or undefined once it has left. */
  entity(view: number): FollowTarget | undefined;
  /** Our own view id (the server's) and feet. */
  selfView(): number;
  /** Our handle: `/follow <own name>` is "You cannot follow yourself.". */
  selfName?(): string;
  feet(): readonly number[] | null;
  /** A player we may fight (PvP or duel): client.dll's hostility test 0x62232b40. */
  hostile(t: FollowTarget): boolean;
  sys(text: string): void;
  str?: Str;
}

/** CanFollow (0x6221dd60 with distance -1): the refusal's string id, or null when the target may be followed. */
export function followRefusal(host: FollowHost, t: FollowTarget | undefined, view?: number | null): number | null {
  if (view != null && view === host.selfView()) return FOLLOW_STR.self;
  if (!t) return FOLLOW_STR.noTarget;
  if (t.view === host.selfView()) return FOLLOW_STR.self;
  if (t.kind !== 'player' && t.kind !== 'npc') return FOLLOW_STR.notCharacter;
  const f = host.feet();
  if (!t.pos || !f) return FOLLOW_STR.unreachable;
  const hostile = t.kind === 'player' && host.hostile(t);
  if (hostile) return FOLLOW_STR.hostile;
  const d = Math.hypot(t.pos[0] - f[0], t.pos[2] - f[2]);
  if (d > FOLLOW_CVARS.allyMaxStart) return FOLLOW_STR.tooFar;
  return null;
}

/** The follow state the frame loop asks each step. */
export class FollowController {
  view: number | null = null;
  private nextRepath = 0;
  private dir: [number, number] | null = null;
  private stuckSince = 0;
  private lastFeet: number[] | null = null;
  /** For checks: why the last follow ended. */
  ended: string | null = null;
  constructor(private host: FollowHost) {}

  get active() { return this.view != null; }

  /** CanFollow for the 3D menu's Follow: no line printed. */
  canFollow(view: number): boolean { return followRefusal(this.host, this.host.entity(view)) == null; }

  /** Starts following `view` (true), or prints CanFollow's refusal (false). */
  start(view: number | null): boolean {
    const t = view != null ? this.host.entity(view) : undefined;
    const refusal = followRefusal(this.host, t, view);
    if (refusal != null) { this.host.sys(followStr(refusal, this.host.str)); return false; }
    this.view = view; this.nextRepath = 0; this.dir = null; this.stuckSince = 0; this.lastFeet = null; this.ended = null;
    return true;
  }

  /** `/follow <handle>`: a nearby character by name, else "Target %s could not be found.". */
  startByName(name: string, entities: Iterable<FollowTarget>): boolean {
    const lc = name.toLowerCase();
    if (this.host.selfName && lc === this.host.selfName().toLowerCase()) return this.start(this.host.selfView());
    const t = [...entities].find((e) => (e.kind === 'player' || e.kind === 'npc') && e.name.toLowerCase() === lc);
    if (!t) { this.host.sys(followStr(FOLLOW_STR.namedNotFound, this.host.str).replace('%s', () => name)); return false; }
    return this.start(t.view);
  }

  stop(reason = 'stopped') { if (this.view == null) return; this.view = null; this.dir = null; this.ended = reason; }

  /**
   * One movement step: the unit direction (x, z) to walk, or null to stand. `now` in seconds. Ends the follow with
   * the stock lines when the target is lost or the route makes no progress for a second.
   */
  step(now: number): [number, number] | null {
    if (this.view == null) return null;
    const t = this.host.entity(this.view);
    const f = this.host.feet();
    if (!t || !t.pos || t.dead) { this.host.sys(followStr(FOLLOW_STR.lost, this.host.str)); this.stop('lost'); return null; }
    if (!f) return null;
    const dx = t.pos[0] - f[0], dz = t.pos[2] - f[2], d = Math.hypot(dx, dz);
    if (d <= FOLLOW_CVARS.stopDistance) { this.dir = null; this.stuckSince = 0; this.lastFeet = [...f]; return null; }
    if (now >= this.nextRepath || !this.dir) { this.dir = [dx / d, dz / d]; this.nextRepath = now + FOLLOW_CVARS.repathTime; }
    // no progress while trying to move: a wall between us
    if (this.lastFeet && Math.hypot(f[0] - this.lastFeet[0], f[2] - this.lastFeet[2]) < 0.5) {
      if (!this.stuckSince) this.stuckSince = now;
      else if (now - this.stuckSince > 1) { this.host.sys(followStr(FOLLOW_STR.unreachable, this.host.str)); this.stop('unreachable'); return null; }
    } else this.stuckSince = 0;
    this.lastFeet = [...f];
    return this.dir;
  }
}

/** The page's one follow controller (play.ts sets it), for the slash command and the 3D menu. */
export const following: { current: FollowController | null } = { current: null };
