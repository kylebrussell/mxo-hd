/**
 * Read-only: the doors (and other game-object statics) near a point, from the client's sector files
 * (src/world/objects.ts sectorStatics), each with the server's row for its mxoId from mxo-hd's
 * data/staticObjects_*.csv (read-only), so a door the server knows can be picked for the use RPC. Prints only.
 *   npx vite-node tools/probe-doors-near.ts [MxO folder] [world] x z [radius] [all]
 */
import { readFileSync } from 'node:fs';
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseMetr, WORLDS } from '../src/formats/metr';
import { sectorStatics } from '../src/world/objects';
import { objectClass } from '../src/net/views';

const root = (process.argv[2] || undefined) ?? process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const world = process.argv[3] ?? 'slums';
const [x, z, radius = 600] = process.argv.slice(4, 7).map(Number);
const all = process.argv[7] === 'all';
const store = await AssetStore.open(new NodeFS(root));
const sectors = parseMetr(await store.readPath(WORLDS[world]));
const hd = process.env.MXO_HD ?? 'C:/Users/russe/Developer/mxo-hd';
const csv = new Map<string, string[]>();
for (const f of [`staticObjects_${world}_1.csv`, `staticObjects_${world}_2.csv`]) {
  let text = '';
  try { text = readFileSync(`${hd}/data/${f}`, 'utf8'); } catch { continue; }
  for (const line of text.split('\n')) { const c = line.split(','); if (c[2]) csv.set(c[2].toLowerCase(), c); }
}
const le = (v: number) => [0, 8, 16, 24].map((s) => ((v >>> s) & 0xff).toString(16).padStart(2, '0')).join('');
let n = 0, known = 0;
for (const s of sectors) {
  if (Math.max(s.min[0] - x, 0, x - s.max[0]) ** 2 + Math.max(s.min[2] - z, 0, z - s.max[2]) ** 2 > radius ** 2) continue;
  const read = async (rid: number) => (rid && store.has(rid) ? store.read(rid) : null);
  for (const o of sectorStatics(s, await read(s.sid), await read(s.sidi))) {
    if (!all && !o.door) continue;
    const d = Math.hypot(o.pos[0] - x, o.pos[2] - z);
    if (d > radius) continue;
    n++;
    const row = csv.get(le(o.mxoId));
    if (row) known++;
    const cls = objectClass(o.goid);
    console.log(`${o.source.padEnd(8)} mxoId 0x${o.mxoId.toString(16)} goid ${o.goid} ${cls ? cls.name : '-'} at ${o.pos.map((v) => v.toFixed(0)).join(',')} yaw ${(o.yaw * 180 / Math.PI).toFixed(0)} d ${d.toFixed(0)}` +
      (row ? ` | server type ${parseInt(row[4].slice(2, 4) + row[4].slice(0, 2), 16)} at ${row[6]},${row[7]},${row[8]}` : ' | not in the server table'));
  }
}
console.log(`${n} statics, ${known} in the server's table`);
