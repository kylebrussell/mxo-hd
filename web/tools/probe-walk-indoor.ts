/**
 * Read-only: walking into a building and up its floors over the real nav meshes (outdoor .nav + interior INAV).
 * Prints only; writes nothing.
 *   npx vite-node tools/probe-walk-indoor.ts [MxO folder] [world] x z y  tx tz [tx tz ...]
 * Walks straight from (x, y, z) (server convention, floor + 95) through the waypoints (tx, tz) with NavWorld.move in 1/30 s steps at
 * walking speed and prints every region change. Then, from where it ended, finds the highest floor of that interior
 * reachable over shared polygon edges (as the server's OpenBetween: at least 30 units in common), walks there
 * through the edge midpoints with NavWorld.move, and prints the floors passed and whether any leg was blocked.
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseMetr, WORLDS } from '../src/formats/metr';
import { NavWorld, POSITION_ABOVE_FLOOR, floorAt, parseNav, type NavHit, type NavPolygon } from '../src/world/nav';
import { loadSectorNav } from '../src/world/interior-nav';

const root = (process.argv[2] || undefined) ?? process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const world = process.argv[3] ?? 'slums';
const [x0, z0, y0, ...way] = process.argv.slice(4).map(Number);
const store = await AssetStore.open(new NodeFS(root));
const sectors = parseMetr(await store.readPath(WORLDS[world]));
const nav = new NavWorld();
const cache = new Map<number, Promise<NavPolygon[] | null>>();
const t0 = performance.now();
for (const s of sectors) {
  if (Math.max(s.min[0] - x0, 0, x0 - s.max[0]) ** 2 + Math.max(s.min[2] - z0, 0, z0 - s.max[2]) ** 2 > 4000 ** 2) continue;
  if (!s.nav || !store.has(s.nav)) continue;
  const l = await loadSectorNav(store, s, parseNav(await store.read(s.nav)).regions, cache);
  nav.add(s, { regions: l.regions }, l.outdoorRegions, l.serverShift);
}
console.log(`loaded ${nav.sectors.length} sectors with interiors in ${(performance.now() - t0).toFixed(0)} ms`);
const desc = (h: NavHit | null) => h ? `sector ${h.sector.info.index} ${NavWorld.indoors(h) ? 'indoor' : 'outdoor'} region ${h.region} (server ${NavWorld.serverRegion(h)}) polygon ${h.polygon} floor ${h.floorY.toFixed(1)}` : 'off the mesh';

let pos: [number, number, number] = [x0, y0, z0];
let last = nav.locate(...pos);
console.log('start', pos.map((v) => v.toFixed(1)).join(', '), desc(last));
const v = 450 / 30;
let blocked = 0;
for (let w = 0; w + 1 < way.length; w += 2) {
  const tx = way[w], tz = way[w + 1];
  for (let i = 0; i < 4000; i++) {
    const d = Math.hypot(tx - pos[0], tz - pos[2]);
    if (d < 0.5) break;
    const k = Math.min(1, v / d);
    const r = nav.move(pos, [pos[0] + (tx - pos[0]) * k, pos[1], pos[2] + (tz - pos[2]) * k], 1 / 30);
    if (r.blocked) blocked++;
    if (Math.hypot(r.pos[0] - pos[0], r.pos[2] - pos[2]) < 0.01 && r.blocked) { console.log('blocked at', r.pos.map((x) => x.toFixed(1)).join(', ')); pos = r.pos; break; }
    pos = r.pos;
    if (r.hit && (!last || r.hit.region !== last.region || r.hit.sector !== last.sector)) console.log('  ->', pos.map((x) => x.toFixed(1)).join(', '), desc(r.hit));
    last = r.hit;
  }
}
console.log('end', pos.map((x) => x.toFixed(1)).join(', '), desc(nav.locate(...pos)), 'blocked steps', blocked);

// Up the building: BFS over polygons of this interior region sharing >= 30 units of edge.
const here = nav.locate(...pos);
if (here && NavWorld.indoors(here)) {
  const polys = here.sector.nav.regions[here.region];
  const shared = (p: NavPolygon, q: NavPolygon) => {
    let best: { len: number; mx: number; mz: number } | null = null;
    for (let i = 0; i < p.edges.length; i++) {
      const a = p.edges[i], b = p.edges[(i + 1) % p.edges.length];
      const ex = b.x - a.x, ez = b.z - a.z, L = Math.hypot(ex, ez);
      if (L < 1e-6) continue;
      for (let j = 0; j < q.edges.length; j++) {
        const c = q.edges[j], d = q.edges[(j + 1) % q.edges.length];
        if (Math.abs((ex * (c.z - a.z) - ez * (c.x - a.x)) / L) > 2 || Math.abs((ex * (d.z - a.z) - ez * (d.x - a.x)) / L) > 2) continue;
        const t0 = (ex * (c.x - a.x) + ez * (c.z - a.z)) / L, t1 = (ex * (d.x - a.x) + ez * (d.z - a.z)) / L;
        const lo = Math.max(0, Math.min(t0, t1)), hi = Math.min(L, Math.max(t0, t1));
        if (hi - lo < 30) continue;
        // the floors must meet along the edge too (a stair's top edge, not the floor above it)
        const m = (lo + hi) / 2, mx = a.x + ex / L * m, mz = a.z + ez / L * m;
        if (Math.abs(floorAt(p, mx, mz) - floorAt(q, mx, mz)) > 30) continue;
        if (!best || hi - lo > best.len) best = { len: hi - lo, mx, mz };
      }
    }
    return best;
  };
  const start = here.polygon, prev = new Map<number, { from: number; mx: number; mz: number }>([[start, { from: -1, mx: 0, mz: 0 }]]);
  const queue = [start];
  while (queue.length) {
    const k = queue.shift()!;
    for (let j = 0; j < polys.length; j++) {
      if (prev.has(j)) continue;
      const s = shared(polys[k], polys[j]);
      if (s) { prev.set(j, { from: k, mx: s.mx, mz: s.mz }); queue.push(j); }
    }
  }
  const centre = (p: NavPolygon): [number, number] => [p.edges.reduce((a, e) => a + e.x, 0) / p.edges.length, p.edges.reduce((a, e) => a + e.z, 0) / p.edges.length];
  const floors = new Map<number, number>();
  for (const j of prev.keys()) { const [cx, cz] = centre(polys[j]); const f = Math.round(floorAt(polys[j], cx, cz)); floors.set(f, (floors.get(f) ?? 0) + 1); }
  console.log(`interior region ${here.region}: ${polys.length} polygons, ${prev.size} reachable; floors reached`, Object.fromEntries([...floors].sort((a, b) => a[0] - b[0])));
  let top = start, topFloor = -Infinity;
  for (const j of prev.keys()) { const [cx, cz] = centre(polys[j]); const f = floorAt(polys[j], cx, cz); if (f > topFloor + 0.5) { top = j; topFloor = f; } }
  const path: number[] = [];
  for (let j = top; j !== -1; j = prev.get(j)!.from) path.unshift(j);
  const ox = here.sector.originX, oz = here.sector.originZ;
  let legsBlocked = 0, steps = 0;
  const seenFloors: number[] = [];
  const go = (gx: number, gz: number) => {
    for (let i = 0; i < 400; i++) {
      const d = Math.hypot(gx - pos[0], gz - pos[2]);
      if (d < 0.5) return true;
      const k = Math.min(1, v / d);
      const r = nav.move(pos, [pos[0] + (gx - pos[0]) * k, pos[1], pos[2] + (gz - pos[2]) * k], 1 / 30);
      steps++;
      if (r.blocked && Math.hypot(r.pos[0] - pos[0], r.pos[2] - pos[2]) < 0.01) { pos = r.pos; return false; }
      pos = r.pos;
      const f = Math.round(pos[1] - POSITION_ABOVE_FLOOR);
      if (seenFloors[seenFloors.length - 1] !== f && (seenFloors.length === 0 || Math.abs(f - seenFloors[seenFloors.length - 1]) >= 50)) seenFloors.push(f);
    }
    return false;
  };
  for (let i = 1; i < path.length; i++) {
    const e = prev.get(path[i])!;
    // through the shared edge's midpoint, then to the polygon's centre
    if (!go(e.mx + ox, e.mz + oz)) legsBlocked++;
    const [cx, cz] = centre(polys[path[i]]);
    if (!go(cx + ox, cz + oz)) legsBlocked++;
  }
  console.log(`walked ${path.length - 1} polygons to the top (${topFloor.toFixed(1)}) in ${steps} steps, ${legsBlocked} legs blocked; floors passed`, seenFloors.join(' -> '));
  console.log('top', pos.map((x) => x.toFixed(1)).join(', '), desc(nav.locate(...pos)));
}

// EDGES=<region>: the region's edges with a floor of another region (or outdoors) just beyond them (doorways between meshes).
if (process.env.EDGES) {
  const sec = nav.sectorAt(x0, z0)!;
  const g = +process.env.EDGES;
  const out = new Map<string, { n: number; at: string }>();
  for (const q of sec.nav.regions[g] ?? []) q.edges.forEach((e, i) => {
    const u = q.edges[(i + 1) % q.edges.length];
    const ex = u.x - e.x, ez = u.z - e.z, len = Math.hypot(ex, ez);
    if (len < 20) return;
    const nx = (q.winding * ez) / len, nz = (-q.winding * ex) / len;
    const mx = (e.x + u.x) / 2, mz = (e.z + u.z) / 2;
    const fl = floorAt(q, mx, mz);
    const h = nav.locateFeet(mx + nx * 3 + sec.originX, fl, mz + nz * 3 + sec.originZ, 40, q);
    if (!h || (h.sector === sec && h.region === g)) return;
    const key = `${NavWorld.indoors(h) ? 'indoor' : 'outdoor'} region ${h.region} floor ${Math.round(h.floorY)} (link ${e.region.toString(16)})`;
    const o = out.get(key) ?? { n: 0, at: `${(mx + sec.originX).toFixed(0)}, ${(fl + POSITION_ABOVE_FLOOR).toFixed(0)}, ${(mz + sec.originZ).toFixed(0)}` };
    o.n++; out.set(key, o);
  });
  console.log(`region ${g} meets:`);
  for (const [k, o] of out) console.log(`  ${k}: ${o.n} edges, e.g. at ${o.at}`);
}

// ROUTE=<region>: a route from the start over every walkable edge (outdoor links, floors just beyond edges) to the
// highest floor of that region, printed as waypoints (edge midpoints, 20 units inside the next polygon) and walked.
if (process.env.ROUTE) {
  const goal = +process.env.ROUTE;
  const startHit = nav.locate(x0, y0, z0)!;
  type Node = { h: NavHit; key: string };
  const key = (h: NavHit) => `${h.sector.info.index}/${h.region}/${h.polygon}`;
  const prev = new Map<string, { from: string | null; wx: number; wz: number; h: NavHit }>();
  prev.set(key(startHit), { from: null, wx: x0, wz: z0, h: startHit });
  const queue: Node[] = [{ h: startHit, key: key(startHit) }];
  let best: string | null = null, bestFloor = -Infinity;
  while (queue.length) {
    const { h, key: k } = queue.shift()!;
    if (h.sector === startHit.sector && h.region === goal && h.floorY > bestFloor + 1) { bestFloor = h.floorY; best = k; }
    const p = h.poly, s = h.sector;
    p.edges.forEach((e, i) => {
      if (!NavWorld.indoors(h) && e.region === 0xffff) return;
      const u = p.edges[(i + 1) % p.edges.length];
      const ex = u.x - e.x, ez = u.z - e.z, len = Math.hypot(ex, ez);
      if (len < 30) return;
      const nx = (p.winding * ez) / len, nz = (-p.winding * ex) / len;
      const mx = (e.x + u.x) / 2, mz = (e.z + u.z) / 2, fl = floorAt(p, mx, mz);
      const n = nav.locateFeet(mx + nx * 1 + s.originX, fl, mz + nz * 1 + s.originZ, 60, p);
      if (!n || n.floorY - fl > 60 || Math.abs(n.floorY - fl) > 60) return;
      const nk = key(n);
      if (prev.has(nk)) return;
      prev.set(nk, { from: k, wx: mx + nx * 20 + s.originX, wz: mz + nz * 20 + s.originZ, h: n });
      queue.push({ h: n, key: nk });
    });
  }
  if (!best) console.log(`no route to region ${goal}`);
  else {
    const chain: { wx: number; wz: number; h: NavHit }[] = [];
    for (let k: string | null = best; k; k = prev.get(k)!.from) chain.unshift(prev.get(k)!);
    // keep the waypoints where the region changes or the floor changes by 50+, plus every 4th
    console.log(`route to region ${goal} floor ${bestFloor.toFixed(1)}: ${chain.length} polygons (searched ${prev.size})`);
    pos = [x0, y0, z0];
    let legsBlocked = 0;
    const floors: number[] = [];
    for (const c of chain.slice(1)) {
      for (let i = 0; i < 400; i++) {
        const d = Math.hypot(c.wx - pos[0], c.wz - pos[2]);
        if (d < 0.5) break;
        const k = Math.min(1, v / d);
        const r = nav.move(pos, [pos[0] + (c.wx - pos[0]) * k, pos[1], pos[2] + (c.wz - pos[2]) * k], 1 / 30);
        if (r.blocked && Math.hypot(r.pos[0] - pos[0], r.pos[2] - pos[2]) < 0.01) { legsBlocked++; break; }
        pos = r.pos;
      }
      const f = Math.round(pos[1] - POSITION_ABOVE_FLOOR);
      if (!floors.length || Math.abs(f - floors[floors.length - 1]) >= 100) floors.push(f);
    }
    console.log('waypoints', chain.slice(1).map((c) => `${c.wx.toFixed(0)} ${c.wz.toFixed(0)}`).join('  '));
    console.log(`walked: ${legsBlocked} legs blocked; floors passed ${floors.join(' -> ')}; end`, pos.map((x) => x.toFixed(1)).join(', '), desc(nav.locate(...pos)));
  }
}
