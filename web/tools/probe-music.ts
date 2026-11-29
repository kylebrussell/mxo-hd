/**
 * Read-only probe of the music data. Prints statistics only; writes nothing.
 *   npx vite-node tools/probe-music.ts [path to sector_properties.csv]
 * Checks: music.mfb parses to EOF; every theme / group / segment / transition resolves; every .sgt parses and every wave
 * it names exists (and through AssetStore, by path and by rezmap rid); the .metr Music Group of every Slums, Downtown and
 * International sector equals the server's sector_properties.csv.
 */
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseMusicMfb, mfbSegments } from '../src/formats/music-mfb';
import { parseSegment, playableWaves, ticksToSeconds, WAVEF_NOINVALIDATE } from '../src/formats/dmsegment';
import { musicGroups } from '../src/formats/metr-props';
import { WORLDS } from '../src/formats/metr';
import { parseWav } from '../src/formats/sound';
import { MUSIC_DIR } from '../src/audio/music-plan';

const root = process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const csvPath = process.argv[2] ?? 'C:/Users/russe/Developer/mxo-web/.local/src-ad8aa10bd/data/sector_properties.csv';
const store = await AssetStore.open(new NodeFS(root));
const files = new Map((await readdir(join(root, MUSIC_DIR))).map((f) => [f.toLowerCase(), f] as [string, string]));

const mfbBytes = new Uint8Array(await readFile(join(root, MUSIC_DIR, 'music.mfb')));
const mfb = parseMusicMfb(mfbBytes);
const nodes = [...mfb.themes.values()].reduce((a, t) => a + t.nodes.size, 0);
console.log(`music.mfb v${mfb.version}: ${mfb.themes.size} themes, ${nodes} nodes, ${mfb.groups.size} groups`);
let bad = 0;
const problem = (s: string) => { bad++; if (bad < 40) console.log('  PROBLEM ' + s); };
for (const g of mfb.groups.values()) for (const t of [g.indoor, g.combat, g.day, g.night]) if (!mfb.themes.has(t)) problem(`group ${g.code} names missing theme ${t}`);
for (const t of mfb.themes.values()) {
  for (const e of t.entries) if (!t.nodes.has(e)) problem(`${t.name} entry ${e} is no node`);
  for (const n of t.nodes.values()) {
    if (!t.nodes.has(n.next)) problem(`${t.name} node ${n.id} next ${n.next} is no node`);
    for (const x of n.transitions) if (!mfb.themes.has(x.target)) problem(`${t.name} node ${n.id} transition to missing theme ${x.target}`);
  }
}
const segNames = mfbSegments(mfb);
console.log(`segments named by the graph: ${segNames.size}`);

// Every .sgt in the folder (the graph's and the rest).
let sgts = 0, waves = 0, playable = 0, past = 0, noinv = 0, tails = 0, missingWav = 0, ridOk = 0, ridMissing = 0, pathOk = 0, curves = 0;
const ridByPath = new Map<string, number>();
for (const [rid, rec] of store.rez.records) if (rec.path) ridByPath.set(rec.path.toLowerCase().replace(/\\/g, '/'), rid);
const wavSeen = new Set<string>();
const pchannels = new Map<number, number>();
let mp3 = 0, pcm = 0;
for (const [lower, f] of files) {
  if (!lower.endsWith('.sgt')) continue;
  sgts++;
  const seg = parseSegment(new Uint8Array(await readFile(join(root, MUSIC_DIR, f))));
  curves += seg.curves.length;
  const segSec = ticksToSeconds(seg, seg.length);
  for (const w of seg.waves) {
    waves++;
    if (w.flags & WAVEF_NOINVALIDATE) noinv++;
    pchannels.set(w.pchannel, (pchannels.get(w.pchannel) ?? 0) + 1);
  }
  past += seg.waves.length - playableWaves(seg).length;
  for (const w of playableWaves(seg)) {
    playable++;
    const real = files.get(w.file.toLowerCase());
    if (!real) { missingWav++; problem(`${f} wave ${w.file} not in the folder`); continue; }
    if (wavSeen.has(lower + w.file)) continue;
    wavSeen.add(lower + w.file);
    const info = parseWav(new Uint8Array(await readFile(join(root, MUSIC_DIR, real))));
    if (info.formatTag === 0x55) mp3++; else pcm++;
    if (ticksToSeconds(seg, w.time) + info.duration > segSec + 0.05) tails++;
  }
}
for (const s of segNames) if (!files.has(s.toLowerCase())) problem(`graph segment ${s} not in the folder`);
console.log(`sgt: ${sgts} parsed, ${waves} wave items (${playable} start before the segment end, ${past} after it; ${noinv} NOINVALIDATE), ${curves} curves; ${missingWav} missing wavs`);
console.log(`  wave pchannels: ${[...pchannels].sort((a, b) => a[0] - b[0]).map(([p, n]) => `${p}:${n}`).join(' ')}`);
console.log(`  waves ringing past their segment end: ${tails} of ${wavSeen.size} (mp3 ${mp3}, pcm ${pcm})`);

// AssetStore: by path, and by rid where the rezmap has the file.
for (const f of ['music.mfb', 'DojoN1.sgt', 'DojoN1.wav', 'DroneN7.wav', 'RoboExit.sgt']) {
  try { const b = await store.readPath(`${MUSIC_DIR}/${f}`); pathOk++; void b; } catch (e) { problem(`readPath ${f}: ${(e as Error).message}`); }
  const rid = ridByPath.get(`music/${f.toLowerCase()}`) ?? ridByPath.get(`resource/music/${f.toLowerCase()}`);
  if (rid === undefined) { ridMissing++; continue; }
  try { await store.read(rid); ridOk++; } catch (e) { problem(`read rid ${rid.toString(16)} (${f}): ${(e as Error).message}`); }
}
console.log(`AssetStore: readPath ok ${pathOk}/5; by rid ok ${ridOk}, not in rezmap ${ridMissing}`);

// Sector music groups against the server's CSV.
const csv = (await readFile(csvPath, 'utf8')).split(/\r?\n/).filter(Boolean);
const cols = csv[0].split(',');
const ci = (n: string) => cols.indexOf(n);
const want = new Map<string, string>();
for (const line of csv.slice(1)) {
  const c = line.split(',');
  // Rows have no quoted commas in the columns we use (district, sector, music_group are before any free text? check).
  want.set(`${c[ci('district')]}/${c[ci('sector')]}`, c[ci('music_group')]);
}
for (const d of ['slums', 'downtown', 'international']) {
  const g = musicGroups(new Uint8Array(await readFile(join(root, WORLDS[d]))));
  let same = 0, diff = 0, total = 0;
  const counts = new Map<string, number>();
  for (const [k, v] of want) {
    if (!k.startsWith(d + '/')) continue;
    total++;
    const got = g.get(Number(k.split('/')[1])) ?? '';
    counts.set(got, (counts.get(got) ?? 0) + 1);
    if (got === v) same++; else { diff++; if (diff < 5) problem(`${k}: metr ${got || '(none)'} csv ${v || '(none)'}`); }
    if (got && !mfb.groups.has(got)) problem(`${k}: group ${got} not in music.mfb`);
  }
  console.log(`${d}: ${total} sectors, ${same} match the CSV, ${diff} differ; groups ${[...counts].map(([k, n]) => `${k || '-'}:${n}`).join(' ')}`);
}
console.log(bad ? `${bad} problems` : 'no problems');
