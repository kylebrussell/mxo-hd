/**
 * docs/PERF.md "Hosted load": builds a world's derived data ahead of time, for a host that serves the install, so a
 * hosted client streams GPU-ready sector bundles and textures (`&derived=<url>`) instead of building them from the raw
 * archives in its workers. It runs the asset workers' own job handler (src/workers/handler.ts) in Node, so the entries
 * are byte for byte what a browser would have put in its OPFS cache, under the same keys.
 *
 *   npx vite-node tools/prebuild.ts -- --out <dir> [--world slums] [--preset medium] [--around x,z] [--radius 30000]
 *        [--tiers 0,1,2] [--no-slod] [--no-textures] [--no-nav] [--interiors] [--env bluesky2,default] [--jobs 8] [--brotli 9]
 *
 * - Reads the install at MXO_INSTALL (or web/.env.local) read-only.
 * - Writes `<out>/v<CACHE_VERSION>-<install key>/`: `<key>.bin` (as the OPFS cache), `<key>.bin.br` (brotli, what a
 *   CDN sends with `Content-Encoding: br`; tools/cdn-serve.mjs does) and `index.json` (the keys, so the client asks only
 *   for what is there).
 * - `--out` must be outside the repository: the output is derived from the game's files and never goes in a repo.
 * - Already-built entries are kept (a rerun adds what is missing). `--jobs N` splits the sectors across N processes.
 */
import { readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { brotliCompress, constants as zc } from 'node:zlib';
import { NodeFS } from './nodefs';
import { createHandler } from '../src/workers/handler';
import { parseMetr, WORLDS } from '../src/formats/metr';
import { MxoWasm } from '../src/wasm';
import { CACHE_VERSION, DerivedStore, derivedDirName, installKey } from '../src/cache/opfs';
import { bundleTextures, tierParams } from '../src/world/sector-build';
import { boxDistanceXZ, quality } from '../src/world/quality';
import { PRESET_NAMES, presetWorldQuality, type PresetName } from '../src/render/settings';
import type { Job } from '../src/workers/protocol';
import { buildSectorNavPack, navPackKey, packSectorNav } from '../src/world/sector-nav-pack';
import type { NavPolygon } from '../src/world/nav';

const argv = process.argv.slice(2).filter((a) => a !== '--');
const flag = (k: string) => argv.includes('--' + k);
const opt = (k: string, d?: string) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };

const repo = resolve(import.meta.dirname ?? new URL('.', import.meta.url).pathname, '..', '..');
const outArg = opt('out');
if (!outArg) { console.error('prebuild: --out <dir> is required (outside the repository)'); process.exit(1); }
const out = resolve(outArg);
const rel = relative(repo, out);
if (!rel.startsWith('..') && !isAbsolute(rel)) { console.error(`prebuild: ${out} is inside the repository; derived game data never goes in a repo`); process.exit(1); }
const envInstall = (() => { try { return /^MXO_INSTALL=(.*)$/m.exec(readFileSync(resolve(repo, 'web', '.env.local'), 'utf8'))?.[1]?.trim(); } catch { return undefined; } })();
const root = process.env.MXO_INSTALL ?? envInstall;
if (!root) { console.error('prebuild: set MXO_INSTALL (or web/.env.local) to the MxO folder'); process.exit(1); }

const world = opt('world', 'slums')!;
const metr = WORLDS[world] ?? world;
// docs/PERF.md frame round 29: the tiers exactly as the client asks for them. The client's quality is the player's
// preset through worldQuality (render/settings.ts): drawDistance scales tier 1's LOD switch (medium 1.25 -> 7500, not
// the QUALITY table's 6000), so a prebuild keyed on the table missed every tier-1 bundle and hosted clients built them
// from raw records. A list (`--preset medium,high`) adds each preset's tier 1; tiers 0 and 2 don't depend on it.
const presets = opt('preset', 'medium')!.split(',').map((n) => (PRESET_NAMES as string[]).includes(n) ? presetWorldQuality(n as PresetName) : quality(n));
const preset = presets[0];
const tiers = (opt('tiers', '0,1,2')!).split(',').map(Number);
const around = opt('around')?.split(',').map(Number);
const radius = Number(opt('radius', 'Infinity'));
const shard = opt('shard')?.split('/').map(Number) as [number, number] | undefined;
const jobs = Number(opt('jobs', '1'));
const level = Number(opt('brotli', '9'));

