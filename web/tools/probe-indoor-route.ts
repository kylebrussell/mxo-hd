/**
 * Read-only: the walk play.ts's e2e makes indoors, offline. Loads the outdoor .nav and interior INAV meshes around a
 * start (server convention, floor + 95), routes with NavWorld.route to the highest floor of an interior placement and
 * walks the route with NavWorld.move at walking speed (1/30 s steps), printing every region / floor change, the
 * blocked legs, and a few indoor sample points (for the live ?sector comparison). Prints only; writes nothing.
 *   npx vite-node tools/probe-indoor-route.ts [MxO folder] [world] x y z [sector placement]
 * Without a placement: lists the sector's interior placements under the start with their floor spans.
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseMetr, WORLDS } from '../src/formats/metr';
import { NavWorld, POSITION_ABOVE_FLOOR, floorAt, parseNav, type NavHit, type NavPolygon } from '../src/world/nav';
import { loadSectorNav } from '../src/world/interior-nav';

const root = (process.argv[2] || undefined) ?? process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const world = process.argv[3] ?? 'slums';
const [x0, y0, z0, sec, place] = process.argv.slice(4).map(Number);
const store = await AssetStore.open(new NodeFS(root));
const sectors = parseMetr(await store.readPath(WORLDS[world]));
const nav = new NavWorld();
const cache = new Map<number, Promise<NavPolygon[] | null>>();
for (const s of sectors) {
  if (Math.max(s.min[0] - x0, 0, x0 - s.max[0]) ** 2 + Math.max(s.min[2] - z0, 0, z0 - s.max[2]) ** 2 > 6000 ** 2) continue;
  if (!s.nav || !store.has(s.nav)) continue;
  const l = await loadSectorNav(store, s, parseNav(await store.read(s.nav)).regions, cache);
  nav.add(s, { regions: l.regions }, l.outdoorRegions, l.serverShift);
}
const desc = (h: NavHit | null) => h ? `sector ${h.sector.info.index} ${NavWorld.indoors(h) ? 'indoor' : 'outdoor'} region ${h.region} (server ${NavWorld.serverRegion(h)}) polygon ${h.polygon} floor ${h.floorY.toFixed(1)}` : 'off the mesh';
const f = (p: number[]) => p.map((v) => v.toFixed(1)).join(', ');
console.log(`${nav.sectors.length} sectors; start ${f([x0, y0, z0])}: ${desc(nav.locate(x0, y0, z0))}`);

if (Number.isNaN(place)) {
  for (const s of nav.sectors) {
    if (!Number.isNaN(sec) && s.info.index !== sec) continue;
    s.nav.regions.forEach((polys, g) => {
      if (g < s.outdoorRegions || !polys.length) return;
      const fl = polys.map((p) => { const cx = p.edges.reduce((a, e) => a + e.x, 0) / p.edges.length, cz = p.edges.reduce((a, e) => a + e.z, 0) / p.edges.length; return floorAt(p, cx, cz); });
      const lo = Math.min(...fl), hi = Math.max(...fl);
      if (hi - lo > 150) console.log(`  sector ${s.info.index} placement ${g - s.outdoorRegions} = region ${g}: ${polys.length} polygons, floors ${lo.toFixed(0)}..${hi.toFixed(0)}`);
    });
  }
  process.exit(0);
}

const target = nav.sectors.find((s) => s.info.index === sec)!;
const region = target.outdoorRegions + place;
const t0 = performance.now();
const r = nav.route([x0, y0, z0], (h) => (h.sector === target && h.region === region ? h.floorY : null), 60000);
if (!r) { console.log('no route'); process.exit(1); }
console.log(`route: ${r.polygons} polygons (searched ${r.searched}) in ${(performance.now() - t0).toFixed(0)} ms, to ${desc(r.end)}`);
let pos: [number, number, number] = [x0, y0, z0];
let last: NavHit | null = nav.locate(...pos);
nav.current = last;
const v = 450 / 30;
let blockedSteps = 0, legsBlocked = 0, steps = 0, lastFloor = Math.round(pos[1] - POSITION_ABOVE_FLOOR);
const samples: string[] = [];
for (const [wx, wz] of r.waypoints) {
  let moved = false;
  for (let i = 0; i < 600; i++) {
    const d = Math.hypot(wx - pos[0], wz - pos[2]);
    if (d < 0.5) { moved = true; break; }
    const k = Math.min(1, v / d);
    const m = nav.move(pos, [pos[0] + (wx - pos[0]) * k, pos[1], pos[2] + (wz - pos[2]) * k], 1 / 30);
    steps++;
    if (m.blocked) blockedSteps++;
    if (m.blocked && Math.hypot(m.pos[0] - pos[0], m.pos[2] - pos[2]) < 0.01) { pos = m.pos; break; }
    pos = m.pos;
    const fl = Math.round(pos[1] - POSITION_ABOVE_FLOOR);
    if (m.hit && (!last || m.hit.region !== last.region || m.hit.sector !== last.sector || Math.abs(fl - lastFloor) >= 100)) {
      console.log('  ->', f(pos), desc(m.hit));
      if (NavWorld.indoors(m.hit)) samples.push(f(pos));
      lastFloor = fl;
    }
    last = m.hit;
  }
  if (!moved) legsBlocked++;
}
console.log(`walked ${r.waypoints.length} waypoints in ${steps} steps (${(steps / 30).toFixed(1)} s at walking speed): ${legsBlocked} legs blocked, ${blockedSteps} steps slid along a wall`);
console.log('end', f(pos), desc(nav.locate(...pos)));
console.log('indoor samples', JSON.stringify(samples));
