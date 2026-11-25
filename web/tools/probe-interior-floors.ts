/**
 * Read-only survey: which interior prefabs have walkable stairs (one connected INAV mesh over several floor heights),
 * and where they are placed near a point. Prints only; writes nothing.
 *   npx vite-node tools/probe-interior-floors.ts [MxO folder] [world] [x z radius]
 * Polygons are joined where they share at least 30 units of edge and their floors meet along it (within 30).
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseMetr, WORLDS } from '../src/formats/metr';
import { floorAt, type NavPolygon } from '../src/world/nav';
import { parseInteriorPlacements, parseIprfNav, placeXZ } from '../src/world/interior-nav';

const root = (process.argv[2] || undefined) ?? process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const world = process.argv[3] ?? 'slums';
const [cx, cz, radius] = process.argv.slice(4).map(Number);
const store = await AssetStore.open(new NodeFS(root));
const sectors = parseMetr(await store.readPath(WORLDS[world]));

function joined(p: NavPolygon, q: NavPolygon): boolean {
  for (let i = 0; i < p.edges.length; i++) {
    const a = p.edges[i], b = p.edges[(i + 1) % p.edges.length];
    const ex = b.x - a.x, ez = b.z - a.z, L = Math.hypot(ex, ez);
    if (L < 30) continue;
    for (let j = 0; j < q.edges.length; j++) {
      const c = q.edges[j], d = q.edges[(j + 1) % q.edges.length];
      if (Math.abs((ex * (c.z - a.z) - ez * (c.x - a.x)) / L) > 2 || Math.abs((ex * (d.z - a.z) - ez * (d.x - a.x)) / L) > 2) continue;
      const t0 = (ex * (c.x - a.x) + ez * (c.z - a.z)) / L, t1 = (ex * (d.x - a.x) + ez * (d.z - a.z)) / L;
      const lo = Math.max(0, Math.min(t0, t1)), hi = Math.min(L, Math.max(t0, t1));
      if (hi - lo < 30) continue;
      const m = (lo + hi) / 2, mx = a.x + (ex / L) * m, mz = a.z + (ez / L) * m;
      if (Math.abs(floorAt(p, mx, mz) - floorAt(q, mx, mz)) <= 30) return true;
    }
  }
  return false;
}
const centre = (p: NavPolygon): [number, number] => [p.edges.reduce((a, e) => a + e.x, 0) / p.edges.length, p.edges.reduce((a, e) => a + e.z, 0) / p.edges.length];

const prefabInfo = new Map<number, { polys: number; span: number; lo: number; hi: number; sloped: number } | null>();
async function survey(rid: number) {
  if (prefabInfo.has(rid)) return prefabInfo.get(rid)!;
  let polys: NavPolygon[] | null = null;
  try { polys = store.has(rid) ? parseIprfNav(await store.read(rid)) : null; } catch { polys = null; }
  if (!polys || !polys.length) { prefabInfo.set(rid, null); return null; }
  // components (polygon counts are small: a few hundred)
  const comp = new Int32Array(polys.length).fill(-1);
  let best = { polys: 0, span: 0, lo: 0, hi: 0, sloped: 0 };
  for (let s = 0; s < polys.length; s++) {
    if (comp[s] >= 0) continue;
    comp[s] = s;
    const stack = [s], members = [s];
    while (stack.length) {
      const k = stack.pop()!;
      for (let j = 0; j < polys.length; j++) if (comp[j] < 0 && joined(polys[k], polys[j])) { comp[j] = s; stack.push(j); members.push(j); }
    }
    const fl = members.map((k) => { const [x, z] = centre(polys![k]); return floorAt(polys![k], x, z); });
    const lo = Math.min(...fl), hi = Math.max(...fl);
    if (hi - lo > best.span) best = { polys: members.length, span: hi - lo, lo, hi, sloped: members.filter((k) => polys![k].a !== 0 || polys![k].c !== 0).length };
  }
  prefabInfo.set(rid, best);
  return best;
}

const near: string[] = [];
let placements = 0;
for (const s of sectors) {
  if (!s.sidi || !store.has(s.sidi)) continue;
  const inArea = radius > 0 && Math.max(s.min[0] - cx, 0, cx - s.max[0]) ** 2 + Math.max(s.min[2] - cz, 0, cz - s.max[2]) ** 2 <= radius ** 2;
  if (radius > 0 && !inArea) continue;
  for (const [k, p] of parseInteriorPlacements(await store.read(s.sidi)).entries()) {
    placements++;
    const info = await survey(p.rid);
    if (info && info.span >= 150) {
      const [wx, wz] = placeXZ(p, 0, 0);
      near.push(`sector ${s.index} ${s.name} placement ${k} rid ${p.rid.toString(16)} rot ${p.rotation} pivot ${(wx + s.min[0]).toFixed(0)},${p.pivot[1]},${(wz + s.min[2]).toFixed(0)} box ${(p.boxMin[0] + s.min[0])}..${(p.boxMax[0] + s.min[0])} y ${p.boxMin[1]}..${p.boxMax[1]} z ${(p.boxMin[2] + s.min[2])}..${(p.boxMax[2] + s.min[2])}: one mesh of ${info.polys} polygons over floors ${(info.lo + p.pivot[1]).toFixed(0)}..${(info.hi + p.pivot[1]).toFixed(0)} (${info.sloped} sloped)`);
    }
  }
}
const multi = [...prefabInfo.values()].filter((v) => v && v.span >= 150).length;
console.log(`${placements} placements, ${prefabInfo.size} prefabs, ${multi} with a connected mesh spanning 150+ units of height`);
for (const l of near.slice(0, 40)) console.log(l);
