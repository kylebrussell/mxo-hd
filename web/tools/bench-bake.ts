/** Compare the AssemblyScript vertex bake against the plain-TS reference on synthetic data. `npx vite-node tools/bench-bake.ts` */
import { readFileSync } from 'node:fs';
import { MxoWasm, bakeVerticesJS } from '../src/wasm';
import { quatMatrix } from '../src/world/district';

const w = await MxoWasm.load(readFileSync(new URL('../public/wasm/mxo.wasm', import.meta.url)));
const meshVerts = 400, meshes = 2500; // ~1M vertices, the size of the Tutorial district
const verts = new Float32Array(meshVerts * 8).map((_, i) => Math.sin(i));
const idx = new Uint16Array(meshVerts * 3).map((_, i) => i % meshVerts);
const items = Array.from({ length: meshes }, (_, i) => ({ vertices: verts, indices: idx, matrix: quatMatrix([0, Math.sin(i), 0, Math.cos(i)], [i, 0, -i]) }));
for (let round = 0; round < 3; round++) {
  let t = performance.now();
  w.bake(items);
  const wasmMs = performance.now() - t;
  t = performance.now();
  const out = new Float32Array(meshVerts * 8 * meshes);
  const outI = new Uint32Array(idx.length * meshes);
  items.forEach((it, k) => {
    bakeVerticesJS(it.vertices, it.matrix, out, k * meshVerts * 8);
    for (let j = 0; j < idx.length; j++) outI[k * idx.length + j] = idx[j] + k * meshVerts;
  });
  const jsMs = performance.now() - t;
  console.log(`round ${round}: ${(meshVerts * meshes / 1e6).toFixed(1)}M verts  wasm ${wasmMs.toFixed(1)} ms  js ${jsMs.toFixed(1)} ms`);
}
