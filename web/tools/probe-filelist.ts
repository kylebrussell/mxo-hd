/**
 * Read-only check of the webkitdirectory install path (src/platform/filelist-fs.ts) against the real install: lists
 * the install as <input webkitdirectory> would (lazy file-backed Blobs with webkitRelativePath, the folder ABOVE MxO
 * chosen), opens the AssetStore through FileListFS, reads records and decodes a texture. Writes nothing.
 *   npx vite-node tools/probe-filelist.ts
 */
import { openAsBlob } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join, relative, dirname, sep } from 'node:path';
import { FileListFS, type FileLike } from '../src/platform/filelist-fs';
import { AssetStore } from '../src/assets';
import { parseTxa } from '../src/formats/txa';

const root = process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const above = dirname(root);
const files: FileLike[] = [];
async function walk(dir: string, depth: number) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (depth < 6) await walk(p, depth + 1); continue; }
    const blob = await openAsBlob(p);
    files.push({ name: e.name, size: (await stat(p)).size, webkitRelativePath: relative(above, p).split(sep).join('/'), slice: (a?: number, b?: number) => blob.slice(a, b) });
  }
}
const t0 = performance.now();
await walk(root, 0);
const fs = new FileListFS(files);
console.log(`listed ${files.length} files under ${above} in ${(performance.now() - t0).toFixed(0)} ms -> ${fs.label}`);
const store = await AssetStore.open(fs);
console.log(`rezmap: ${store.rez.records.size} records`);
let tex = 0, bytes = 0;
for (const [rid] of store.rez.records) {
  const r = store.record(rid);
  if (tex >= 20) break;
  try { const b = await store.read(rid); bytes += b.length; if (b.length > 16) { try { parseTxa(b); tex++; } catch { /* not a texture */ } } } catch (e) { console.log('read failed', rid.toString(16), (e as Error).message); break; }
  void r;
}
console.log(`read ${bytes} bytes; ${tex} records parsed as .txa`);
const again = new FileListFS(fs.entries());
console.log(`worker form (path, file pairs): ${again.size} files, rezmap ${again.has('rezmap.ltb')}`);
