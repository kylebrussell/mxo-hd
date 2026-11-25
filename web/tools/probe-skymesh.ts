/** Read-only: sky mesh (.txb) geometry stats (y levels, ring radii, uv ranges). Prints only. */
import { NodeFS } from './nodefs';
import { SKY_MESH_PATHS, parseSkyMesh } from '../src/formats/sky';
const fs = new NodeFS(process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO');
for (const [k, p] of Object.entries(SKY_MESH_PATHS)) {
  const src = await fs.open(p);
  const m = parseSkyMesh(await src.read(0, src.size));
  const rings = new Map<number, { r: number[]; v: number[]; u: number[] }>();
  for (let i = 0; i < m.vertexCount; i++) {
    const v = m.vertices.subarray(i * 8, i * 8 + 8);
    const y = Math.round(v[1]);
    const e = rings.get(y) ?? { r: [], v: [], u: [] };
    e.r.push(Math.hypot(v[0], v[2])); e.u.push(v[6]); e.v.push(v[7]);
    rings.set(y, e);
  }
  const cx = [0, 0, 0]; for (let i = 0; i < m.vertexCount; i++) for (let a = 0; a < 3; a++) cx[a] += m.vertices[i * 8 + a] / m.vertexCount;
  console.log(k, m.vertexCount, 'centroid', cx.map((x) => x.toFixed(0)).join(','));
  for (const [y, e] of [...rings].sort((a, b) => a[0] - b[0]).slice(0, 12)) {
    const mm = (a: number[]) => `${Math.min(...a).toFixed(2)}..${Math.max(...a).toFixed(2)}`;
    console.log(`  y ${y}: n ${e.r.length} r ${mm(e.r)} u ${mm(e.u)} v ${mm(e.v)}`);
  }
}
