/**
 * Read-only: the game-object statics of sectors (src/world/objects.ts sectorStatics) against the server's static
 * object table (mxo-hd data/staticObjects_<world>_*.csv, read-only), and the gob looks of the door goids found.
 * Prints only; writes nothing.
 *   npx vite-node tools/probe-statics.ts [MxO folder] [world] [x z radius]
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseMetr, WORLDS } from '../src/formats/metr';
import { ObjectCatalog, sectorStatics, type StaticObject } from '../src/world/objects';

const root = (process.argv[2] || undefined) ?? process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const world = process.argv[3] ?? 'slums';
const [cx, cz, radius] = (process.argv.slice(4).length ? process.argv.slice(4) : ['17620', '3093', '6000']).map(Number);
const hd = process.env.MXO_HD ?? 'C:/Users/russe/Developer/mxo-hd';
const METR: Record<string, string> = { slums: '1', downtown: '2', international: '3' };
const store = await AssetStore.open(new NodeFS(root));
const sectors = parseMetr(await store.readPath(WORLDS[world]));

// The server's table: mxoId (hex of the LE bytes) -> rows
const csv = new Map<number, { type: number; pos: number[] }[]>();
for (const f of readdirSync(join(hd, 'data')).filter((n) => n.startsWith(`staticObjects_${world}`))) {
  const lines = readFileSync(join(hd, 'data', f), 'utf8').split('\n').slice(1);
  for (const l of lines) {
    const c = l.split(',');
    if (c.length < 10 || c[0] !== METR[world]) continue;
    const le = (h: string) => parseInt(h.match(/../g)!.reverse().join(''), 16) >>> 0;
    const id = le(c[2]);
    const rows = csv.get(id) ?? [];
    rows.push({ type: le(c[4]), pos: [+c[6], +c[7], +c[8]] });
    csv.set(id, rows);
  }
}
console.log(`server table: ${csv.size} static ids`);

const st = { sectors: 0, statics: 0, doors: 0, inTable: 0, sameGoid: 0, xzWithin1: 0, yDelta: new Map<number, number>(), bySource: new Map<string, number>(), missing: 0 };
const doors: StaticObject[] = [];
for (const s of sectors) {
  if (Math.max(s.min[0] - cx, 0, cx - s.max[0]) ** 2 + Math.max(s.min[2] - cz, 0, cz - s.max[2]) ** 2 > radius ** 2) continue;
  st.sectors++;
  const read = async (rid: number) => (rid && store.has(rid) ? store.read(rid) : null);
  for (const o of sectorStatics(s, await read(s.sid), await read(s.sidi))) {
    st.statics++;
    st.bySource.set(o.source, (st.bySource.get(o.source) ?? 0) + 1);
    if (o.door) { st.doors++; doors.push(o); }
    const rows = csv.get(o.mxoId);
    if (!rows) { st.missing++; continue; }
    st.inTable++;
    const row = rows.find((r) => r.type === o.goid) ?? rows[0];
    if (row.type === o.goid) st.sameGoid++;
    if (Math.hypot(row.pos[0] - o.pos[0], row.pos[2] - o.pos[2]) < 1) st.xzWithin1++;
    const dy = Math.round(row.pos[1] - o.pos[1]);
    st.yDelta.set(dy, (st.yDelta.get(dy) ?? 0) + 1);
  }
}
console.log(JSON.stringify({ ...st, yDelta: Object.fromEntries([...st.yDelta].sort((a, b) => b[1] - a[1]).slice(0, 8)), bySource: Object.fromEntries(st.bySource) }));

const cat = await ObjectCatalog.open(store);
const lta = new Map<number, string>();
for (const l of readFileSync(join(root, 'rezmap.lta'), 'latin1').split('\n')) {
  const m = /^([0-9A-F]{8}) \S+ "([^"]+)"/.exec(l);
  if (m) lta.set(parseInt(m[1], 16), m[2].split('/').slice(-2).join('/'));
}
const goids = [...new Set(doors.map((d) => d.goid))];
for (const g of goids) {
  const look = await cat.look(g);
  console.log(`door goid ${g} x${doors.filter((d) => d.goid === g).length}: ${look?.name} model ${look?.model.toString(16)} ${lta.get(look?.model ?? 0) ?? '?'} anims ${look?.anims.map((a) => (a ? lta.get(a) ?? a.toString(16) : '-')).join(', ')} half ${look?.halfExtents?.map((v) => v.toFixed(0)).join(',')}`);
}
for (const d of doors.slice(0, 6)) console.log('door', '0x' + d.mxoId.toString(16), d.goid, d.source, d.pos.map((v) => v.toFixed(0)).join(','), 'yaw', (d.yaw * 180 / Math.PI).toFixed(0), 'server', JSON.stringify(csv.get(d.mxoId)));

// Which position is right? A door stands in a doorway: on a nav polygon edge (outdoor or interior) at its floor.
// Distance from each door to the nearest nav edge at about its floor height: ours against the server's table.
{
  const { NavWorld, parseNav, floorAt } = await import('../src/world/nav');
  const { loadSectorNav } = await import('../src/world/interior-nav');
  const nav = new NavWorld();
  const cache = new Map();
  for (const s of sectors) {
    if (Math.max(s.min[0] - cx, 0, cx - s.max[0]) ** 2 + Math.max(s.min[2] - cz, 0, cz - s.max[2]) ** 2 > (radius + 1000) ** 2) continue;
    if (!s.nav || !store.has(s.nav)) continue;
    const l = await loadSectorNav(store, s, parseNav(await store.read(s.nav)).regions, cache);
    nav.add(s, { regions: l.regions }, l.outdoorRegions, l.serverShift);
  }
  const edgeDistance = (x: number, y: number, z: number) => {
    let best = Infinity;
    for (const sec of nav.sectors) {
      const lx = x - sec.originX, lz = z - sec.originZ;
      for (const polys of sec.nav.regions) for (const p of polys) {
        if (lx < p.minX - 50 || lx > p.maxX + 50 || lz < p.minZ - 50 || lz > p.maxZ + 50) continue;
        if (Math.abs(floorAt(p, Math.min(Math.max(lx, p.minX), p.maxX), Math.min(Math.max(lz, p.minZ), p.maxZ)) - y) > 30) continue;
        for (let i = 0; i < p.edges.length; i++) {
          const a = p.edges[i], b = p.edges[(i + 1) % p.edges.length];
          const ex = b.x - a.x, ez = b.z - a.z, L2 = ex * ex + ez * ez || 1;
          const t = Math.max(0, Math.min(1, ((lx - a.x) * ex + (lz - a.z) * ez) / L2));
          best = Math.min(best, Math.hypot(lx - a.x - ex * t, lz - a.z - ez * t));
        }
      }
    }
    return best;
  };
  let oursOn = 0, serverOn = 0, n = 0;
  for (const d of doors) {
    const row = csv.get(d.mxoId)?.find((r) => r.type === d.goid);
    if (!row) continue;
    n++;
    if (edgeDistance(d.pos[0], d.pos[1], d.pos[2]) < 20) oursOn++;
    if (edgeDistance(row.pos[0], row.pos[1] - 145, row.pos[2]) < 20) serverOn++;
  }
  console.log(`doors on a nav edge (within 20 units, same floor): ours ${oursOn}/${n}, server table ${serverOn}/${n}`);
}
