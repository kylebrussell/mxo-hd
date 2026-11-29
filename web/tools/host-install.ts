/**
 * docs/PERF.md "Hosted load": the browser layout of an install for a host (src/vfs.ts HostedFS reads it).
 *
 *   npx vite-node tools/host-install.ts -- --out <dir outside the repo> [--jobs 8] [--quality 5]
 *
 * Next to the raw install (which the host serves as is, for byte ranges), it writes:
 * - `rec/<rid hex>`: every packed rezmap record as its own file;
 * - `files/<lower-case path>`: every loose file outside packmaps/ (rezmap.ltb, the .metr worlds, …);
 * - `extent/gameobjects.gob`: the GOB region of gameobjects.pkb (it has no rezmap record);
 * - `files.json`: every install file's size, and what is above.
 * A file is stored brotli-compressed as `<name>.br` when that saves at least 10%, else as is; the host sends `.br`
 * with `Content-Encoding: br` (tools/cdn-serve.mjs does). Reads MXO_INSTALL (or web/.env.local) read-only. The output
 * is the game's data: it never goes in a repository.
 */
import { mkdir, readFile, writeFile, open, readdir, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { brotliCompress, constants as zc } from 'node:zlib';
import { RezMap, REZ_FLAG_PACKED } from '../src/formats/rezmap';
import { GOB_END, GOB_PACK, GOB_START } from '../src/ui/install/gob';
import type { HostedManifest } from '../src/vfs';

const argv = process.argv.slice(2).filter((a) => a !== '--');
const opt = (k: string, d?: string) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const repo = resolve(import.meta.dirname ?? new URL('.', import.meta.url).pathname, '..', '..');
const outArg = opt('out');
if (!outArg) { console.error('host-install: --out <dir> is required (outside the repository)'); process.exit(1); }
const out = resolve(outArg);
const rel = relative(repo, out);
if (!rel.startsWith('..') && !isAbsolute(rel)) { console.error(`host-install: ${out} is inside the repository; game data never goes in a repo`); process.exit(1); }
const envInstall = (() => { try { return /^MXO_INSTALL=(.*)$/m.exec(readFileSync(resolve(repo, 'web', '.env.local'), 'utf8'))?.[1]?.trim(); } catch { return undefined; } })();
const root = process.env.MXO_INSTALL ?? envInstall;
if (!root) { console.error('host-install: set MXO_INSTALL (or web/.env.local) to the MxO folder'); process.exit(1); }
const jobs = Number(opt('jobs', '1'));
const shard = opt('shard')?.split('/').map(Number) as [number, number] | undefined;
const quality = Number(opt('quality', '5'));
const enc = promisify(brotliCompress);

/** Every file under the install: lower-case relative path -> real path. */
async function walk(dir: string, base = ''): Promise<Map<string, string>> {
  const m = new Map<string, string>();
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const r = base ? base + '/' + e.name : e.name;
    if (e.isDirectory()) for (const [k, v] of await walk(join(dir, e.name), r)) m.set(k, v);
    else if (e.isFile()) m.set(r.toLowerCase(), join(dir, e.name));
  }
  return m;
}

let raw = 0, sent = 0, count = 0;
async function store(name: string, bytes: Uint8Array) {
  const full = join(out, name);
  await mkdir(dirname(full), { recursive: true });
  const c = bytes.length >= 256 ? await enc(bytes, { params: { [zc.BROTLI_PARAM_QUALITY]: quality, [zc.BROTLI_PARAM_SIZE_HINT]: bytes.length } }) : null;
  if (c && c.length < bytes.length * 0.9) { await writeFile(full + '.br', c); sent += c.length; } else { await writeFile(full, bytes); sent += bytes.length; }
  raw += bytes.length; count++;
}

const t0 = performance.now();
const files = await walk(root);
const rez = RezMap.parse(await readFile(files.get('rezmap.ltb')!));
const records = [...rez.records.values()].filter((r) => r.flags & REZ_FLAG_PACKED && r.pack).sort((a, b) => (a.pack! < b.pack! ? -1 : a.pack! > b.pack! ? 1 : a.offset - b.offset));
const whole = [...files.keys()].filter((k) => !k.startsWith('packmaps/'));

if (jobs > 1 && !shard) {
  const cli = resolve(repo, 'web', 'node_modules', 'vite-node', 'vite-node.mjs');
  const rest = argv.filter((a, j, all) => !(a === '--jobs' || all[j - 1] === '--jobs'));
  const codes = await Promise.all(Array.from({ length: jobs }, (_, i) => new Promise<number>((ok) => {
    const p = spawn(process.execPath, [cli, resolve(repo, 'web', 'tools', 'host-install.ts'), '--', ...rest, '--shard', `${i}/${jobs}`], { stdio: ['ignore', 'inherit', 'inherit'], cwd: resolve(repo, 'web') });
    p.on('exit', (c) => ok(c ?? 1));
  })));
  await manifest();
  process.exit(codes.some((c) => c) ? 1 : 0);
}

const mine = <T>(list: T[]) => (shard ? list.filter((_, i) => i % shard[1] === shard[0]) : list);
const tag = shard ? `[${shard[0]}/${shard[1]}] ` : '';
// records, pack by pack (one open handle each)
let lastPack = '', fh: Awaited<ReturnType<typeof open>> | null = null;
for (const r of mine(records)) {
  if (r.pack !== lastPack) { await fh?.close(); fh = await open(files.get('packmaps/' + r.pack!.toLowerCase())!, 'r'); lastPack = r.pack!; }
  const b = new Uint8Array(r.size);
  await fh!.read(b, 0, r.size, r.offset);
  await store('rec/' + (r.rid >>> 0).toString(16).padStart(8, '0'), b);
  if (count % 5000 === 0) console.log(`${tag}${count} files, ${(raw / 1048576).toFixed(0)} MiB -> ${(sent / 1048576).toFixed(0)} MiB, ${((performance.now() - t0) / 1000).toFixed(0)} s`);
}
await fh?.close();
for (const k of mine(whole)) await store('files/' + k, await readFile(files.get(k)!));
if (!shard || shard[0] === 0) {
  const g = await open(files.get(GOB_PACK)!, 'r');
  const b = new Uint8Array(GOB_END - GOB_START);
  await g.read(b, 0, b.length, GOB_START);
  await g.close();
  await store('extent/gameobjects.gob', b);
}
console.log(`${tag}done: ${count} files, ${(raw / 1048576).toFixed(0)} MiB -> ${(sent / 1048576).toFixed(0)} MiB stored, ${((performance.now() - t0) / 1000).toFixed(0)} s`);
if (!shard) await manifest();

async function manifest() {
  const sizes: Record<string, number> = {};
  for (const [k, v] of files) sizes[k] = (await stat(v)).size;
  const m: HostedManifest = { version: 1, files: sizes, whole, extents: [{ path: GOB_PACK, start: GOB_START, end: GOB_END, file: 'extent/gameobjects.gob' }], records: true };
  const j = Buffer.from(JSON.stringify(m));
  await writeFile(join(out, 'files.json'), j);
  await writeFile(join(out, 'files.json.br'), await enc(j));
  console.log(`host-install: manifest of ${files.size} files, ${records.length} records, ${whole.length} loose files -> ${out}`);
}
