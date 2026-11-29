/**
 * Read-only census of .rsa render styles in a local install. Prints statistics only; writes nothing.
 *   npx vite-node tools/probe-rsa.ts [MxO folder] [worlds=slums,downtown] [maxSectors]
 * Render styles are found by: rezmap.lta ".rsa" lines, material RSDB references, rezmap type 0x05020100, and a
 * header sniff (u16 5, u16 3, body size = size - 0x20) of small records in the packs that hold render styles.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { mergeMaterialLibraries, type Material } from '../src/formats/mla';
import { parseMetr, WORLDS } from '../src/formats/metr';
import { parseSid } from '../src/formats/sid';
import { ridHex } from '../src/formats/rezmap';
import { colorOpName, parseRsa, renderStyleKey, type RenderStyle } from '../src/formats/rsa';

const root = (process.argv[2] || undefined) ?? process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const worlds = (process.argv[3] ?? 'slums,downtown').split(',').filter(Boolean);
const maxSectors = Number(process.argv[4] ?? 1e9);

const store = await AssetStore.open(new NodeFS(root));
const names = new Map<number, string>();
try {
  const lta = await readFile(join(root, 'rezmap.lta'), 'latin1');
  for (const line of lta.split(/\r?\n/)) {
    const m = /^([0-9A-Fa-f]{8}) [0-9A-Fa-f]{8} "([^"]+\.rsa)"/i.exec(line);
    if (m) names.set(parseInt(m[1], 16), m[2].replace(/^resource\//i, ''));
  }
} catch { console.log('rezmap.lta not readable; enumerating without names'); }

const mats = mergeMaterialLibraries(await store.readMaterialLibraries());
const rids = new Set<number>(names.keys());
const sources = { lta: names.size, materials: 0, type: 0, sniff: 0 };
for (const m of mats.values()) if (m.renderStyle && !rids.has(m.renderStyle)) { rids.add(m.renderStyle); sources.materials++; }
const rsPacks = new Set<string>();
for (const rid of rids) { const r = store.rez.get(rid); if (r?.pack) rsPacks.add(r.pack); }
for (const r of store.rez.records.values()) {
  if (r.type === 0x05020100 && !rids.has(r.rid)) { rids.add(r.rid); sources.type++; }
}
for (const r of store.rez.records.values()) {
  if (rids.has(r.rid) || !r.pack || !rsPacks.has(r.pack) || r.size < 0x200 || r.size > 0x10000) continue;
  const b = await store.read(r.rid);
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (d.getUint16(0, true) === 5 && d.getUint16(2, true) === 3 && d.getUint32(0x14, true) === b.length - 0x20) { rids.add(r.rid); sources.sniff++; }
}
console.log(`render styles: ${rids.size} candidates`, sources, 'packs', [...rsPacks]);

const parsed = new Map<number, RenderStyle>();
const failures: string[] = [];
let missing = 0;
for (const rid of rids) {
  if (!store.has(rid)) { missing++; continue; }
  try { parsed.set(rid, parseRsa(await store.read(rid))); }
  catch (e) { failures.push(`${ridHex(rid)} ${names.get(rid) ?? ''}: ${(e as Error).message}`); }
}
console.log(`parsed ${parsed.size}, failed ${failures.length}, missing from rezmap.ltb ${missing}`);
for (const f of failures) console.log('  FAIL', f);

const inc = (m: Map<string, number>, k: string, w = 1) => m.set(k, (m.get(k) ?? 0) + w);
const show = (m: Map<string, number>) => Object.fromEntries([...m].sort((a, b) => b[1] - a[1]));

function census(label: string, items: [RenderStyle, number][]) {
  const c = {
    blend: new Map<string, number>(), blendMode: new Map<string, number>(), cull: new Map<string, number>(),
    depth: new Map<string, number>(), zMode: new Map<string, number>(), alpha: new Map<string, number>(),
    stages: new Map<string, number>(), passes: new Map<string, number>(), env: new Map<string, number>(),
    lit: new Map<string, number>(), shaders: new Map<string, number>(), ops: new Map<string, number>(),
    texGen: new Map<string, number>(), sources: new Map<string, number>(), keys: new Map<string, number>(),
  };
  let total = 0;
  for (const [rs, w] of items) {
    total += w;
    inc(c.blend, rs.blend, w); inc(c.blendMode, String(rs.blendMode), w); inc(c.cull, rs.cull, w);
    inc(c.depth, `${rs.depthTest ? 'test' : 'notest'}/${rs.depthWrite ? 'write' : 'nowrite'}`, w);
    inc(c.zMode, String(rs.passes[0].zMode), w);
    inc(c.alpha, rs.alphaTest ? `${rs.alphaFunc} ${rs.passes[0].alphaRef}` : 'none', w);
    inc(c.stages, String(rs.stages.length), w); inc(c.passes, String(rs.passes.length), w);
    inc(c.env, rs.envMap ? `env:${rs.envSource}` : 'none', w); inc(c.lit, rs.dynamicLight ? 'lit' : 'fullbright', w);
    inc(c.shaders, rs.shaders ? 'shader' : 'fixed', w);
    for (const s of rs.stages) {
      inc(c.ops, colorOpName(s.colorOp), w); inc(c.texGen, s.texGen, w);
      if (s.source) inc(c.sources, s.source, w);
    }
    inc(c.keys, '0x' + renderStyleKey(rs).toString(16), w);
  }
  console.log(`\n== ${label}: total weight ${total}`);
  for (const [k, v] of Object.entries(c)) console.log(`  ${k.padEnd(9)}`, JSON.stringify(show(v)));
}
census('all parsed render styles', [...parsed.values()].map((r) => [r, 1]));

// Input-table keys and their mapTo kinds across all styles.
const inKinds = new Map<string, number>();
for (const rs of parsed.values()) for (const i of rs.inputs) inc(inKinds, `${i.key}:${i.mapTo}/${i.extra}`);
console.log('\ninputs (key:mapTo/extra)', JSON.stringify(show(inKinds)));

// Material usage.
const rsdbKeys = new Map<string, number>();
for (const m of mats.values()) for (const k of Object.keys(m.params)) inc(rsdbKeys, k);
console.log(`\nmaterials ${mats.size}; RSDB keys`, JSON.stringify(show(rsdbKeys)));
const byMat: [RenderStyle, number][] = [];
let matNoRs = 0;
for (const m of mats.values()) { const rs = parsed.get(m.renderStyle); if (rs) byMat.push([rs, 1]); else matNoRs++; }
console.log(`materials whose render style did not parse/resolve: ${matNoRs}`);
census('materials (one per material)', byMat);

// World usage: weight by material token occurrences in sector prefab/prop instances.
const tokenUse = new Map<string, number>();
for (const w of worlds) {
  const path = WORLDS[w];
  if (!path) { console.log('unknown world', w); continue; }
  const sectors = parseMetr(await store.readPath(path)).slice(0, maxSectors);
  let n = 0;
  for (const s of sectors) {
    if (!store.has(s.sid)) continue;
    let st;
    try { st = parseSid(await store.read(s.sid)); } catch { continue; }
    n++;
    for (const p of st.prefabs) {
      for (const t of p.tokens) if (t) inc(tokenUse, t);
      for (const pi of p.props) for (const t of pi.tokens) if (t) inc(tokenUse, t);
    }
    for (const pi of st.props) for (const t of pi.tokens) if (t) inc(tokenUse, t);
  }
  console.log(`\n${w}: ${n}/${sectors.length} sectors read`);
}
const worldItems: [RenderStyle, number][] = [];
const rsUse = new Map<string, number>();
let tokMiss = 0, rsMiss = 0;
for (const [t, w] of tokenUse) {
  const m: Material | undefined = mats.get(t);
  if (!m) { tokMiss += w; continue; }
  const rs = parsed.get(m.renderStyle);
  if (!rs) { rsMiss += w; continue; }
  worldItems.push([rs, w]);
  inc(rsUse, `${ridHex(m.renderStyle)} ${names.get(m.renderStyle) ?? '?'}`, w);
}
console.log(`token uses: ${[...tokenUse.values()].reduce((a, b) => a + b, 0)} (${tokenUse.size} distinct); unknown material ${tokMiss}; unresolved style ${rsMiss}`);
census(`world material uses (${worlds.join('+')})`, worldItems);
console.log('\n  by style', JSON.stringify(show(rsUse), null, 1));
