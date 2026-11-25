/**
 * Read-only check of the .nav decoder against a local install. Prints statistics only; writes nothing.
 *   npx vite-node tools/probe-nav.ts [MxO folder] [world] [x z y ...]
 * For every sector: parses its .nav, counts regions/polygons/edges, checks that neighbour references point at a
 * polygon that really shares the edge (region encoding), and that planes give finite floors. Then locates the given
 * points (server convention: y = floor + 95) and prints sector/region/polygon/floor, to compare with the server's
 * ?sector answer ("Nav: outdoor region R polygon P floor F").
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseMetr, WORLDS } from '../src/formats/metr';
import { NavWorld, WALL, floorAt, parseNav } from '../src/world/nav';

const root = (process.argv[2] || undefined) ?? process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const world = process.argv[3] ?? 'slums';
const pts = process.argv.slice(4).map(Number);

const store = await AssetStore.open(new NodeFS(root));
const sectors = parseMetr(await store.readPath(WORLDS[world]));
const nav = new NavWorld();
const st = { sectors: sectors.length, withNav: 0, missing: 0, failed: 0, regions: 0, polys: 0, edges: 0, walls: 0, local: 0, cross: 0,
  localOk: 0, localBad: 0, sloped: 0, outOfBox: 0, ms: 0 };
const errors = new Map<string, number>();
const t0 = performance.now();
for (const s of sectors) {
  if (!s.nav || !store.has(s.nav)) { st.missing++; continue; }
  let n;
  try { n = parseNav(await store.read(s.nav)); } catch (e) { st.failed++; const k = (e as Error).message.slice(0, 60); errors.set(k, (errors.get(k) ?? 0) + 1); continue; }
  st.withNav++;
  nav.add(s, n);
  st.regions += n.regions.length;
  const w = s.max[0] - s.min[0], d = s.max[2] - s.min[2];
  for (const polys of n.regions) for (const p of polys) {
    st.polys++;
    if (p.a !== 0 || p.c !== 0) st.sloped++;
    if (p.minX < -5 || p.minZ < -5 || p.maxX > w + 5 || p.maxZ > d + 5) st.outOfBox++;
    p.edges.forEach((e, i) => {
      st.edges++;
      if (e.region === WALL) { st.walls++; return; }
      if (e.region >= 0x1000) { st.cross++; return; }
      st.local++;
      // The neighbour should have an edge with the same two endpoints (reversed).
      const q = n.regions[e.region]?.[e.polygon];
      const v = e, u = p.edges[(i + 1) % p.edges.length];
      const ok = !!q && q.edges.some((f, j) => {
        const g = q.edges[(j + 1) % q.edges.length];
        return Math.hypot(f.x - u.x, f.z - u.z) < 0.5 && Math.hypot(g.x - v.x, g.z - v.z) < 0.5;
      });
      if (ok) st.localOk++; else st.localBad++;
    });
  }
}
st.ms = Math.round(performance.now() - t0);
console.log(JSON.stringify(st));
if (errors.size) console.log('errors', Object.fromEntries(errors));
for (let i = 0; i + 2 < pts.length; i += 3) {
  const [x, z, y] = [pts[i], pts[i + 1], pts[i + 2]];
  const h = nav.locate(x, y, z);
  console.log(`(${x}, ${y}, ${z}):`, h
    ? `sector ${h.sector.info.index} ${h.sector.info.name} origin ${h.sector.originX},${h.sector.originZ} region ${h.region} polygon ${h.polygon} floor ${h.floorY.toFixed(2)} (int ${Math.trunc(h.floorY)}) at ${floorAt(h.poly, x - h.sector.originX, z - h.sector.originZ).toFixed(2)}`
    : 'no polygon');
}
