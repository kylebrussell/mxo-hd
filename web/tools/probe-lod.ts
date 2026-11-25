/**
 * Read-only: prefab LOD (PLOD) distance census and sector sizes for a world. Prints statistics only.
 *   npx vite-node tools/probe-lod.ts [world] [maxSectors]
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseMetr, WORLDS } from '../src/formats/metr';
import { parseSid } from '../src/formats/sid';
import { parseEprf } from '../src/formats/mesh';

const root = process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const world = process.argv[2] ?? 'slums';
const max = Number(process.argv[3] ?? 200);
const store = await AssetStore.open(new NodeFS(root));
const sectors = parseMetr(await store.readPath(WORLDS[world]));
const sx = sectors.map((s) => s.max[0] - s.min[0]), sz = sectors.map((s) => s.max[2] - s.min[2]);
const q = (a: number[]) => { const b = [...a].sort((x, y) => x - y); return [b[0], b[b.length >> 2], b[b.length >> 1], b[(b.length * 3) >> 2], b[b.length - 1]].map((v) => Math.round(v)); };
console.log(`${world}: ${sectors.length} sectors; size x quartiles ${q(sx)}; z ${q(sz)}`);
const xs = sectors.flatMap((s) => [s.min[0], s.max[0]]), zs = sectors.flatMap((s) => [s.min[2], s.max[2]]);
console.log(`extent x ${Math.min(...xs)}..${Math.max(...xs)} z ${Math.min(...zs)}..${Math.max(...zs)}`);
const seen = new Map<number, { lods: { d: number; tris: number }[] }>();
const lodCount = new Map<number, number>();
const dist: number[] = [];
for (const s of sectors.slice(0, max)) {
  if (!store.has(s.sid)) continue;
  const st = parseSid(await store.read(s.sid));
  for (const p of st.prefabs) {
    if (seen.has(p.rid) || !store.has(p.rid)) continue;
    try {
      const e = parseEprf(await store.read(p.rid));
      const lods = e.lods.map((l) => ({ d: l.distance, tris: l.meshes.reduce((a, m) => a + m.triangleCount, 0) }));
      seen.set(p.rid, { lods });
      lodCount.set(lods.length, (lodCount.get(lods.length) ?? 0) + 1);
      for (const l of lods) dist.push(l.d);
    } catch { /* counted elsewhere */ }
  }
}
console.log(`unique eprf ${seen.size}; LOD count histogram`, Object.fromEntries(lodCount));
console.log(`LOD distance quartiles ${q(dist)}`);
const ex = [...seen.values()].filter((v) => v.lods.length > 1).slice(0, 12);
for (const v of ex) console.log('  ', v.lods.map((l) => `${l.d.toFixed(0)}:${l.tris}`).join('  '));
let t0 = 0, t1 = 0;
for (const v of seen.values()) { t0 += v.lods[0]?.tris ?? 0; t1 += v.lods[v.lods.length - 1]?.tris ?? 0; }
console.log(`sum tris unique eprfs: lod0 ${t0}, last lod ${t1}`);
