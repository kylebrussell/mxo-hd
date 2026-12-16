import { NavWorld } from '../world/nav';
import { PASSABLE, type ObjectIndex } from '../world/objects';
import type { MissionNpc, MissionState } from './missions';

type V3 = [number, number, number];
export interface MissionStep {
  label: string;
  pos: V3;
  npc?: MissionNpc;
  floor?: number;
  panelId?: number;
  /** A short turn or door on the way to the named destination. */
  via?: string;
  /** A street leg may climb a ramp between different elevations. */
  street?: boolean;
}

const distance = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const sameFloor = (a: V3, b: V3) => Math.abs(a[1] - b[1]) < 250;

// Welcome's fixed site in Richland. Follow the street out of Uriah and up the
// ramp in short legs that fit the streamed nav neighbourhood. Rejoin at the
// nearest stretch after a detour, jump or reconnect.
const uriahRoad: V3[] = [
  [12300, -705, 59700], [11500, -705, 57700], [22500, -705, 57700],
  [22500, -715, 43000], [32600, -715, 43000], [32600, 85, 35000],
  [46300, 85, 35000], [59700, 95, 34300],
];

function welcomeRoute(from: V3): MissionStep | null {
  let best = Infinity, next = 1;
  for (let i = 1; i < uriahRoad.length; i++) {
    const [x, , z] = uriahRoad[i - 1], end = uriahRoad[i];
    const dx = end[0] - x, dz = end[2] - z;
    const t = Math.max(0, Math.min(1, ((from[0] - x) * dx + (from[2] - z) * dz) / (dx * dx + dz * dz)));
    const gap = Math.hypot(from[0] - x - t * dx, from[2] - z - t * dz);
    if (gap <= best) {
      best = gap;
      // Advance by remaining distance along the street. A radial threshold
      // would send players back to the same corner as they turn across it.
      next = gap < 450 && (1 - t) * Math.hypot(dx, dz) < 220 ? i + 1 : i;
    }
  }
  if (next >= uriahRoad.length || distance(from, uriahRoad.at(-1)!) < 1800) return null;
  return { label: next === 5 ? 'Up the ramp' : 'Follow the street', pos: uriahRoad[next], street: true };
}

function welcomeSite(b: { sector: number; areaA: V3 } | null | undefined) {
  return b?.sector === 405 && b.areaA[0] === 59700 && b.areaA[2] === 33600;
}

/** Leave the full list in the journal. The tracker, use action and map share a target. */
export function trackedObjectives(ms: MissionState) {
  const open = ms.openObjectives().filter(o => o.phase === ms.phase);
  return welcomeSite(ms.active?.briefings.at(-1)) ? open.sort((l, r) => l.goal - r.goal).slice(0, 1) : open;
}

// NavWorld.route ignores leaf state. Reuse the polygon chain while walking
// within the same polygon, and recheck line of sight every update.
const paths = new WeakMap<NavWorld, {
  start: object; end: object; route: ReturnType<NavWorld['route']>; until: number;
}>();

/** Keep the next marker on the walkable side of a wall. The nav search crosses
 * closed doors, but actual walking clearance stops at the leaf. */
export function approach(nav: NavWorld, objects: ObjectIndex, from: V3, step: MissionStep): MissionStep {
  const to = step.pos;
  const length = distance(from, to);
  const street = step.street;
  if (length < 50 || length > 20000 || (!street && !sameFloor(from, to))) return step;
  const visible = (p: V3) => nav.clearance(from, p[0] - from[0], p[2] - from[2]) + 5 >= distance(from, p);
  if (visible(to)) return step;
  const start = nav.locate(...from), end = nav.locate(...to);
  if (!start || !end) return step;
  const cached = paths.get(nav), now = performance.now();
  const path = cached && cached.start === start.poly && cached.end === end.poly && cached.until > now
    ? cached.route
    : nav.route(from, h => h.poly === end.poly ? Infinity : null, NavWorld.indoors(start) ? 1600 : 4200, undefined,
      h => street ? !NavWorld.indoors(h) : Math.abs(h.floorY + 95 - from[1]) < 250);
  if (!cached || path !== cached.route || cached.until <= now) {
    paths.set(nav, { start: start.poly, end: end.poly, route: path, until: now + (path ? 5000 : 1000) });
  }
  if (!path) return step;
  let point = from;
  for (let i = path.waypoints.length - 1; i >= 0; i--) {
    const [x, z] = path.waypoints[i];
    const p: V3 = [x, from[1], z];
    if (visible(p)) { point = p; break; }
  }
  const door = objects.doorsNear(point[0], from[1] - 95, point[2], 130, 150)
    .find(o => !PASSABLE.has(objects.doorState(o) ?? -1) && visible([o.pos[0], from[1], o.pos[2]]));
  if (door) return { ...step, via: 'Door', pos: [door.pos[0], from[1], door.pos[2]] };
  if (point !== from) point[1] = (nav.locate(...point)?.floorY ?? from[1] - 95) + 95;
  return distance(from, point) < 40 ? step : { ...step, via: 'Turn', pos: point };
}

/** Briefing coordinates and waypoint flags sit 145 cm above each floor.
 * The walker and NPC coordinates are 95 cm above it. */
