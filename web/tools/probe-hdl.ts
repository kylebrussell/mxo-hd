/**
 * Read-only: parse every district's .hdl hardline network from the install (src/formats/hdl.ts), resolve the names
 * (st_hardlinenames), and compare id, booth, arrival spot and name with mxo-hd's data/hardline_network.csv (read-only).
 * Prints only.   npx vite-node tools/probe-hdl.ts [MxO folder]
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseHdl } from '../src/formats/hdl';
import { parseSta, STA } from '../src/ui/install/sta';
import { DISTRICTS } from '../src/net/session';

const root = (process.argv[2] || undefined) ?? process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const store = await AssetStore.open(new NodeFS(root));
const rids = new Map<string, number>();
for (const l of readFileSync(join(root, 'rezmap.lta'), 'latin1').split('\n')) {
  const m = /^([0-9A-Fa-f]{8}) \S+ "([^"]+\.hdl)"/.exec(l);
  if (m) rids.set(m[2].toLowerCase(), parseInt(m[1], 16));
}
const names = parseSta(await store.read(STA.hardlineNames));
const hd = process.env.MXO_HD ?? 'C:/Users/russe/Developer/mxo-hd';
const csv = new Map<string, Record<string, string>>();
try {
  const [head, ...rows] = readFileSync(`${hd}/hds/bin/Release/net8.0/data/hardline_network.csv`, 'utf8').trim().split('\n');
  const cols = head.split(',');
  for (const r of rows) { const f = r.split(','); const o = Object.fromEntries(cols.map((c, i) => [c, f[i]])); csv.set(`${o.metr_id}/${o.hid}`, o); }
} catch { console.log('(no mxo-hd csv to compare with)'); }

let total = 0, matched = 0, compared = 0;
for (const d of DISTRICTS) {
  const rid = rids.get(d.hdl);
  if (rid === undefined || !store.has(rid)) { console.log(`${d.key}: ${d.hdl} not in the install`); continue; }
  const net = parseHdl(await store.read(rid));
  let ok = 0, n = 0;
  for (const h of net.hardlines) {
    const row = csv.get(`${d.map}/${h.id}`);
    if (!row) continue;
    n++;
    const same = Math.abs(+row.x - h.pos[0]) < 0.11 && Math.abs(+row.z - h.pos[2]) < 0.11 && Math.abs(+row.spot_x - h.spot[0]) < 0.11 &&
      Math.abs(+row.spot_z - h.spot[2]) < 0.11 && (row.name ?? '') === (names.get(h.nameId) ?? '');
    if (same) ok++; else console.log('  mismatch', d.key, h.id, h.pos, h.spot, names.get(h.nameId), row);
  }
  total += net.hardlines.length; matched += ok; compared += n;
  const named = net.hardlines.filter((h) => names.get(h.nameId));
  console.log(`${d.key.padEnd(13)} rid ${rid.toString(16)}: ${net.hardlines.length} hardlines (${named.length} named, next id ${net.nextId}); csv rows matched ${ok}/${n}` +
    `; e.g. ${named.slice(0, 3).map((h) => `${h.id} "${names.get(h.nameId)}" at ${h.spot.map((x) => x.toFixed(0)).join(',')}`).join('; ')}`);
}
console.log(`total ${total} hardlines; ${matched}/${compared} match mxo-hd's hardline_network.csv`);
