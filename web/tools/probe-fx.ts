/**
 * Read-only coverage run of the FX and sound decoders against a local install. Prints statistics only;
 * writes nothing.
 *   npx vite-node tools/probe-fx.ts [MxO folder] [ltfxmap.py]
 */
import { readFile } from 'node:fs/promises';
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import type { RezRecord } from '../src/formats/rezmap';
import { REZ_FLAG_PACKED, ridHex } from '../src/formats/rezmap';
import {
  FX_PACKED_RID, FX_KEY_TYPES, FX_REF_CLASS, FxNameIndex, animCommandCandidates, decodeSoundKey, fxRecordBytes,
  fxReferences, parseAnimFxCommands, parseFxPack, parseFxRecord, splitFxName,
} from '../src/formats/fxb';
import { codecName, parseWav, toPlayable } from '../src/formats/sound';

const root = (process.argv[2] || undefined) ?? process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const ltfxPath = process.argv[3] ?? 'C:/Users/russe/Developer/mxo-hd/research/client-scripts/ltfxmap.py';

const inc = <K>(m: Map<K, number>, k: K, n = 1) => m.set(k, (m.get(k) ?? 0) + n);
const obj = <K>(m: Map<K, number>) => Object.fromEntries([...m].sort((a, b) => b[1] - a[1]).map(([k, v]) => [String(k), v]));
const cls = (r: RezRecord | undefined) => (r ? (r.type >>> 8) & 0xff : -1);

const t0 = performance.now();
const fs = new NodeFS(root);
const store = await AssetStore.open(fs);

/** First `n` bytes of a resource; loose paths in rezmap.ltb are relative to resource/. */
async function head(rid: number, n: number): Promise<Uint8Array | undefined> {
  const r = store.rez.get(rid)!;
  try {
    if (r.flags & REZ_FLAG_PACKED) {
      if (!r.size) return undefined;
      const src = await fs.open('packmaps/' + r.pack);
      return await src.read(r.offset, Math.min(n, r.size));
    }
    let src;
    try { src = await fs.open(r.path!); } catch { src = await fs.open('resource/' + r.path!); }
    return await src.read(0, Math.min(n, src.size));
  } catch { return undefined; }
}

// ---------------------------------------------------------------- fx_packed.fxb
const fxBytes = await store.read(FX_PACKED_RID);
const pack = parseFxPack(fxBytes);
console.log(`fx_packed.fxb: ${fxBytes.length} bytes, ${pack.records.size} effects, ${pack.names.size} names (${(performance.now() - t0).toFixed(0)} ms)`);

const libs = new Map<string, number>();
for (const n of pack.names.values()) inc(libs, splitFxName(n).library || '(none)');
const keyTypes = new Map<string, number>(), propKinds = new Map<number, number>(), refKinds = new Map<string, number>();
const refOk = new Map<string, number>(), refMissing = new Map<string, number>(), refWrongClass = new Map<string, number>();
const uniqueRefs = new Map<string, Set<number>>();
const errors = new Map<string, number>();
let keys = 0, parsed = 0, soundKeys = 0, soundsWithVariants = 0, links = 0;
const soundModes = new Map<number, number>();
const effects = new Map<number, ReturnType<typeof parseFxRecord>>();
for (const id of pack.records.keys()) {
  let fx;
  try { fx = parseFxRecord(fxRecordBytes(pack, fxBytes, id)!, id, pack.names.get(id)); parsed++; }
  catch (e) { inc(errors, (e as Error).message.replace(/fx [0-9a-f]+: /, '').slice(0, 60)); continue; }
  effects.set(id, fx);
  links += fx.links.length;
  for (const k of fx.keys) {
    keys++; inc(keyTypes, k.typeName);
    for (const p of k.props) inc(propKinds, p.kind);
    const s = decodeSoundKey(k);
    if (s) { soundKeys++; inc(soundModes, s.mode); if (s.sounds.length > 1) soundsWithVariants++; }
  }
  for (const ref of fxReferences(fx)) {
    inc(refKinds, ref.kind);
    let set = uniqueRefs.get(ref.kind); if (!set) uniqueRefs.set(ref.kind, set = new Set()); set.add(ref.id);
    if (ref.kind === 'effect') { inc(pack.records.has(ref.id) ? refOk : refMissing, ref.kind); continue; }
    const rec = store.rez.get(ref.id);
    if (!rec) inc(refMissing, ref.kind);
    else if (cls(rec) !== FX_REF_CLASS[ref.kind]) inc(refWrongClass, `${ref.kind}:0x${cls(rec).toString(16)}`);
    else inc(refOk, ref.kind);
  }
}
console.log({ parsed, failed: pack.records.size - parsed, keys, links, soundKeys, soundsWithVariants, soundModes: obj(soundModes) });
console.log('libraries', obj(libs));
console.log('key types', obj(keyTypes));
console.log('property kinds', obj(propKinds));
console.log('references', obj(refKinds), 'unique', Object.fromEntries([...uniqueRefs].map(([k, s]) => [k, s.size])));
console.log('resolve ok', obj(refOk), 'missing', obj(refMissing), 'wrong class', obj(refWrongClass));
if (errors.size) console.log('errors', obj(errors));
const typeIds = Object.entries(FX_KEY_TYPES).map(([k, v]) => `${k}=${v}`).join(' ');
console.log('type ids', typeIds);

