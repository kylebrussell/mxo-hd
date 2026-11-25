/**
 * Read-only coverage probe for the interlock databases. Prints statistics only; writes nothing.
 *   npx vite-node tools/probe-ilb.ts [MxO folder]
 * Parses every resource/interlock/**.ilb and .ilmb listed in rezmap.lta, the .ildb manifests and animations.tbl.
 */
import { readFile } from 'node:fs/promises';
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { readChunks, chunkRoot, Chunk } from '../src/formats/chunk';
import { ridHex } from '../src/formats/rezmap';
import {
  parseIldb, parseIldbManifest, parseAnimationTable, assignMoveIds, findMove, moveRef, InterlockLibrary,
  exchangeMoves, standTransitions, moveAnimations, isStringRule, MOVE_FLAGS, COMBAT_MASTER_RID, Ildb, IlEvent, IlMove,
} from '../src/formats/ilb';

async function installRoot(): Promise<string> {
  if (process.argv[2]) return process.argv[2];
  if (process.env.MXO_INSTALL) return process.env.MXO_INSTALL;
  try {
    const env = await readFile(new URL('../.env.local', import.meta.url), 'utf8');
    const m = /^MXO_INSTALL=(.*)$/m.exec(env);
    if (m) return m[1].trim();
  } catch { /* none */ }
  return 'C:/Users/russe/Developer/mxo-client/MxO';
}

const root = await installRoot();
const t0 = performance.now();
const store = await AssetStore.open(new NodeFS(root));
const lta = await readFile(`${root}/rezmap.lta`, 'latin1');
const pathOf = new Map<number, string>();
const ridsOf = new Map<string, number>();
const anaByBase = new Map<string, number[]>();
for (const line of lta.split(/\r?\n/)) {
  const m = /^([0-9A-F]{8}) [0-9A-F]{8} "([^"]*)"/.exec(line);
  if (!m) continue;
  const rid = parseInt(m[1], 16), path = m[2];
  pathOf.set(rid, path);
  ridsOf.set(path.toLowerCase(), rid);
  if (path.toLowerCase().endsWith('.ana')) {
    const base = path.slice(path.lastIndexOf('/') + 1, -4).toLowerCase();
    (anaByBase.get(base) ?? anaByBase.set(base, []).get(base)!).push(rid);
  }
}

const inc = <K>(m: Map<K, number>, k: K, n = 1) => m.set(k, (m.get(k) ?? 0) + n);
const top = <K>(m: Map<K, number>, n = 12) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n);
const section = (s: string) => console.log(`\n== ${s}`);

// ------------------------------------------------------------------ parse everything
const targets = [...pathOf].filter(([, p]) => /^resource\/interlock\/.*\.(ilb|ilmb)$/i.test(p));
const parsed = new Map<number, Ildb>();
const byKind = new Map<string, { files: number; ok: number; fail: number; groups: number; moves: number; missing: number }>();
const failures: string[] = [];
const tagPaths = new Map<string, number>();
const walkTags = (cs: Chunk[], prefix: string) => { for (const c of cs) { const p = `${prefix}/${c.tag}`; inc(tagPaths, p); walkTags(c.children, p); } };
for (const [rid, path] of targets) {
  const kind = `${path.split('/')[2]} ${path.slice(path.lastIndexOf('.'))}`;
  const k = byKind.get(kind) ?? byKind.set(kind, { files: 0, ok: 0, fail: 0, groups: 0, moves: 0, missing: 0 }).get(kind)!;
  k.files++;
  if (!store.has(rid)) { k.missing++; continue; }
  const bytes = await store.read(rid);
  try {
    const db = parseIldb(bytes);
    if (db.header.size !== bytes.length - 32 || db.header.groupCount !== db.groups.length) throw new Error('header size/count mismatch');
    parsed.set(rid, db);
    k.ok++; k.groups += db.groups.length; k.moves += db.moves.length;
    walkTags(readChunks(bytes, chunkRoot(bytes), bytes.length), '');
  } catch (e) { k.fail++; failures.push(`${ridHex(rid)} ${path}: ${(e as Error).message}`); }
}
section('parse');
console.table(Object.fromEntries(byKind));
console.log('failures', failures.length, failures.slice(0, 5));

section('chunk tag census (all files, path: count)');
for (const [p, n] of [...tagPaths].sort()) console.log(`  ${p.padEnd(32)} ${n}`);

