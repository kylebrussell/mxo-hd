/**
 * Read-only: the e2e's indoor route (src/world/objects-e2e.ts) walked offline the way play.ts walkTo walks it (a step
 * of speed × dt towards each waypoint, dt varying like timers do), with every door treated as open, for many step
 * sizes and start points, to find legs that stop short and why. Prints only.
 *   npx vite-node tools/probe-flaky-leg.ts [MxO folder] [x y z]
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseMetr, WORLDS } from '../src/formats/metr';
import { NavWorld, parseNav, type NavPolygon } from '../src/world/nav';
import { loadSectorNav } from '../src/world/interior-nav';
import { climbingInterior } from '../src/world/objects-e2e';

const root = (process.argv[2] || undefined) ?? process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const start = process.argv.length >= 6 ? process.argv.slice(3, 6).map(Number) as [number, number, number] : [17620, 495, 3093] as [number, number, number];
const store = await AssetStore.open(new NodeFS(root));
const sectors = parseMetr(await store.readPath(WORLDS.slums));
const nav = new NavWorld();
const cache = new Map<number, Promise<NavPolygon[] | null>>();
for (const s of sectors) {
  if (Math.max(s.min[0] - start[0], 0, start[0] - s.max[0]) ** 2 + Math.max(s.min[2] - start[2], 0, start[2] - s.max[2]) ** 2 > 6000 ** 2) continue;
  if (!s.nav || !store.has(s.nav)) continue;
  const l = await loadSectorNav(store, s, parseNav(await store.read(s.nav)).regions, cache);
  nav.add(s, { regions: l.regions }, l.outdoorRegions);
}
const target = climbingInterior(nav, start)!;
const inTarget = (h: { sector: { info: { index: number } }; region: number }) => h.sector.info.index === target.sector && h.region === target.region;
const f = (p: number[]) => p.map((v) => v.toFixed(1)).join(', ');

/** walkTo: steps of speed*dt, stuck after 9 steps (cumulative) that moved under 0.05. */
function walkTo(pos: [number, number, number], x: number, z: number, dts: () => number) {
  let stuck = 0, blockedSteps = 0;
  for (let i = 0; i < 5000; i++) {
    const d = Math.hypot(x - pos[0], z - pos[2]);
    if (d < 0.5) break;
    const dt = dts();
    const v = Math.min(d, 450 * dt);
    const before = [...pos];
    const m = nav.move(pos, [pos[0] + ((x - pos[0]) / d) * v, pos[1], pos[2] + ((z - pos[2]) / d) * v], dt);
    pos = m.pos;
    if (m.blocked) blockedSteps++;
    if (Math.hypot(pos[0] - before[0], pos[2] - before[2]) < 0.05 && ++stuck > 8) break;
  }
  return { pos, blockedSteps };
}

const results: Record<string, number> = {};
const shortLegs = new Map<string, number>();
for (const dtBase of [0.025, 0.03, 0.04, 0.05, 0.07, 0.1]) {
  for (let seed = 0; seed < 8; seed++) {
    let r = seed * 9301 + 49297;
    const rnd = () => { r = (r * 9301 + 49297) % 233280; return r / 233280; };
    const dts = () => Math.min(0.1, dtBase * (0.6 + 0.8 * rnd()));
    nav.current = null; nav.vy = 0;
    let pos: [number, number, number] = [...start];
    const entry = nav.route(pos, (h) => (inTarget(h) ? Infinity : null), 60000)!;
    let short = 0;
    const walk = (legs: [number, number][]) => { for (let li = 0; li < legs.length; li++) {
      const [wx, wz] = legs[li];
      const from = [...pos];
      const w = walkTo(pos, wx, wz, dts);
      pos = w.pos;
      const miss = Math.hypot(pos[0] - wx, pos[2] - wz);
      if (miss >= 2) {
        short++;
        const k = `${f(from)} -> ${wx.toFixed(0)},${wz.toFixed(0)} stopped at ${f(pos)} (${miss.toFixed(1)} short, ${w.blockedSteps} blocked steps)`;
        shortLegs.set(k, (shortLegs.get(k) ?? 0) + 1);
      }
    } };
    walk(entry.waypoints);
    const up = nav.route(pos, (h) => (inTarget(h) ? h.floorY : null), 60000, undefined, inTarget);
    if (up) walk(up.waypoints); else short += 1000;
    const top = nav.locate(pos[0], pos[1], pos[2]);
    if (!top || !inTarget(top) || top.floorY < target.hi - 1) short += 100;
    results[`dt ${dtBase} seed ${seed}`] = short;
  }
}
console.log(`target sector ${target.sector} region ${target.region}`);
console.log(`runs ${Object.keys(results).length}, legs stopped short in total ${Object.values(results).reduce((a, b) => a + b, 0)} (+100 per run that missed the top floor)`);
for (const [k, n] of shortLegs) console.log(`  ${n}x ${k}`);

// The stuck leg: what is on either side of it.
const desc = (p: number[]) => { const h = nav.locate(p[0], p[1], p[2]); return h ? `sector ${h.sector.info.index} region ${h.region}${NavWorld.indoors(h) ? ' (indoor)' : ''} polygon ${h.polygon} floor ${h.floorY.toFixed(1)}` : 'off the mesh'; };
for (const [k] of shortLegs) {
  const m = /^(.*) -> (\S+),(\S+) stopped at (\S+), (\S+), (\S+) /.exec(k)!;
  const from = m[1].split(', ').map(Number), to = [+m[2], 495, +m[3]], at = [+m[4], +m[5], +m[6]];
  console.log('leg', k.slice(0, 60));
  console.log('  from', desc(from)); console.log('  stop', desc(at)); console.log('  to  ', desc(to));
  for (let t = 0; t <= 1.0001; t += 0.1) { const p = [at[0] + (to[0] - at[0]) * t, 495, at[2] + (to[2] - at[2]) * t]; console.log(`   ${t.toFixed(1)} ${f(p)}: ${desc(p)}`); }
  const h = nav.locate(at[0], at[1], at[2])!;
  console.log('  stop polygon edges:', JSON.stringify(h.poly.edges.map((e) => ({ x: +(e.x + h.sector.originX).toFixed(1), z: +(e.z + h.sector.originZ).toFixed(1), link: e.region }))));
  break;
}

// One step from the stop, with the crossing's candidates logged.
if (process.env.TRACE) {
  const at: [number, number, number] = [18619.1, 495, 3947.5];
  nav.current = null;
  const lf = nav.locateFeet.bind(nav);
  (nav as any).locateFeet = (x: number, feet: number, z: number, max?: number, ex?: NavPolygon) => {
    const r = lf(x, feet, z, max, ex);
    console.log(`  locateFeet(${x.toFixed(2)}, ${feet.toFixed(1)}, ${z.toFixed(2)}, ${max}, exclude ${ex ? 'yes' : 'no'}) -> ${r ? `region ${r.region} polygon ${r.polygon} floor ${r.floorY.toFixed(1)}` : 'null'}`);
    return r;
  };
  const cr = (nav as any).crossable.bind(nav);
  (nav as any).crossable = (from: any, e: any, to: any, x: number, feet: number, z: number) => { const r = cr(from, e, to, x, feet, z); console.log(`  crossable(edge link ${e.region}, from polygon ${from.polygon} -> ${to.polygon}) = ${r}`); return r; };
  const d = Math.hypot(10, -17.5);
  const m = nav.move(at, [at[0] + 10 / d * 11, 495, at[2] - 17.5 / d * 11], 0.025);
  console.log('move ->', f(m.pos), 'blocked', m.blocked, m.hit?.polygon);
}
