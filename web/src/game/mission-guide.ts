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
}

const distance = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const sameFloor = (a: V3, b: V3) => Math.abs(a[1] - b[1]) < 250;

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
  if (length < 50 || length > 20000 || !sameFloor(from, to)) return step;
  const visible = (p: V3) => nav.clearance(from, p[0] - from[0], p[2] - from[2]) + 5 >= distance(from, p);
  if (visible(to)) return step;
  const start = nav.locate(...from), end = nav.locate(...to);
  if (!start || !end) return step;
  const cached = paths.get(nav), now = performance.now();
  const path = cached && cached.start === start.poly && cached.end === end.poly && cached.until > now
    ? cached.route
    : nav.route(from, h => h.poly === end.poly ? Infinity : null, NavWorld.indoors(start) ? 1600 : 4200, undefined,
      h => Math.abs(h.floorY + 95 - from[1]) < 250);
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
  const open = ms.openObjectives().filter(o => o.phase === ms.phase);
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