// ------------------------------------------------------------------ field census over every move of every file
const all: IlMove[] = [...parsed.values()].flatMap((d) => d.moves);
const flagValues = new Map<string, number>(), flagBits = new Map<string, number>(), outcomes = new Map<string, number>();
const eventKinds = new Map<string, number>(), anchors = new Map<string, number>(), motions = new Map<string, number>();
const dltm = new Map<string, number>(), hypd = new Map<string, number>(), cameraParam = new Map<number, number>();
let unknownBits = 0, dataExtra = 0, extraChunks = 0, gridSet = [0, 0, 0], durMin = Infinity, durMax = 0, eventAfterEnd = 0, maxEventTime = 0;
let transitionMin = Infinity, transitionMax = -Infinity, unknownEvents = 0, nonMonotonic = 0, transitionGroups = new Map<string, number>();
const animIds = new Map<number, number>();
for (const m of all) {
  inc(flagValues, '0x' + m.flags.toString(16));
  for (const n of m.flagInfo.names) inc(flagBits, n);
  inc(outcomes, m.flagInfo.outcome ?? 'none');
  if (m.flagInfo.unknownBits) unknownBits++;
  if (m.flagInfo.transition) inc(transitionGroups, m.groupName.split(':')[0].replace(/ from .*/, ' from *'));
  if (m.dataExtra) dataExtra++;
  extraChunks += m.extra.length;
  m.grid.sets.forEach((s, i) => { if (s) gridSet[i]++; });
  durMin = Math.min(durMin, m.durationMs); durMax = Math.max(durMax, m.durationMs);
  for (const track of [m.aggressor, m.defender]) {
    let last = -1;
    for (const e of track as IlEvent[]) {
      inc(eventKinds, `${e.tag}:${e.kind}`);
      const t = e.timeMs ?? 0;
      if (t < last) nonMonotonic++;
      last = t;
      maxEventTime = Math.max(maxEventTime, t);
      if (t > m.durationMs) eventAfterEnd++;
      if (e.kind === 'anim' || e.kind === 'refAnim') inc(animIds, e.animId);
      else if (e.kind === 'camera') {
        inc(anchors, e.anchor); inc(motions, e.motion); inc(cameraParam, e.param);
        transitionMin = Math.min(transitionMin, e.transition); transitionMax = Math.max(transitionMax, e.transition);
      } else if (e.kind === 'dilateTime') inc(dltm, [e.duration, e.param, e.scale].map((x) => +x.toFixed(3)).join('/'));
      else if (e.kind === 'startStop') inc(hypd, String(e.value));
      else if (e.kind === 'unknown') unknownEvents++;
    }
  }
}
section('move fields (all files)');
console.log({ moves: all.length, durationMs: [durMin, durMax], unknownFlagBits: unknownBits, dataExtra, extraChunks,
  gridNonZero: gridSet, eventsAfterDuration: eventAfterEnd, maxEventTimeMs: maxEventTime, nonMonotonicEvents: nonMonotonic,
  unknownEvents });
console.log('TRANSITION (bit 24) by group', Object.fromEntries(transitionGroups));
console.log('flag values', Object.fromEntries(top(flagValues, 40)));
console.log('flag bits', Object.fromEntries(flagBits));
console.log('outcome', Object.fromEntries(outcomes));
console.log('events', Object.fromEntries(eventKinds));
console.log('camera anchor', Object.fromEntries(anchors), 'motion', Object.fromEntries(motions),
  'param(+0x14)', Object.fromEntries(cameraParam), 'transition s', [transitionMin, transitionMax]);
console.log('DLTM duration/param/scale', Object.fromEntries(top(dltm, 10)), `(${dltm.size} distinct)`);
console.log('HYPD values', Object.fromEntries(hypd));

// ------------------------------------------------------------------ rules
const ruleTypes = new Map<string, number>(), ruleSubjects = new Map<string, number>(), ruleValues = new Map<string, Map<string, number>>();
let programs = 0, programsOk = 0, rulesTotal = 0;
const ruleErrors = new Map<string, number>();
for (const m of all) {
  programs++;
  if (m.rules.ok) programsOk++; else inc(ruleErrors, m.rules.error ?? '?');
  for (const r of m.rules.rules) {
    rulesTotal++;
    inc(ruleTypes, `${r.type} ${r.className}/${r.kind}`);
    inc(ruleSubjects, `${r.kind}:${r.subject}`);
    const v = isStringRule(r) ? `${r.value}${r.qualifier ? '|' + r.qualifier : ''}` : r.type === 1 ? `${(r as any).from}->${(r as any).to}` : `${(r as any).range} ${(r as any).movement.join('+')}`;
    const vm = ruleValues.get(r.kind) ?? ruleValues.set(r.kind, new Map()).get(r.kind)!;
    inc(vm, v);
  }
}
section('rules');
console.log({ programs, fullyDecoded: programsOk, rules: rulesTotal, errors: Object.fromEntries(ruleErrors) });
console.log('rule type census', Object.fromEntries([...ruleTypes].sort((a, b) => parseInt(a[0]) - parseInt(b[0]))));
console.log('subjects', Object.fromEntries(ruleSubjects));
for (const [k, vm] of ruleValues) console.log(`  ${k}: ${vm.size} distinct;`, top(vm, 8).map(([v, n]) => `${v}=${n}`).join(', '));