export function missionStep(ms: MissionState, nav: NavWorld, objects: ObjectIndex, from: V3): MissionStep | null {
  const a = ms.active;
  if (!a && !ms.exitBriefing) return null;
  const current = a ? a.briefings.at(-1) : ms.exitBriefing, previous = a?.briefings.at(-2);
  const wp = a && ([...a.waypoints.values()].find(w => !current || w.door >>> 20 === current.sector) ?? a.waypoints.get(0));
  const open = trackedObjectives(ms);
  const here = nav.locate(...from);
  const indoors = here && NavWorld.indoors(here);
  // A courier's next briefing can arrive at the apartment door, while the
  // player is still upstairs in the previous building.
  const exiting = indoors && previous && previous.sector === here.sector.info.index &&
    current?.sector !== previous.sector && distance(from, previous.areaA) < 6000;
  const b = exiting ? previous : current;
  const leaving = !a || exiting || (!open.length && [...a.objectives.values()].some(o => o.phase === ms.phase && o.doneAt != null));
  const go = (s: MissionStep) => approach(nav, objects, from, s);
  if (b && (leaving || (wp && !sameFloor(b.areaA, wp.pos)))) {
    const [x, y, z] = b.areaA;
    const entrance: V3 = [x, y - 50, z];
    const nearBuilding = indoors && here.sector.info.index === b.sector && distance(from, entrance) < 6000;
    if (!a && !nearBuilding) return null;
    if (!nearBuilding && !leaving) {
      // After reconnect the server only restores the current briefing. Find
      // the local car if we are still in another building above its lobby.
      if (indoors && here.sector.info.index !== b.sector) {
        const car = objects.elevatorDoorsNear(from[0], from[2], 3500, from[1] - 95).find(d => d.o.sector === here.sector.info.index)?.o;
        if (car) {
          const panel = objects.usableNear(car.pos[0], car.pos[1], car.pos[2], 400, 190).find(u => u.kind === 'panel')?.o;
          const lobby = panel && objects.elevatorShaft(panel)[0];
          if (lobby && !sameFloor(lobby.panel.pos, from)) return go({
            label: 'Elevator · Floor ' + lobby.button, floor: lobby.button, panelId: panel?.mxoId,
            pos: [car.pos[0], car.pos[1] + 95, car.pos[2]],
          });
          // The previous briefing is unavailable. A public exit crosses
          // between the interior and street on opposite sides of a door.
          for (const door of objects.doorsNear(from[0], from[1] - 95, from[2], 3200, 120)) {
            const [dx, , dz] = door.pos, nx = 115 * Math.sin(door.yaw), nz = 115 * Math.cos(door.yaw);
            const front = nav.locate(dx + nx, from[1], dz + nz), back = nav.locate(dx - nx, from[1], dz - nz);
            if (front && back && NavWorld.indoors(front) !== NavWorld.indoors(back)) {
              return go({ label: 'Exit', pos: [dx, from[1], dz] });
            }
          }
        }
      }
      if (!indoors && welcomeSite(b)) {
        const leg = welcomeRoute(from);
        if (leg) return go(leg);
        if (distance(from, entrance) < 400) {
          const door = objects.doorsNear(x, entrance[1] - 95, z, 100, 150)[0];
          if (door && PASSABLE.has(objects.doorState(door) ?? -1)) {
            return go({ label: 'Enter the lobby', pos: [x, entrance[1], z - 200] });
          }
          return { label: 'Open the door', pos: entrance };
        }
      }
      return go({ label: 'Entrance', pos: entrance });
    }
    if (leaving && sameFloor(from, entrance)) return go({ label: 'Exit', pos: entrance });
    const goal = leaving ? entrance : wp!.pos;
    if (!sameFloor(from, goal)) {
      const [lx, , lz] = b.areaB;
      const lift = objects.elevatorDoorsNear(lx, lz, 3500, from[1] - 95).find(d => d.o.sector === b.sector)?.o;
      if (lift) {
        const [dx, dy, dz] = lift.pos;
        const panel = objects.usableNear(dx, dy, dz, 400, 190).find(u => u.kind === 'panel')?.o;
        const floor = panel && objects.elevatorShaft(panel).find(f => sameFloor(f.panel.pos, goal))?.button;
        const inside = panel && PASSABLE.has(objects.doorState(lift) ?? -1) && distance(from, lift.pos) < 350;
        const pos: V3 = inside ? panel.pos : [dx, dy + 95, dz];
        return go({ label: floor ? 'Elevator · Floor ' + floor : 'Elevator', pos, floor, panelId: panel?.mxoId });
      }
    }
  }
  const candidates = open.map(o => ms.npcFor(o)).filter((n): n is MissionNpc & { pos: V3 } =>
    !!n?.pos && sameFloor(n.pos, from));
  const score = (n: MissionNpc & { pos: V3 }) => distance(n.pos, from) + (ms.world?.canReach?.(from, n.pos) ? 0 : 600);
  const npc = candidates.sort((l, r) => score(l) - score(r))[0];
  if (npc) return go({ label: npc.name, pos: npc.pos, npc });
  if (!wp || leaving) return null;
  return go({ label: 'Mission', pos: [wp.pos[0], wp.pos[1] - 50, wp.pos[2]] });
}
