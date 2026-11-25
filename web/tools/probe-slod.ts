/**
 * Read-only probe of the .slod far-LOD meshes against a local install. Prints statistics only; writes nothing.
 *   npx vite-node tools/probe-slod.ts [world,world,...] [--lod0]
 * Default worlds: slums,downtown. --lod0 also sums LOD0 prefab triangles per sector (slower).
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseMetr, WORLDS } from '../src/formats/metr';
import { parseSid } from '../src/formats/sid';
import { Eprf, parseEprf } from '../src/formats/mesh';
import { parseChunkFile, payload } from '../src/formats/chunk';
import { parseSlod, slodRidsFromLta, slodWorldOffset } from '../src/formats/slod';
import { ridHex } from '../src/formats/rezmap';

const root = process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const worlds = (process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'slums,downtown').split(',');
const lod0 = process.argv.includes('--lod0');

const store = await AssetStore.open(new NodeFS(root));
const index = slodRidsFromLta(await readFile(join(root, 'rezmap.lta'), 'latin1'));
console.log(`lta: ${index.size} .slod paths`);
const eprfs = new Map<number, Eprf | null>();

// Winding check on a sample of eprf meshes: sign of (geometric normal . stored normal).
let windPos = 0, windNeg = 0;
const windSample = (v: Float32Array, idx: Uint16Array) => {
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 8, b = idx[t + 1] * 8, c = idx[t + 2] * 8;
    const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2];
    const wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2];
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const d = nx * v[a + 3] + ny * v[a + 4] + nz * v[a + 5];
    if (d > 0) windPos++; else if (d < 0) windNeg++;
  }
};

for (const w of worlds) {
  const sectors = parseMetr(await store.readPath(WORLDS[w]));
  let resolved = 0, inLtb = 0, parsed = 0, empty = 0, failed = 0, tris = 0, verts = 0, bytes = 0, lod0Tris = 0;
  let inBox = 0, outBox = 0, upFaces = 0, downFaces = 0, maxTris = 0;
  const field5 = new Map<number, number>();
  const ratios: number[] = [];
  const fails: string[] = [];
  for (const s of sectors) {
    const rid = index.get(s.path.toLowerCase());
    if (rid === undefined) continue;
    resolved++;
    if (!store.has(rid)) continue;
    inLtb++;
    const b = await store.read(rid);
    bytes += b.length;
    try {
      const rm = parseChunkFile(b).find((c) => c.tag === 'RMSH');
      if (rm) { const p = payload(b, rm); const f = new DataView(p.buffer, p.byteOffset).getUint32(16, true); field5.set(f, (field5.get(f) ?? 0) + 1); }
      const sl = parseSlod(b);
      parsed++;
      if (!sl.meshes.length) { empty++; continue; }
      const m = sl.meshes[0];
      tris += m.triangleCount; verts += m.vertexCount; maxTris = Math.max(maxTris, m.triangleCount);
      // coordinate-space check: world = local + (min.x, 0, min.z) should land in the sector's XZ box (1% slack)
      const [ox, , oz] = slodWorldOffset(s);
      const slackX = (s.max[0] - s.min[0]) * 0.01 + 1, slackZ = (s.max[2] - s.min[2]) * 0.01 + 1;
      for (let i = 0; i < m.vertexCount; i++) {
        const x = m.vertices[i * 8] + ox, z = m.vertices[i * 8 + 2] + oz;
        if (x >= s.min[0] - slackX && x <= s.max[0] + slackX && z >= s.min[2] - slackZ && z <= s.max[2] + slackZ) inBox++; else outBox++;
      }
      // winding: which way do horizontal faces' (b-a)x(c-a) normals point
      const v = m.vertices, ix = m.indices;
      for (let t = 0; t < ix.length; t += 3) {
        const a = ix[t] * 8, bb = ix[t + 1] * 8, c = ix[t + 2] * 8;
        const ux = v[bb] - v[a], uz = v[bb + 2] - v[a + 2], wx = v[c] - v[a], wz = v[c + 2] - v[a + 2];
        const uy = v[bb + 1] - v[a + 1], wy = v[c + 1] - v[a + 1];
        const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
        const len = Math.hypot(nx, ny, nz);
        if (len > 0 && Math.abs(ny) / len > 0.9) { if (ny > 0) upFaces++; else downFaces++; }
      }
      if (lod0 && store.has(s.sid)) {
        let t0 = 0;
        for (const pf of parseSid(await store.read(s.sid)).prefabs) {
          if (!eprfs.has(pf.rid)) {
            let e: Eprf | null = null;
            try { e = store.has(pf.rid) ? parseEprf(await store.read(pf.rid)) : null; } catch { /* counted as missing */ }
            eprfs.set(pf.rid, e);
            if (e && eprfs.size % 20 === 0) for (const mm of e.lods[0]?.meshes ?? []) windSample(mm.vertices, mm.indices);
          }
          for (const mm of eprfs.get(pf.rid)?.lods[0]?.meshes ?? []) t0 += mm.triangleCount;
        }
        lod0Tris += t0;
        if (t0) ratios.push(m.triangleCount / t0);
      }
    } catch (e) {
      failed++;
      if (fails.length < 5) fails.push(`${s.name} ${ridHex(rid)}: ${(e as Error).message}`);
    }
  }
  console.log(`\n${w}: ${sectors.length} sectors, slod path resolved ${resolved}, in rezmap.ltb ${inLtb}, parsed ${parsed}, empty ${empty}, failed ${failed}`);
  console.log(`  ${tris} slod triangles, ${verts} vertices, ${(bytes / 1024 / 1024).toFixed(1)} MB read, max ${maxTris} tris per sector, mean ${(tris / Math.max(1, parsed - empty)).toFixed(0)} per non-empty`);
  console.log(`  RMSH field @16 values: ${[...field5].map(([k, v]) => `${k}:${v}`).join(' ')}`);
  console.log(`  vertices (local + sector origin) inside the sector's XZ box: ${inBox} / ${inBox + outBox} (${(100 * inBox / Math.max(1, inBox + outBox)).toFixed(2)}%)`);
  console.log(`  horizontal faces by (b-a)x(c-a): up ${upFaces}, down ${downFaces}`);
  if (lod0) {
    ratios.sort((a, b) => a - b);
    console.log(`  LOD0 prefab triangles ${lod0Tris} (props excluded); slod/LOD0 = ${(tris / Math.max(1, lod0Tris) * 100).toFixed(2)}%, per-sector median ${(100 * (ratios[ratios.length >> 1] ?? 0)).toFixed(2)}%`);
  }
  for (const f of fails) console.log('  FAIL', f);
}
if (lod0) console.log(`\neprf winding sample: (b-a)x(c-a) agrees with stored normal ${windPos}, opposes ${windNeg}`);
console.log('textures: none (slods carry no texture, material or uv data)');