// ------------------------------------------------------------------ master vs per-file
section('master vs per-file sheets');
for (const [manifestRid, masterRid] of [[0x58000070, COMBAT_MASTER_RID], [0x3a0000dd, 0x3a0002f7]]) {
  const man = parseIldbManifest(await store.read(manifestRid));
  const master = parsed.get(masterRid)!;
  const seq: { sheet: string; g: Ildb['groups'][number] }[] = [];
  let ridMismatch = 0, missing = 0;
  for (const e of man.entries) {
    const ilb = e.path.replace(/\\/g, '/').replace(/\.ilt$/i, '.ilb').toLowerCase();
    const rid = ridsOf.get(ilb);
    if (rid === undefined || !parsed.has(rid)) { missing++; continue; }
    if (rid !== e.rid) ridMismatch++;
    for (const g of parsed.get(rid)!.groups) seq.push({ sheet: e.path.slice(e.path.lastIndexOf('\\') + 1), g });
  }
  const folder = pathOf.get(masterRid)!.split('/')[2];
  const sheets = [...parsed.keys()].filter((r) => pathOf.get(r)!.split('/')[2] === folder && /\.ilb$/i.test(pathOf.get(r)!));
  const listed = new Set(man.entries.map((e) => e.path.replace(/\\/g, '/').replace(/\.ilt$/i, '.ilb').toLowerCase()));
  const unlisted = sheets.filter((r) => !listed.has(pathOf.get(r)!.toLowerCase())).map((r) => pathOf.get(r));
  let identical = 0, sameShape = 0, durDiff = 0, durDelta = new Map<number, number>(), otherDiff = 0, sheetMoves = 0;
  const diffSheets = new Map<string, number>();
  const n = Math.min(seq.length, master.groups.length);
  const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
  for (let i = 0; i < n; i++) {
    const a = seq[i].g, b = master.groups[i];
    sheetMoves += a.moves.length;
    if (eq(a.raw, b.raw)) { identical++; continue; }
    inc(diffSheets, seq[i].sheet);
    if (a.name === b.name && a.moves.length === b.moves.length && a.moves.every((m, j) => m.name === b.moves[j].name)) sameShape++;
    a.moves.forEach((m, j) => {
      const o = b.moves[j];
      if (!o) return;
      if (m.durationMs !== o.durationMs) { durDiff++; inc(durDelta, o.durationMs - m.durationMs); }
      if (!eq(m.raw, o.raw) && m.durationMs === o.durationMs) otherDiff++;
    });
  }
  console.log({ manifest: ridHex(manifestRid), master: ridHex(masterRid), manifestEntries: man.entries.length, manifestVersion: '0x' + man.version.toString(16),
    sheetsMissing: missing, manifestRidDiffersFromLtaName: ridMismatch, unlistedSheets: unlisted,
    concatenatedGroups: seq.length, masterGroups: master.groups.length, concatenatedMoves: sheetMoves, masterMoves: master.moves.length,
    byteIdenticalGroups: identical, differingGroupsSameNamesAndMoves: sameShape, movesWithDurationDiff: durDiff,
    durationDeltaMasterMinusSheet: Object.fromEntries(durDelta), movesDifferingOtherwise: otherDiff });
  console.log('  differing sheets', Object.fromEntries(top(diffSheets, 12)), diffSheets.size > 12 ? `(+${diffSheets.size - 12})` : '');
}

