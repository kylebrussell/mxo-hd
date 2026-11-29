/**
 * Read-only hex dump of one or more install resources by rid or by path substring (looked up in rezmap.lta).
 *   npx vite-node tools/rid-dump.ts <rid hex | path-substring> [maxBytes]
 * Prints to the console only; writes nothing.
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const key = process.argv[2];
const max = Number(process.argv[3] ?? 512);
const store = await AssetStore.open(new NodeFS(root));
let rids: [number, string][] = [];
if (/^[0-9a-fA-F]{8}$/.test(key)) rids = [[parseInt(key, 16), key]];
else {
  for (const l of readFileSync(join(root, 'rezmap.lta'), 'latin1').split('\n')) {
    const m = /^([0-9A-F]{8}) \S+ "([^"]+)"/.exec(l);
    if (m && m[2].toLowerCase().includes(key.toLowerCase())) rids.push([parseInt(m[1], 16), m[2]]);
  }
}
for (const [rid, name] of rids.slice(0, Number(process.argv[4] ?? 1))) {
  const d = await store.read(rid);
  console.log(`== ${rid.toString(16).padStart(8, '0')} ${name} size ${d.length}`);
  for (let o = 0; o < Math.min(d.length, max); o += 16) {
    const row = d.subarray(o, Math.min(o + 16, d.length));
    const hex = [...row].map((b) => b.toString(16).padStart(2, '0')).join(' ');
    const asc = [...row].map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('');
    console.log(o.toString(16).padStart(6, '0') + '  ' + hex.padEnd(48) + '  ' + asc);
  }
}