/** A plain directory as the handler's derived-data cache. */
class DirStore implements DerivedStore {
  written: string[] = [];
  constructor(readonly dir: string) {}
  async get(key: string) { try { return new Uint8Array(await readFile(join(this.dir, key + '.bin'))); } catch { return null; } }
  private writes: Promise<void>[] = [];
  put(key: string, bytes: Uint8Array) { const w = writeFile(join(this.dir, key + '.bin'), bytes).then(() => { this.written.push(key); }); this.writes.push(w); return w; }
  /** The handler writes after it replies; wait for those before compressing. */
  async flush() { await Promise.all(this.writes); }
}

const t0 = performance.now();
const fs = new NodeFS(root);
const key = await installKey(fs);
const dir = join(out, derivedDirName(key));
await mkdir(dir, { recursive: true });

if (jobs > 1 && !shard) {
  // the parent: N shards in child processes, then the index
  const cli = resolve(repo, 'web', 'node_modules', 'vite-node', 'vite-node.mjs');
  const rest = argv.filter((a, j, all) => !(a === '--jobs' || all[j - 1] === '--jobs'));
  const runs = Array.from({ length: jobs }, (_, i) => new Promise<number>((ok) => {
    const p = spawn(process.execPath, [cli, resolve(repo, 'web', 'tools', 'prebuild.ts'), '--', ...rest, '--shard', `${i}/${jobs}`], { stdio: ['ignore', 'inherit', 'inherit'], cwd: resolve(repo, 'web') });
    p.on('exit', (c) => ok(c ?? 1));
  }));
  const codes = await Promise.all(runs);
  if (codes.some((c) => c)) console.error(`prebuild: ${codes.filter((c) => c).length} shard(s) failed`);
  await writeIndex();
  process.exit(codes.some((c) => c) ? 1 : 0);
}

const wasm = await MxoWasm.load(await readFile(resolve(repo, 'web', 'public', 'wasm', 'mxo.wasm')));
const cache = new DirStore(dir);
const h = await createHandler({ fs, supportsBC: true, wasm, cache });
const infos = parseMetr(await h.ctx.store.readPath(metr));
let sectors = infos.map((s) => ({ s, d: around ? boxDistanceXZ([around[0], 0, around[1]], s.min, s.max) : 0 })).filter((x) => x.d <= radius).sort((a, b) => a.d - b.d).map((x) => x.s);
if (shard) sectors = sectors.filter((_, i) => i % shard[1] === shard[0]);
const tp = tierParams(preset);
/** Each tier's distinct params over the presets asked for (bundleCacheKey includes them). */
const tierVariants = tiers.map((t) => [...new Map(presets.map((p) => { const x = tierParams(p)[t]; return [`${x.lodDistance}-${x.propMinSize}`, x] as const; })).values()]);
const tag = shard ? `[${shard[0]}/${shard[1]}] ` : '';
console.log(`${tag}prebuild ${world} (${metr}), ${preset.name}, ${sectors.length} sectors, tiers ${tiers.join(',')} -> ${dir}`);

