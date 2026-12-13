/**
 * An elevator ride's arrival height, whichever of the server's two answers to 81 40 comes first (docs/SESSION.md):
 *
 *   - the ding, `81 42 … <region> <sector>`: play.ts moves us by the height between the two floors' panels;
 *   - the own-view teleport (`02 00 01 1c …`, MissionProxyIntroduction.Arrival in Elevators.ChooseFloor) with the
 *     server's absolute position on the new floor.
 *
 * Both are queued in the same flush, but they reach us as two records (an RPC and an object message) in either order.
 * Adding the floor step on the ding after the teleport had already put us on the new floor moved us two floors (the
 * 800-unit ride of the final sweep). So the ding no longer adds to wherever we are: it puts us at the ride's start
 * height plus the step, and when the server's position already arrived at that floor, the server's height stands.
 *
 *   const ride = new ElevatorRide();
 *   ride.begin(feet[1]);                 // 81 40 sent
 *   ride.server(p[1]);                   // own-view position applied (any order)
 *   feet[1] = ride.arrive(feet[1], dy);  // 81 42
 */
export class ElevatorRide {
  /** The feet height when the floor was picked; null when no ride is under way. */
  private start: number | null = null;
  /** The server's last own-view height since the pick. */
  private serverY: number | null = null;

  /** Within this of the destination, the server's height is the destination floor (a floor step is 400 or more). */
  constructor(private readonly tolerance = 100) {}

  get riding() { return this.start !== null; }

  /** 81 40 sent: the ride starts from this height. */
  begin(feetY: number) { this.start = feetY; this.serverY = null; }

  /** The server set our position (own view) during the ride. */
  server(y: number) { if (this.start !== null) this.serverY = y; }

  /**
   * The ding: the feet height on the new floor, `dy` (destination panel minus source panel) above the ride's start.
   * Idempotent: if the server's position is already on that floor, it is kept as it is.
   */
  arrive(feetY: number, dy: number): { y: number; source: 'server' | 'step' } {
    const base = this.start ?? feetY;
    const target = base + dy;
    const s = this.serverY;
    this.start = null; this.serverY = null;
    if (s !== null && Math.abs(s - target) <= this.tolerance) return { y: s, source: 'server' };
    return { y: target, source: 'step' };
  }

  /** A ride that ended without a ding (closed panel, world change). */
  cancel() { this.start = null; this.serverY = null; }
}

/** Mission markers use the server door's origin (+145), the client panel sits at +128.
 * Match a nearby shaft in the marker's sector only. Buttons count from the bottom, including basements. */
export function missionFloor(panel: { sector: number; pos: number[] }, waypoint?: { door: number; pos: number[] }) {
  return !!waypoint && (waypoint.door >>> 20) === panel.sector &&
    Math.abs(panel.pos[1] - waypoint.pos[1]) < 100 &&
    Math.hypot(panel.pos[0] - waypoint.pos[0], panel.pos[2] - waypoint.pos[2]) < 3500;
}
