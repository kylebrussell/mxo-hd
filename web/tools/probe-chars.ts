/**
 * Read-only coverage probe for the character formats: runs every parser over every .ska/.mga/.moa/.ana/.tbl in the
 * install (listed by rezmap.lta) plus library.rsia, and prints statistics only. Writes nothing.
 *   npx vite-node tools/probe-chars.ts [ska mga moa ana tbl rsia] [assemble]
 */
import { openStore, listExt } from './charlib';
import { parseSkeleton } from '../src/formats/ska';
import { parseMga } from '../src/formats/mga';
import { parseMoa, MoaNode } from '../src/formats/moa';
import { parseAna } from '../src/formats/ana';
import { parseAnimTable } from '../src/formats/animtbl';
import { parseRsiLibrary, RSI_LIBRARY_RID } from '../src/formats/rsil';

const want = new Set(process.argv.slice(2));
const on = (e: string) => ![...want].some((w) => w !== 'assemble') || want.has(e);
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

// Assembly: every character .moa through CharacterLibrary.loadMoa, and every RSI item on every body.
if (want.has('assemble')) {
  const { CharacterLibrary } = await import('../src/character/library');
  const { RSI_FIELDS } = await import('../src/formats/rsil');
  const lib = new CharacterLibrary(store);
  const t = performance.now();
  let ok = 0, fail = 0, withNotes = 0, pieces = 0, idle = 0, walk = 0, run = 0;
  const list = listExt('moa', '/characters');
  const noteKinds = new Map<string, number>();
  for (const [rid] of list) {
    if (!store.has(rid)) continue;
    try {
      const m = await lib.loadMoa(rid);
      ok++; pieces += m.pieces.length; if (m.notes.length) withNotes++;
      for (const n of m.notes) noteKinds.set(n.replace(/[0-9a-f]{8}/g, 'X'), (noteKinds.get(n.replace(/[0-9a-f]{8}/g, 'X')) ?? 0) + 1);
      if (m.rig.find('Left_foot') >= 0) {
        if (await m.loadClip('Stand_Idle1') ?? await m.loadClip('Stand')) idle++;
        if (await m.loadClip('Stand_WalkF')) walk++;
        if (await m.loadClip('Stand_RunF')) run++;
      }
    } catch (e) { fail++; if (fail < 5) console.log('  moa', rid.toString(16), (e as Error).message); }
  }
  console.log(`assemble moa: ${ok} ok, ${fail} failed, ${withNotes} with notes, ${pieces} pieces; humanoids with idle ${idle} walk ${walk} run ${run}  ${Math.round(performance.now() - t)} ms`);
  console.log('  notes', Object.fromEntries(noteKinds));
  const rsi = await lib.rsiLibrary();
  let rok = 0, rfail = 0, rnotes = 0, rpieces = 0;
  for (const [sex, s] of [[0, rsi.male], [1, rsi.female]] as const) {
    for (let body = 0; body < s.bodies.filter((b) => b.id).length; body++) {
      for (let cat = 0; cat < 11; cat++) {
        for (let item = 0; item < (s.items[cat]?.length ?? 0); item++) {
          if (!s.items[cat][item].id) continue;
          const v: any = Object.fromEntries(RSI_FIELDS.map((f) => [f, 0]));
          Object.assign(v, { sex, body, [RSI_FIELDS[cat]]: item });
          try { const m = await lib.loadRsi(v); rok++; rpieces += m.pieces.length; if (m.notes.some((n) => !n.includes('FACIAL_HAIR'))) rnotes++; }
          catch (e) { rfail++; if (rfail < 5) console.log('  rsi', sex, body, cat, item, (e as Error).message); }
        }
      }
    }
  }
  console.log(`assemble rsi (one item varied at a time, every body): ${rok} ok, ${rfail} failed, ${rnotes} with missing pieces, avg ${(rpieces / Math.max(1, rok)).toFixed(1)} pieces`);
}