const run = async (job: Job) => { try { return (await h.run(job)).result; } catch (e) { return { type: 'error', error: (e as Error).message } as const; } };
const slodIdx = await run({ type: 'slodIndex', paths: infos.map((s) => s.path.toLowerCase()) });
// the sky of each environment asked for (the RPC 06 names: --env bluesky2,...)
if (!shard || shard[0] === 0) for (const env of (opt('env', 'bluesky2,default')!).split(',')) await run({ type: 'sky', env });
// the GOB's field tables (src/ui/install/gob-tables.ts): one entry for the install
if (!shard || shard[0] === 0) await run({ type: 'gobTables' });
const slod = new Map(slodIdx.type === 'slodIndex' ? slodIdx.index : []);
const textures = new Set<number>();
const inav = new Map<number, Promise<NavPolygon[] | null>>();
let built = 0, failed = 0, interiorParts = 0;
const lightmaps = new Set<string>();
for (const [i, s] of sectors.entries()) {
  for (const [ti, tier] of tiers.entries()) for (const params of tierVariants[ti]) {
    const r = await run({ type: 'ext', sector: s, tier, params, metr });
    if (r.type === 'bundle') { built++; for (const t of bundleTextures(r.bundle).textures) textures.add(t); } else failed++;
  }
  // the sector's nav and statics as one entry (src/world/sector-nav-pack.ts), what the page reads before control
  if (!flag('no-nav') && s.nav && h.ctx.store.has(s.nav) && !(await cache.get(navPackKey(metr, s.index)))) {
    try { await cache.put(navPackKey(metr, s.index), packSectorNav(await buildSectorNavPack(h.ctx.store, s, inav))); } catch { failed++; }
  }
  // docs/PERF.md frame round 29, opt-in (`--interiors`): the sector's interiors as the client asks for them near the camera
  // (the placement index, then one lightmapped part per placement), with their textures and baked lightmaps. Measured: ~8x
  // the prebuilt data (3.9 GiB brotli for the Slums) for about the same requests and bytes per player, less worker work.
  if (flag('interiors') && s.sidi) {
    const idx = await run({ type: 'intIndex', sector: s, metr });
    const n = idx.type === 'intIndex' ? idx.boxes.length / 6 : 0;
    for (let k = 0; k < n; k++) {
      const r = await run({ type: 'intPart', sector: s, index: k, lightmaps: true, metr });
      if (r.type === 'bundle') { built++; interiorParts++; const t = bundleTextures(r.bundle); for (const x of t.textures) textures.add(x); for (const x of t.lightmaps) lightmaps.add(x); } else failed++;
    }
  }
  if (!flag('no-slod') && slod.has(s.path.toLowerCase())) {
    const r = await run({ type: 'slod', sector: s, rid: slod.get(s.path.toLowerCase())!, metr });
    if (r.type === 'bundle') built++; else failed++;
  }
  if ((i + 1) % 25 === 0) console.log(`${tag}${i + 1}/${sectors.length} sectors, ${built} bundles, ${textures.size} textures seen, ${((performance.now() - t0) / 1000).toFixed(0)} s`);
}
if (!flag('no-textures')) {
  const list = [...textures];
  for (let i = 0; i < list.length; i += 32) await run({ type: 'textures', rids: list.slice(i, i + 32) });
  const lms = [...lightmaps];
  for (let i = 0; i < lms.length; i += 32) await run({ type: 'lightmaps', keys: lms.slice(i, i + 32) });
}
// compress what this process wrote (brotli, as a CDN would send it)
const enc = promisify(brotliCompress);
let raw = 0, packed = 0;
await cache.flush();
for (const k of cache.written) {
  const b = await readFile(join(dir, k + '.bin'));
  const c = await enc(b, { params: { [zc.BROTLI_PARAM_QUALITY]: level, [zc.BROTLI_PARAM_SIZE_HINT]: b.length } });
  await writeFile(join(dir, k + '.bin.br'), c);
  raw += b.length; packed += c.length;
}
console.log(`${tag}done: ${built} bundles (${failed} failed; ${interiorParts} interior parts), ${textures.size} textures, ${lightmaps.size} lightmaps, ${cache.written.length} entries written, ${(raw / 1048576).toFixed(1)} MiB -> ${(packed / 1048576).toFixed(1)} MiB brotli, ${((performance.now() - t0) / 1000).toFixed(0)} s`);
if (!shard) await writeIndex();
// open install handles (NodeFS) can keep a shard alive after its work; it's done
process.exit(failed && !built ? 1 : 0);

async function writeIndex() {
  const names = (await readdir(dir)).filter((n) => n.endsWith('.bin'));
  let bytes = 0, br = 0;
  for (const n of names) {
    bytes += (await stat(join(dir, n))).size;
    if (existsSync(join(dir, n + '.br'))) br += (await stat(join(dir, n + '.br'))).size;
  }
  const keys = names.map((n) => n.slice(0, -4)).sort();
  const index = Buffer.from(JSON.stringify({ version: CACHE_VERSION, installKey: key, world: metr, preset: preset.name, built: new Date().toISOString(), bytes, brotli: br, keys }));
  await writeFile(join(dir, 'index.json'), index);
  await writeFile(join(dir, 'index.json.br'), await promisify(brotliCompress)(index));
  console.log(`prebuild: index of ${keys.length} entries, ${(bytes / 1048576).toFixed(1)} MiB (${(br / 1048576).toFixed(1)} MiB brotli) in ${dir}`);
}
