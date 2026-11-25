/**
 * Read-only coverage probe for the character formats: runs every parser over every .ska/.mga/.moa/.ana/.tbl in the
 * install (listed by rezmap.lta) plus library.rsia, and prints statistics only. Writes nothing.
 *   npx vite-node tools/probe-chars.ts [ext...]
 */
import { openStore, listExt } from './charlib';
import { parseSkeleton } from '../src/formats/ska';
import { parseMga } from '../src/formats/mga';
import { parseMoa, MoaNode } from '../src/formats/moa';
import { parseAna } from '../src/formats/ana';
import { parseAnimTable } from '../src/formats/animtbl';
import { parseRsiLibrary, RSI_LIBRARY_RID } from '../src/formats/rsil';

const want = new Set(process.argv.slice(2));
const on = (e: string) => !want.size || want.has(e);
const store = await openStore();
const t0 = performance.now();

async function run(ext: string, fn: (b: Uint8Array, rid: number) => void | string[]) {
  const list = listExt(ext);
  let ok = 0, fail = 0, missing = 0, bytes = 0;
  const errors = new Map<string, { n: number; example: string }>();
  const notes = new Map<string, number>();
  const t = performance.now();
  for (const [rid, path] of list) {
    if (!store.has(rid)) { missing++; continue; }
    const b = await store.read(rid);
    bytes += b.length;
    try {
      const n = fn(b, rid);
      if (n) for (const k of n) notes.set(k, (notes.get(k) ?? 0) + 1);
      ok++;
    } catch (e) {
      fail++;
      const k = (e as Error).message.replace(/0x[0-9a-f]+|\d+/g, 'N');
      const x = errors.get(k) ?? { n: 0, example: path };
      x.n++; errors.set(k, x);
    }
  }
  console.log(`${ext.padEnd(4)} files ${list.length}  parsed ${ok}  failed ${fail}  not in rezmap.ltb ${missing}  ${(bytes / 1e6).toFixed(1)} MB  ${Math.round(performance.now() - t)} ms`);
  if (notes.size) console.log('     ', Object.fromEntries([...notes].sort((a, b) => b[1] - a[1]).slice(0, 12)));
  for (const [k, v] of errors) console.log(`      error x${v.n}: ${k}  e.g. ${v.example}`);
}

if (on('ska')) await run('ska', (b) => { const s = parseSkeleton(b); return [`bones ${s.bones.length > 40 ? '>40' : s.bones.length}`]; });
if (on('mga')) await run('mga', (b) => {
  const m = parseMga(b);
  const out: string[] = [`lods ${m.lods.length}`];
  for (const l of m.lods) {
    out.push(`kind ${l.kind}`);
    for (let v = 0; v < l.vertexCount; v++) {
      const s = l.weights[v * 4] + l.weights[v * 4 + 1] + l.weights[v * 4 + 2] + l.weights[v * 4 + 3];
      if (Math.abs(s - 1) > 1e-3) { out.push('weights != 1'); break; }
    }
    let bad = 0;
    for (let v = 0; v < l.vertexCount; v++) { const n = Math.hypot(l.normals[v * 3], l.normals[v * 3 + 1], l.normals[v * 3 + 2]); if (Math.abs(n - 1) > 0.05) bad++; }
    if (bad) out.push('non-unit normals');
  }
  return out;
});
if (on('moa')) await run('moa', (b) => {
  const m = parseMoa(b);
  const count = (n: MoaNode): number => n.parts.length + n.children.reduce((a, c) => a + count(c), 0);
  return [`parts ${Math.min(count(m), 20)}`, `children ${m.children.length}`];
});
if (on('ana')) await run('ana', (b) => { const a = parseAna(b); return [a.events.length ? 'has events' : 'no events']; });
if (on('tbl')) await run('tbl', (b) => { const t = parseAnimTable(b); return [`groups ${t.groups.length}`]; });
if (on('rsia')) {
  const t = performance.now();
  const lib = parseRsiLibrary(await store.read(RSI_LIBRARY_RID));
  const comps = lib.categories.reduce((a, c) => a + c.components.length, 0);
  const variants = lib.categories.reduce((a, c) => a + c.components.reduce((x, k) => x + k.variants.length, 0), 0);
  const colors = lib.categories.reduce((a, c) => a + c.components.reduce((x, k) => x + k.colors.length, 0), 0);
  console.log(`rsia library.rsia: ${lib.categories.length} categories, ${comps} component records, ${variants} variants, ${colors} colour options; ` +
    `male ${lib.male.bodies.filter((x) => x.id).length} bodies / ${lib.male.items.map((i) => i.length).join(',')} items, ` +
    `female ${lib.female.bodies.filter((x) => x.id).length} bodies; bits M ${lib.male.bitWidths.join(',')} F ${lib.female.bitWidths.join(',')} ` +
    `${Math.round(performance.now() - t)} ms`);
}
console.log(`total ${Math.round(performance.now() - t0)} ms`);