// ------------------------------------------------------------------ animation references
section('animation references');
const tbl = parseAnimationTable(await store.read(0x2400002d));
const shared = tbl.sets.find((s) => s.prefix === 'shared');
let refs = 0, named = 0, anaByName = 0, sharedRid = 0, sharedRidInStore = 0, sharedRidNameMatch = 0, anySet = 0;
let dNamed = 0, dAna = 0, dShared = 0, dSharedPath = 0, dSharedNoLta = 0, dSharedLtb = 0, zeroRefs = animIds.get(0) ?? 0;
for (const [id, n] of animIds) {
  refs += n;
  const name = tbl.names.get(id);
  const inSet = tbl.sets.some((s) => s.anims.has(id));
  if (inSet) anySet += n;
  if (name) { named += n; dNamed++; }
  if (name && anaByBase.has(name.toLowerCase())) { anaByName += n; dAna++; }
  const rid = shared?.anims.get(id);
  if (rid !== undefined) {
    sharedRid += n; dShared++;
    if (store.has(rid)) { sharedRidInStore += n; dSharedLtb++; }
    const p = pathOf.get(rid);
    if (!p) dSharedNoLta++;
    if (p && name && p.toLowerCase().endsWith('/' + name.toLowerCase() + '.ana')) { sharedRidNameMatch += n; dSharedPath++; }
  }
}
console.log({ tableNames: tbl.names.size, tableSets: tbl.sets.length, declaredSets: tbl.declaredSets, setPrefixes: tbl.sets.map((s) => `${s.prefix}:${s.anims.size}`).slice(0, 6),
  distinctAnimIds: animIds.size, references: refs, refsWithName: named, refsWhoseNameIsAnAna: anaByName,
  refsInSharedSet: sharedRid, sharedRidInRezmapLtb: sharedRidInStore, sharedRidPathMatchesName: sharedRidNameMatch, refsInAnySet: anySet,
  distinctWithName: dNamed, distinctNameIsAna: dAna, distinctInShared: dShared, distinctSharedPathIsNameDotAna: dSharedPath,
  distinctSharedRidInLtb: dSharedLtb, distinctSharedRidNotInLta: dSharedNoLta, refsToId0: zeroRefs });
const unresolved = [...animIds.keys()].filter((id) => !tbl.names.get(id) || !anaByBase.has(tbl.names.get(id)!.toLowerCase()));
console.log('unresolved distinct ids', unresolved.length, unresolved.slice(0, 10).map((id) => `${id}:${tbl.names.get(id) ?? '?'}`));
console.log('FX / sound references in ILDB: none (no chunk or field carries one; per-animation events live in the .ana files)');

// ------------------------------------------------------------------ IDs
section('move IDs (combat master)');
const master = assignMoveIds(parsed.get(COMBAT_MASTER_RID)!);
const lib = new InterlockLibrary().add(COMBAT_MASTER_RID, master);
const show = (id: number) => { const m = findMove(master, id); return m && `${id} ${m.name} ${m.durationMs}ms flags=0x${m.flags.toString(16)} [${m.groupName}]`; };
console.log({ first: show(255), last: show(254 + master.moves.length), count: master.moves.length });
console.log(show(748)); console.log(show(21012)); console.log(lib.resolve(moveRef(748, COMBAT_MASTER_RID))?.name);
try {
  const ref = JSON.parse(await readFile('C:/Users/russe/Developer/mxo-hd/data/combat_animations.json', 'utf8'));
  let match = 0, mismatch = 0;
  for (const row of ref.moves) {
    const m = findMove(master, row.id);
    if (m && m.name === row.name && m.groupName === row.group && m.flags === row.flags && m.durationMs === row.duration_ms) match++; else mismatch++;
  }
  console.log('mxo-hd combat_animations.json rows', ref.moves.length, 'match', match, 'mismatch', mismatch);
} catch { console.log('mxo-hd combat_animations.json not available'); }
const ss = exchangeMoves(master, 'SS vs SP');
console.log('SS vs SP exchanges', ss.length, [...new Set(ss.map((m) => m.groupName))].join(' | '));
console.log('Stand-to-Self-Defense', standTransitions(master, 'S').map((m) => `${m.id} ${m.name}`).join(', '));
const anims = moveAnimations(findMove(master, 748)!);
console.log('748 animations', { aggressor: anims.aggressor.map((i) => tbl.names.get(i)), defender: anims.defender.map((i) => tbl.names.get(i)) });
const standGroups = master.groups.filter((g) => g.name.startsWith('Stand Transitions')).map((g) => `${g.name.split(':')[1]}(${g.moves.length})`);
console.log('stand transition groups', standGroups.join(', '));
const flagBitsSeen = Object.entries(MOVE_FLAGS).filter(([, v]) => master.moves.some((m) => m.flags & v)).map(([k]) => k);
console.log('master flag names in use', flagBitsSeen.join(' '));
console.log(`\ndone in ${Math.round(performance.now() - t0)} ms, ${store.reads} reads, ${(store.bytesRead / 1e6).toFixed(1)} MB`);
