/**
 * Read-only probe for character creation: parses the install's StartingCharacterData.xml, resolves every clothing
 * choice through its gameobjects.gob record into library.rsia (category, article ordinal, colour) for its sex and every
 * body, and checks the bodies, heads and hairs the screen offers. With the server's data folder (read-only; default
 * the vendored build's `.local/src-ad8aa10bd/data`, or MXO_SERVER_DATA) it also compares the install's mapping with the
 * server's newrsiIDs.csv / mxoClothing.csv and runs the server's resolver (serverRsiRow) on every choice. Prints only.
 *   npx vite-node tools/probe-starting.ts [verbose]
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openStore, ROOT } from './charlib';
import { NodeFS } from './nodefs';
import { parseRsiLibrary, RSI_LIBRARY_RID } from '../src/formats/rsil';
import { parseStartingData, STARTING_DATA_PATH } from '../src/formats/starting-data';
import { GOB_PACK } from '../src/ui/install/gob';
import { parseSta, STA } from '../src/ui/install/sta';
import { CLOTHING_SLOTS, CreationCatalog, SLOT_INFO, marginFields, serverRsiRow, serverRsi, startingClothes, type Appearance, type ServerTables, type Sex } from '../src/game/appearance';
import { readCreationGob, TRAITS } from '../src/game/creation-data';

const verbose = process.argv.includes('verbose');
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const store = await openStore();
const t0 = performance.now();
const lib = parseRsiLibrary(await store.read(RSI_LIBRARY_RID));
const starting = parseStartingData(await store.readPath(STARTING_DATA_PATH));
const strings = parseSta(await store.read(STA.client));
const goids = [...new Set(starting.options.flatMap((o) => o.items.map((i) => i.goid)))];
const gob = await readCreationGob(await new NodeFS(ROOT).open(GOB_PACK), goids, TRAITS, strings);
const catalog = new CreationCatalog(lib, starting, gob.clothes);
console.log(`read in ${Math.round(performance.now() - t0)} ms: ${starting.options.length} option groups, ${goids.length} clothing GOIDs (${gob.clothes.size} with clothing records), ` +
  `${starting.tools.length} tools, ${starting.abilities.length} ability codes, experience ${starting.experience}, information ${starting.information}`);
console.log('traits: ' + TRAITS.map((t) => `${t} ${gob.abilities.get(t)?.label ?? '?'}`).join(', '));

let problems = 0;
for (const sex of ['male', 'female'] as Sex[]) {
  const o = catalog.options(sex);
  const s = lib[sex];
  console.log(`\n${sex}: bodies ${o.bodies.map((b) => `${b.value} ${b.name} (ordinal ${b.ordinal})`).join(', ')}; heads ${o.heads.length}, hairs ${o.hairs.length}, facial ${o.facial.length}`);
  for (const slot of CLOTHING_SLOTS) {
    const so = o.clothing[slot];
    const group = starting.options.find((g) => g.sex === sex && g.kind === SLOT_INFO[slot].xml);
    if (!group) { console.log(`  ${slot.padEnd(7)} (no XML group)`); continue; }
    const xmlNames = new Map(group.items.map((i) => [i.goid, i.name]));
    console.log(`  ${slot.padEnd(7)} ${so.required ? 'required' : 'optional'} ${so.items.length}/${group.items.length}: ` + so.items.map((i) => {
      // Assembles on every body of the sex?
      const comp = lib.categories[i.info.category].components.filter((c) => c.id === i.info.article);
      const bodies = s.bodies.filter((b) => b.id).filter((b) => comp.some((c) => c.body === b.id)).length;
      const colors = comp.map((c) => c.colors.length);
      const colorOk = !SLOT_INFO[slot].color || colors.every((n) => i.color < n || n === 0);
      if (bodies !== s.bodies.filter((b) => b.id).length || !colorOk) problems++;
      const xmlName = xmlNames.get(i.goid);
      const nameNote = xmlName && xmlName.toLowerCase() !== i.name.toLowerCase() ? ` [XML name ${xmlName}]` : '';
      return `${i.goid} "${i.label}" ${i.name} -> ${lib.categories[i.info.category].name} #${i.ordinal} colour ${i.color}${bodies < 3 ? ` ON ${bodies} BODIES` : ''}${colorOk ? '' : ` COLOUR OUT OF ${colors}`}${nameNote}`;
    }).join('; '));
  }
  for (const u of o.unresolved) { problems++; console.log(`  UNRESOLVED ${u.slot} ${u.goid}: ${u.why}`); }
  // Every head, hair and facial detail on every body, with the default clothes.
  const base = catalog.defaults(sex);
  console.log(`  default: margin [${marginFields(base, catalog).join(',')}] rsi ${hex(catalog.rsi(base))}  ${catalog.validate(base).join('; ') || 'valid'}`);
}

// ---------------------------------------------------------------- against the server's data (read-only)
const dataDir = process.env.MXO_SERVER_DATA ?? join(import.meta.dirname ?? '.', '..', '..', '..', '.local', 'src-ad8aa10bd', 'data');
const csvAt = (n: string) => [join(dataDir, n), join('C:/Users/russe/Developer/mxo-web/.local/src-ad8aa10bd/data', n)].find(existsSync);
const rsiCsv = csvAt('newrsiIDs.csv'), clothCsv = csvAt('mxoClothing.csv');
if (!rsiCsv || !clothCsv) {
  console.log(`\nno server data folder (${dataDir}): skipping the server comparison`);
} else {
  const rows = readFileSync(rsiCsv, 'latin1').split(/\r?\n/).slice(1).filter(Boolean).map((l) => l.split(','));
  const parts = rows.map(([name, id, internal, type, gender]) => ({ name, id: +id, internal: +internal, type, gender: +gender }));
  const cloth = new Map(readFileSync(clothCsv, 'latin1').split(/\r?\n/).slice(1).filter(Boolean).map((l) => l.split(';')).map(([g, type, short, , model, color]) => [+g, { id: +g, category: type, name: short, model: +model, color: +color }]));
  const tables: ServerTables = {
    // CharacterAppearance.cs, independent of the installed client library.
    facialDetails: [[102, 101, 100, 103, 104, 105, 106, 118, 119, 120, 124, 125, 123],
      [108, 107, 109, 110, 111, 112, 113, 114, 115, 116, 117, 122]],
    part: (type, id) => { const m = parts.filter((p) => p.type === type && p.id === id); return m.length === 1 ? { internalId: m[0].internal, gender: m[0].gender } : null; },
    apparel: (g) => cloth.get(g) ?? null,
    startingClothes: startingClothes(starting),
  };
  console.log(`\nserver data: ${rsiCsv} (${parts.length} rows), ${clothCsv} (${cloth.size} rows)`);
  for (const sex of ['male', 'female'] as Sex[]) {
    const o = catalog.options(sex), g = sex === 'female' ? 1 : 0;
    for (const [type, list] of [['BODY', o.bodies], ['HEAD', o.heads], ['HAIR', o.hairs]] as const) {
      const diff = list.filter((c) => tables.part(type, c.value)?.internalId !== c.ordinal);
      const missing = parts.filter((p) => p.type === type && p.gender === g && !list.some((c) => c.value === p.id));
      console.log(`  ${sex} ${type}: ${list.length - diff.length}/${list.length} agree` + (diff.length ? `; install ordinal != server internalId for ${diff.map((c) => `${c.value} (${c.name}): ${c.ordinal} vs ${tables.part(type, c.value)?.internalId ?? 'none'}`).join(', ')}` : '') +
        (missing.length ? `; server rows not in the library: ${missing.map((p) => p.id).join(',')}` : ''));
    }
    const cdiff: string[] = [];
    for (const slot of CLOTHING_SLOTS) for (const i of o.clothing[slot].items) {
      const c = cloth.get(i.goid);
      const colorMatters = !!SLOT_INFO[slot].color;
      if (!c || c.model !== i.ordinal || (colorMatters && c.color !== i.color)) cdiff.push(`${i.goid} ${i.name}: install #${i.ordinal}/c${i.color} vs server ${c ? `#${c.model}/c${c.color}` : 'none'}`);
    }
    console.log(`  ${sex} clothing: ${cdiff.length ? 'differs for ' + cdiff.join('; ') : 'all agree'}`);
    // The server's resolver on one change at a time from the default look: packed row vs the install's RSI.
    const base = catalog.defaults(sex);
    const variants: [string, Appearance][] = [['default', base]];
    for (const b of o.bodies) variants.push([`body ${b.value}`, { ...base, body: b.value }]);
    for (const h of o.heads) variants.push([`head ${h.value}`, { ...base, head: h.value }]);
    for (const h of o.hairs) variants.push([`hair ${h.value}`, { ...base, hair: h.value }]);
    for (const f of o.facial) variants.push([`facial ${f.value}`, { ...base, facialDetail: f.value }]);
    for (const slot of CLOTHING_SLOTS) for (const i of [{ goid: 0 }, ...o.clothing[slot].items]) variants.push([`${slot} ${i.goid}`, { ...base, clothes: { ...base.clothes, [slot]: i.goid } }]);
    let same = 0, refused = 0, refusedValid = 0;
    const differ: string[] = [];
    for (const [name, a] of variants) {
      const r = serverRsiRow(marginFields(a, catalog), tables);
      const valid = catalog.validate(a).length === 0;
      if ('error' in r) { refused++; if (valid) { refusedValid++; differ.push(`${name}: server refuses (${r.error})`); } continue; }
      if (!valid) differ.push(`${name}: server accepts what the catalog calls invalid (${catalog.validate(a).join('; ')})`);
      const a13 = hex(catalog.rsi(a)), s13 = hex(serverRsi(r.row).subarray(0, 13));
      if (a13 === s13) same++; else differ.push(`${name}: install ${a13} server ${s13}`);
    }
    console.log(`  ${sex} server resolver on ${variants.length} looks: ${same} pack to the install's RSI, ${refused} refused (${refusedValid} of them valid in the catalog), ${differ.length} differ`);
    if (verbose || differ.length <= 12) for (const d of differ) console.log('    ' + d);
    else console.log('    ' + differ.slice(0, 12).join('\n    ') + `\n    ... (${differ.length - 12} more; verbose for all)`);
  }
}
console.log(`\n${problems ? problems + ' problem(s)' : 'every starting choice resolves and assembles on every body of its sex'}`);
