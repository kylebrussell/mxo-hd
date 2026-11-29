/**
 * Read-only: build every sector layer of a world with the same handler the asset workers use (in-process, Node)
 * and print timings and sizes. Writes nothing.
 *   npx vite-node tools/bench-stream.ts [world] [maxSectors] [layers=ext0,ext1,ext2,int,slod]
 */
import { readFile } from 'node:fs/promises';
import { NodeFS } from './nodefs';
import { createHandler } from '../src/workers/handler';
import { parseMetr, WORLDS } from '../src/formats/metr';
import { MxoWasm } from '../src/wasm';
import { DEFAULT_TIERS } from '../src/world/sector-build';
import { bundleBytes } from '../src/world/bundle';
import type { Job } from '../src/workers/protocol';

const root = process.env.MXO_INSTALL;
if (!root) { console.error('Set MXO_INSTALL to your MxO install folder.'); process.exit(1); }
const world = process.argv[2] ?? 'slums';
const max = Number(process.argv[3] ?? 1e9);
const layers = (process.argv[4] ?? 'ext0,ext1,ext2,int,slod').split(',');
const wasm = await MxoWasm.load(await readFile(new URL('../public/wasm/mxo.wasm', import.meta.url)));
const fs = new NodeFS(root);
const t0 = performance.now();
const h = await createHandler({ fs, supportsBC: true, wasm });
console.log(`handler ready in ${(performance.now() - t0).toFixed(0)} ms (${h.ctx.materials.size} materials)`);
const sectors = parseMetr(await h.ctx.store.readPath(WORLDS[world])).slice(0, max);
const idx = await h.run({ type: 'slodIndex', paths: sectors.map((s) => s.path.toLowerCase()) });
const slod = new Map(idx.result.type === 'slodIndex' ? idx.result.index : []);
for (const layer of layers) {
  const ms: number[] = [], tris: number[] = [], bytes: number[] = [], batches: number[] = [];
  let missing = 0, failed = 0;
  const tl = performance.now();
  for (const s of sectors) {
    const job: Job = layer.startsWith('ext')
      ? { type: 'ext', sector: s, tier: Number(layer[3]), params: DEFAULT_TIERS[Number(layer[3])], metr: WORLDS[world] }
      : layer === 'int' ? { type: 'int', sector: s, lightmaps: true, metr: WORLDS[world], centre: [(s.min[0] + s.max[0]) / 2, 500, (s.min[2] + s.max[2]) / 2], radius: 3000, vradius: 1200, cell: 'bench' }
      : { type: 'slod', sector: s, rid: slod.get(s.path.toLowerCase()) ?? 0, metr: WORLDS[world] };
    try {
      const r = await h.run(job);
      if (r.result.type !== 'bundle') continue;
      const b = r.result.bundle;
      ms.push(b.stats.buildMs); tris.push(b.stats.triangles); bytes.push(bundleBytes(b)); batches.push(b.batches.length);
      missing += b.stats.missing;
    } catch (e) { failed++; if (failed < 4) console.log(`  ${layer} ${s.name}: ${(e as Error).message}`); }
  }
  const q = (a: number[]) => { const b = [...a].sort((x, y) => x - y); return b.length ? { avg: +(b.reduce((x, y) => x + y, 0) / b.length).toFixed(1), p50: +b[b.length >> 1].toFixed(1), p95: +b[Math.floor(b.length * 0.95)].toFixed(1), max: +b[b.length - 1].toFixed(1) } : null; };
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  console.log(`${layer}: ${ms.length} built, ${failed} failed, ${missing} missing refs in ${((performance.now() - tl) / 1000).toFixed(1)} s; ` +
    `ms ${JSON.stringify(q(ms))}; tris total ${(sum(tris) / 1e6).toFixed(2)} M per sector ${JSON.stringify(q(tris))}; ` +
    `bytes total ${(sum(bytes) / 2 ** 20).toFixed(0)} MiB; batches/sector ${JSON.stringify(q(batches))}`);
}
