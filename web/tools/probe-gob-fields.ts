/**
 * Read-only probe of the GOB's named fields (src/ui/install/gob-fields.ts) against the install and, when it is there,
 * mxo-hd's data/ability_catalog.json (which the server extracted from the same GOB). Prints the type codes of the
 * fields and how many values agree; writes nothing.
 *   npx vite-node tools/probe-gob-fields.ts [catalog.json]
 */
import { readFileSync, existsSync } from 'node:fs';
import { NodeFS } from './nodefs';
import { Gob, GOB_PACK, GOB_START, abilityKey } from '../src/ui/install/gob';
import { parseFieldTables, readRecordFields, ABILITY_FIELDS, PREREQ_SUFFIXES } from '../src/ui/install/gob-fields';

const root = process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const catalogPath = process.argv[2] ?? 'C:/Users/russe/Developer/mxo-web/.local/src-93bd36ca4/data/ability_catalog.json';
const fs = new NodeFS(root);
const src = await fs.open(GOB_PACK);
const gob = await Gob.open(src);
let t = performance.now();
const tablesBytes = await src.read(GOB_START + gob.header.attrsAt, gob.header.componentsAt - gob.header.attrsAt);
const tables = parseFieldTables(tablesBytes, ABILITY_FIELDS, PREREQ_SUFFIXES);
console.log(`field tables: ${tables.length} in ${(performance.now() - t).toFixed(0)} ms`);
const types = new Map<string, Map<number, number>>();
for (const tb of tables) for (const [n, f] of tb) { const m = types.get(n) ?? new Map(); m.set(f.type, (m.get(f.type) ?? 0) + 1); types.set(n, m); }
for (const [n, m] of types) console.log(n.padEnd(40), [...m].map(([k, v]) => `type ${k} ×${v}`).join(', '));

if (existsSync(catalogPath)) {
  const cat = JSON.parse(readFileSync(catalogPath, 'utf8')) as { abilities: { id: number; fields: Record<string, number> }[] };
  let n = 0, agree = 0, disagree = 0;
  const bad: string[] = [];
  t = performance.now();
  for (const a of cat.abilities) {
    const e = gob.index.get(abilityKey(a.id));
    if (!e) continue;
    const rec = await src.read(GOB_START + e.offset, e.size);
    const got = readRecordFields(rec, tables);
    n++;
    const names = new Set([...ABILITY_FIELDS, ...Object.keys(a.fields).filter((k) => PREREQ_SUFFIXES.some((x) => k.endsWith(x)))]);
    for (const k of Object.keys(got)) names.add(k as any);
    for (const name of names) {
      const want = a.fields[name];
      const have = got[name];
      if (want === undefined && have === undefined) continue;
      if (want !== undefined && have !== undefined && Math.abs(want - have) < 1e-3) agree++;
      else { disagree++; if (bad.length < 12) bad.push(`${a.id} ${name}: catalog ${want} gob ${have}`); }
    }
  }
  console.log(`${n} abilities: ${agree} field values agree, ${disagree} differ (${(performance.now() - t).toFixed(0)} ms)`);
  for (const b of bad) console.log('  ', b);
}