// ltfxmap ids (the names the client's Python and the server use)
try {
  const text = await readFile(ltfxPath, 'utf8');
  const ids = [...text.matchAll(/^(\w+)\s*=\s*(0x[0-9a-fA-F]+)/gm)].map((m) => [m[1], parseInt(m[2], 16) >>> 0] as const);
  const miss = ids.filter(([, id]) => !pack.records.has(id));
  console.log(`ltfxmap: ${ids.length} ids, ${ids.length - miss.length} are fxb keys`, miss.slice(0, 5).map(([n, id]) => `${n}=${ridHex(id)}`));
  const lvl = pack.records.has(0x280005b9) ? effects.get(0x280005b9) : undefined;
  if (lvl) console.log('FX_CHARACTER_LEVEL_UP', lvl.name, lvl.duration + 's', lvl.keys.map((k) => k.typeName).join(','), fxReferences(lvl).map((r) => `${r.kind}:${ridHex(r.id)}`).join(' '));
} catch { console.log(`ltfxmap: ${ltfxPath} not readable, skipped`); }

// combat sound effects
const names = new FxNameIndex(pack.names);
const hc = [...pack.names].filter(([, n]) => n.startsWith('fx_handcombat.fxl'));
let hcSound = 0;
for (const [id] of hc) if (effects.get(id)?.keys.some((k) => k.type === 9)) hcSound++;
console.log(`fx_handcombat: ${hc.length} effects, ${hcSound} contain a Sound key`);

// ---------------------------------------------------------------- sounds
const wavFormats = new Map<string, number>(), wavIssues = new Map<string, number>(), wavChunks = new Map<string, number>();
let wavs = 0, wavBytes = 0, seconds = 0, mp3Sync = 0, mp3 = 0, playable = 0;
for (const [rid, r] of store.rez.records) {
  if (cls(r) !== 0x15) continue;
  wavs++;
  const h = await head(rid, 4096);
  if (!h) { inc(wavIssues, r.flags & REZ_FLAG_PACKED ? 'empty' : 'loose file missing'); continue; }
  try {
    const w = parseWav(h);
    inc(wavFormats, `${r.flags & REZ_FLAG_PACKED ? 'packed' : 'loose'} ${codecName(w.formatTag)} ${w.channels}ch ${w.sampleRate}Hz ${w.bitsPerSample}bit`);
    inc(wavChunks, w.chunks.join('+'));
    seconds += w.duration; wavBytes += r.flags & REZ_FLAG_PACKED ? r.size : 0;
    if (w.formatTag === 0x55) { mp3++; if (h[w.dataOffset] === 0xff && (h[w.dataOffset + 1] & 0xe0) === 0xe0) mp3Sync++; }
    toPlayable(h); playable++;
  } catch (e) { inc(wavIssues, (e as Error).message.slice(0, 50)); }
}
console.log({ wavs, playable, mp3, mp3DataStartsWithFrameSync: mp3Sync, packedBytes: wavBytes, hours: +(seconds / 3600).toFixed(2) });
console.log('wav formats', obj(wavFormats));
console.log('wav chunk orders', obj(wavChunks));
if (wavIssues.size) console.log('wav issues', obj(wavIssues));

// ---------------------------------------------------------------- animation event commands
const verbs = new Map<string, number>(), resolved = new Map<string, number>(), unresolved = new Map<string, number>();
let anas = 0, anaWithEvents = 0, events = 0;
const EVENT = /([\x02-\x7f])\x00([A-Za-z][\x20-\x7e]+)\x00/g;
for (const [rid, r] of store.rez.records) {
  if (cls(r) !== 0x07) continue;
  anas++;
  const h = await head(rid, 2048);
  if (!h) continue;
  const text = String.fromCharCode(...h);
  let any = false;
  for (const m of text.matchAll(EVENT)) {
    if (m[1].charCodeAt(0) !== m[2].length + 1 || !m[2].includes(' ')) continue;
    for (const c of parseAnimFxCommands(m[2])) {
      if (!['sound', 'mc', 'wc', 'fx', 'stopfx', 'childanim', 'attachchild'].includes(c.verb)) continue;
      any = true; events++; inc(verbs, c.verb);
      const cands = animCommandCandidates(c);
      if (!cands.length) continue;
      const hit = cands.some((n) => names.find(n).length > 0);
      inc(hit ? resolved : unresolved, c.verb);
    }
  }
  if (any) anaWithEvents++;
}
console.log({ anas, anaWithEvents, events, verbs: obj(verbs), resolvedByName: obj(resolved), unresolved: obj(unresolved) });
console.log(`done in ${((performance.now() - t0) / 1000).toFixed(1)} s, ${store.reads} reads`);
