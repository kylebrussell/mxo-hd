/**
 * Where play.html's base e2e starts its walk. The walk goes (+600, +400) from the start and the database keeps where it
 * stops, so on one database every run began 720 units further from the dev observer (WebWatcher, proxy/DevServer.cs).
 * After about five runs the walk, its nav samples (2,500 around) and their way back left the observer's view: the
 * server stopped relaying our moves to it, and the e2e's relay check failed with the observer's last position on an
 * upper floor of a sampled building (the coordinator's 5326 runs: 2,057–2,378 off). Steps that end elsewhere (a
 * collector trip to Downtown, a subway ride) did the same in one go.
 *
 * So the walk always starts from WebRunner's seeded spot beside the observer: back there with a hardline trip from
 * another district, or a move (the server takes any position: docs/STAGE2.md) from anywhere in Richland.
 */
export type V3 = [number, number, number];

/** WebRunner's seeded position in Mara (proxy/DevServer.cs), 300 units from WebWatcher's. */
export const E2E_HOME: V3 = [17020, 495, 2693];
/** Richland, and its Mara Central hardline (152), the hardline nearest the home spot. */
export const HOME_DISTRICT = 1;
export const HOME_HARDLINE = 152;

export type HomePlan = { go: 'stay' } | { go: 'move' } | { go: 'trip'; logical: number; hardline: number } | { go: 'none'; why: string };

/** What it takes to get home from where the session put us. */
export function homePlan(district: number | null | undefined, feet: readonly number[] | null | undefined, home: readonly number[] = E2E_HOME): HomePlan {
  if (!feet) return { go: 'none', why: 'no position (the Loading Area?)' };
  if (district == null) return { go: 'none', why: 'not in a city' };
  if (district !== HOME_DISTRICT) return { go: 'trip', logical: HOME_DISTRICT, hardline: HOME_HARDLINE };
  return Math.hypot(feet[0] - home[0], feet[1] - home[1], feet[2] - home[2]) < 1 ? { go: 'stay' } : { go: 'move' };
}
