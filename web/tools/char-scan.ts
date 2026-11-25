/**
 * Read-only: print the first bytes of many install resources of one extension (looked up in rezmap.lta).
 *   npx vite-node tools/char-scan.ts <ext> [count] [bytes] [pathFilter]
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const ext = process.argv[2];
const count = Number(process.argv[3] ?? 20);
const nb = Number(process.argv[4] ?? 64);
const filt = (process.argv[5] ?? '').toLowerCase();
const store = await AssetStore.open(new NodeFS(root));
const list: [number, string][] = [];
for (const l of readFileSync(join(root, 'rezmap.lta'), 'latin1').split('\n')) {
  const m = /^([0-9A-F]{8}) \S+ "([^"]+)"/.exec(l);
  if (m && m[2].toLowerCase().endsWith('.' + ext) && m[2].toLowerCase().includes(filt)) list.push([parseInt(m[1], 16), m[2]]);
}
const step = Math.max(1, Math.floor(list.length / count));
for (let i = 0; i < list.length && i / step < count; i += step) {
  const [rid, name] = list[i];
  if (!store.has(rid)) { console.log('missing', name); continue; }
  const d = await store.read(rid);
  console.log(`${rid.toString(16).padStart(8, '0')} ${String(d.length).padStart(7)} ${[...d.subarray(0, nb)].map((b) => b.toString(16).padStart(2, '0')).join(' ')}  ${name.split('/').slice(-2).join('/')}`);
}
