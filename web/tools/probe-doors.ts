/**
 * Read-only: the game-object statics (74-byte records) of one sector's .sid, where they sit and what is placed around
 * them, to find how a door is stored. Prints only; writes nothing.
 *   npx vite-node tools/probe-doors.ts [MxO folder] [world] sector-name [goid ...]
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseMetr, WORLDS } from '../src/formats/metr';
import { osidBuffers, parseSid, quarterTurn } from '../src/formats/sid';

const root = (process.argv[2] || undefined) ?? process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const store = await AssetStore.open(new NodeFS(root));
const sectors = parseMetr(await store.readPath(WORLDS[process.argv[3] ?? 'slums']));
const s = sectors.find((x) => x.name === process.argv[4])!;
const want = new Set(process.argv.slice(5).map(Number));
const sid = await store.read(s.sid);
const b = osidBuffers(sid);
console.log('buffers', b.map((x) => x.length).join(' '), 'origin', s.min[0], s.min[2], 'sector', s.index);
const hex = (u: Uint8Array) => Array.from(u, (v) => v.toString(16).padStart(2, '0')).join('');
const st = parseSid(sid);
let n = 0;
for (const p of st.prefabs) for (const g of p.gameObjects) {
  n++;
  if (want.size && !want.has(g.goid)) continue;
  const [x, z] = quarterTurn(g.position[0], g.position[2], p.rotation);
  console.log('EPI', p.rid.toString(16), 'rot', p.rotation, 'goid', g.goid, 'static', g.staticId.toString(16), 'local', g.position.map((v) => v.toFixed(1)).join(','),
    'world?', (x + p.pivot[0] + s.min[0]).toFixed(0), (g.position[1] + p.pivot[1]).toFixed(0), (z + p.pivot[2] + s.min[2]).toFixed(0), 'quat', g.rotation.map((v) => v.toFixed(3)).join(','));
}
console.log('EPI game objects', n);
// Raw 74-byte records with a wanted goid anywhere in the .sid (to see the 38 bytes after the quaternion).
const dv = new DataView(sid.buffer, sid.byteOffset, sid.byteLength);
let shown = 0;
for (let i = 0; i + 74 <= sid.length && shown < 6; i++) {
  const goid = dv.getUint32(i, true);
  if (!want.has(goid)) continue;
  const q = [0, 1, 2, 3].map((k) => dv.getFloat32(i + 20 + 4 * k, true));
  if (Math.abs(Math.hypot(...q) - 1) > 1e-3) continue;
  console.log('raw at', i, hex(sid.subarray(i, i + 74)));
  shown++;
}
console.log('buffer 3 head', hex(b[3].subarray(0, 96)));
