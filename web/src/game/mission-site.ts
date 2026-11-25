/**
 * [missions] A generated mission site as the client can see it, for ?e2e=mission (./mission-e2e.ts): the elevator to
 * ride and the server's rule for leaving the area. Mirrors mxo-hd (read-only reference, build 36db113aa):
 *
 * - **The elevator** (MissionSites.Build): a site's car is a shaft of elevator doors (goids 417 / 419) standing on one
 *   x, z (ShaftKey rounds to 10 units); the floor's door is `elevatorDoor`, the shaft's lowest `lobbyDoor`. The
 *   briefing's area points (80 a3) are the lobby door's position, but from the data files' row, which can be another
 *   door with the same id (MissionSites.InShaft: 2800100d stands at 28800, 545, 14700 and 27800, 545, 13700): the
 *   measured car (MissionElevatorPoses, the street-access witness) was 28500, 545, 14400 in the a70a7ff96 run, 990
 *   units from the area point. So the car is looked for in a wider ring, and the server says which door is right:
 *   MissionElevatorTrips.Choose rides only for the witnessed lobby key (up) or floor key (down), at that floor's
 *   height within 200, and answers with the operator's elevator line (80 a1) 2 s before the ride.
 * - **The street guidance** (MissionStreetGuidance.Project): the 80 9e waypoint names the building's public door on
 *   the street, the lobby car once the player is in the lobby, the floor's door on the mission floor; a waypoint that
 *   names an elevator door is the server's own answer for that floor.
 * - **Leaving** (MissionProgress.IsExiting): a floor reached by a ride counts as left once the ride down commits
 *   (HasGeneratedDeparture); otherwise MissionExit.IsOutside / HasLeft: 6000 units (3D) or more from every waypoint
 *   (the floor's car) and exit (the lobby car), or (ground-floor and authored sites) within 600 of one.
 */
type V3 = readonly [number, number, number] | number[];

/** MissionExit.FarUnits: this far from every way out is out of the area. */
export const FAR_UNITS = 6000;
/** MissionExit.DoorRadiusUnits (HasLeft, sites without a ride). */
export const DOOR_RADIUS_UNITS = 600;
/** MissionElevatorTrips.Choose: a door rides only from within this of its floor's height. */
export const FLOOR_TOLERANCE = 200;
/**
 * The client's elevator door statics stand 145 below the server's rows for the same door (live, 36db113aa: lobby car
 * 0x4be00673 at y 0 in the client, 145 in the server's log and the briefing's area point; its floor door 800 vs 945).
 * The player's position is 95 above the floor, the server's door row 50 above the player.
 */
export const DOOR_BELOW_SERVER = 145;
/** MissionSites.ElevatorDoor1 / ElevatorDoor2. */
export const ELEVATOR_GOIDS = new Set([417, 419]);

export interface DoorLike { mxoId: number; goid: number; pos: V3 }

const dist3 = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const flat = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[2] - b[2]);

/** The doors of `door`'s shaft (same x, z within `tolerance`; the server's ShaftKey rounds to 10), bottom first. */
export function shaftOf<T extends DoorLike>(doors: readonly T[], door: T, tolerance = 20): T[] {
  const seen = new Set<number>();
  return doors.filter((d) => ELEVATOR_GOIDS.has(d.goid) && Math.abs(d.pos[0] - door.pos[0]) <= tolerance && Math.abs(d.pos[2] - door.pos[2]) <= tolerance)
    .filter((d) => !seen.has(d.mxoId) && !!seen.add(d.mxoId))
    .sort((a, b) => a.pos[1] - b.pos[1]);
}

/**
 * Elevator doors that may be the site's door on a floor at `floorY`, best first: one a waypoint names (the server's own
 * answer), then the nearest to the reference points (the briefing's area point for the lobby, the player on a floor).
 * Only doors within `radius` of a reference and FLOOR_TOLERANCE of the height.
 */
export function elevatorCandidates<T extends DoorLike>(doors: readonly T[], o: { floorY: number; near: readonly V3[]; named?: readonly number[]; radius?: number }): T[] {
  const radius = o.radius ?? 2500;
  const named = new Set(o.named ?? []);
  const seen = new Set<number>();
  const out: { d: T; score: number }[] = [];
  for (const d of doors) {
    if (!ELEVATOR_GOIDS.has(d.goid) || seen.has(d.mxoId) || Math.abs(d.pos[1] - o.floorY) > FLOOR_TOLERANCE) continue;
    const near = Math.min(...o.near.map((p) => flat(p, d.pos)));
    if (!(near <= radius) && !named.has(d.mxoId)) continue;
    seen.add(d.mxoId);
    out.push({ d, score: (named.has(d.mxoId) ? -1e9 : 0) + near });
  }
  return out.sort((a, b) => a.score - b.score).map((x) => x.d);
}

/** MissionExit.IsOutside: at least `far` (3D) from every reference point. */
export function isOutside(refs: readonly V3[], p: V3, far = FAR_UNITS): boolean {
  return refs.every((r) => dist3(r, p) >= far);
}

/** The nearest reference point's distance (3D). */
export function nearestRef(refs: readonly V3[], p: V3): number {
  return refs.length ? Math.min(...refs.map((r) => dist3(r, p))) : Infinity;
}

/**
 * Where to stand to be out of the area: from `from`, straight away from the reference points' centre (on the flat, at
 * `from`'s height), the first spot at least `far + margin` from all of them.
 */
export function leaveTarget(refs: readonly V3[], from: V3, o: { far?: number; margin?: number } = {}): [number, number, number] {
  const want = (o.far ?? FAR_UNITS) + (o.margin ?? 1500);
  if (!refs.length) return [from[0], from[1], from[2]];
  const cx = refs.reduce((s, r) => s + r[0], 0) / refs.length, cz = refs.reduce((s, r) => s + r[2], 0) / refs.length;
  let dx = from[0] - cx, dz = from[2] - cz;
  const len = Math.hypot(dx, dz);
  if (len < 1) { dx = 1; dz = 0; } else { dx /= len; dz /= len; }
  for (let t = 0; t <= 60000; t += 100) {
    const p: [number, number, number] = [from[0] + dx * t, from[1], from[2] + dz * t];
    if (isOutside(refs, p, want)) return p;
  }
  return [from[0] + dx * 60000, from[1], from[2] + dz * 60000];
}
