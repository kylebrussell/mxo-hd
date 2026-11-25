/**
 * Read-only: for the named sectors, where mxo-hd navmesh.py's shape scan finds .sidi placements that the
 * record-by-record parse doesn't (prints offsets and values; writes nothing).
 *   npx vite-node tools/probe-sidi-scan.ts [MxO folder] [world] sector-name ...
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseMetr, WORLDS } from '../src/formats/metr';
import { osidBuffers } from '../src/formats/sid';
import { parseInteriorPlacements } from '../src/world/interior-nav';

const root = (process.argv[2] || undefined) ?? process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const store = await AssetStore.open(new NodeFS(root));
const sectors = parseMetr(await store.readPath(WORLDS[process.argv[3] ?? 'slums']));
const PREFAB_PACKS = new Set([0x04, 0x06, 0x08, 0x0c, 0x1a, 0x2c, 0x32, 0x38, 0x70, 0x82, 0x8a, 0x8e, 0x92, 0x98, 0xa4, 0xa8, 0xac, 0xba]);
for (const name of process.argv.slice(4)) {
  const s = sectors.find((x) => x.name === name)!;
  const d = await store.read(s.sidi);
  const b0 = osidBuffers(d)[0];
  const base = b0.byteOffset - d.byteOffset;
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const exact = parseInteriorPlacements(d);
  console.log(name, 'buffer 0 at', base, 'size', b0.length, 'exact', exact.map((p) => p.rid.toString(16)));
  let last = -24;
  for (let st = 0; st + 4 <= d.length; st++) {
    if (!(d[st] <= 3 && d[st + 1] === 0 && d[st + 2] === 0 && d[st + 3] === 0)) continue;
    const i = st - 22;
    if (i < last + 24 || i < 0 || i + 26 > d.length) continue;
    const b = Array.from({ length: 9 }, (_, k) => dv.getInt16(i + 4 + 2 * k, true));
    if (b[3] < b[6] && b[4] < b[7] && b[5] < b[8] && 0 < b[7] - b[4] && b[7] - b[4] <= 2000 && b[6] - b[3] <= 3300 &&
        b[8] - b[5] <= 3300 && (b[0] === b[3] || b[0] === b[6]) && (b[2] === b[5] || b[2] === b[8]) && b[1] === b[4]) {
      const rid = dv.getUint32(i, true);
      const known = store.has(rid);
      if (known || (PREFAB_PACKS.has(rid >>> 24) && !(rid & 0x00ff0000) && [0, 1, 2].every((j) => (b[6 + j] - b[3 + j]) % 20 === 0))) {
        const rel = i - base;
        const ext = store.has(rid) ? store.record(rid) : null;
        console.log(' scan hit at', i, rel >= 0 && rel < b0.length ? `buffer0+${rel}` : 'outside buffer 0', 'rid', rid.toString(16), 'in index', known, ext ? (ext as any).type ?? '' : '', 'box', b.join(','));
        last = i;
      }
    }
  }
}
