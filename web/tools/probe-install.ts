/**
 * Read-only smoke test of the parsers against a local install. Prints statistics only; writes nothing.
 *   npx vite-node tools/probe-install.ts [MxO folder] [world] [maxSectors]
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseMetr, WORLDS } from '../src/formats/metr';
import { parseSid } from '../src/formats/sid';
import { parseEprf, parseProp } from '../src/formats/mesh';
import { parseTxa } from '../src/formats/txa';
import { mergeMaterialLibraries } from '../src/formats/mla';
import { ridHex } from '../src/formats/rezmap';

const root = (process.argv[2] || undefined) ?? process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const world = process.argv[3] ?? 'tutorial';
const maxSectors = Number(process.argv[4] ?? 1e9);

const t0 = performance.now();
const store = await AssetStore.open(new NodeFS(root));
console.log(`rezmap: ${store.rez.records.size} records, ${store.rez.strings.length} strings (${(performance.now() - t0).toFixed(0)} ms)`);
const mats = mergeMaterialLibraries(await store.readMaterialLibraries());
console.log(`materials: ${mats.size}`);

const sectors = parseMetr(await store.readPath(WORLDS[world])).slice(0, maxSectors);
console.log(`${world}: ${sectors.length} sectors`);
const stats = { sid: 0, sidFail: 0, epi: 0, props: 0, eprfOk: 0, eprfFail: 0, propOk: 0, propFail: 0, tris: 0,
  tokens: 0, tokenMiss: 0, tex: new Set<number>(), texOk: 0, texFail: 0, missingRid: 0 };
const eprfSeen = new Map<number, number>();
const propSeen = new Map<number, number>();
const errors = new Map<string, number>();
const err = (k: string) => errors.set(k, (errors.get(k) ?? 0) + 1);
for (const s of sectors) {
  if (!store.has(s.sid)) { stats.missingRid++; continue; }
  let st;
  try { st = parseSid(await store.read(s.sid)); stats.sid++; } catch (e) { stats.sidFail++; err('sid: ' + (e as Error).message.slice(0, 60)); continue; }
  stats.epi += st.prefabs.length; stats.props += st.props.length;
  for (const p of st.prefabs) {
    if (!eprfSeen.has(p.rid)) {
      if (!store.has(p.rid)) { eprfSeen.set(p.rid, -1); stats.missingRid++; continue; }
      try {
        const e = parseEprf(await store.read(p.rid));
        const tris = e.lods[0]?.meshes.reduce((a, m) => a + m.triangleCount, 0) ?? 0;
        eprfSeen.set(p.rid, tris); stats.eprfOk++;
      } catch (e) { eprfSeen.set(p.rid, -1); stats.eprfFail++; err('eprf: ' + (e as Error).message.slice(0, 60)); }
    }
    stats.tris += Math.max(0, eprfSeen.get(p.rid)!);
    for (const t of p.tokens) {
      if (!t) continue;
      stats.tokens++;
      const m = mats.get(t);
      if (!m) { stats.tokenMiss++; continue; }
      if (m.base) stats.tex.add(m.base);
    }
  }
  for (const pi of [...st.props, ...st.prefabs.flatMap((p) => p.props)]) {
    if (!propSeen.has(pi.rid)) {
      if (!store.has(pi.rid)) { propSeen.set(pi.rid, -1); stats.missingRid++; continue; }
      try {
        const pr = await parseProp(await store.read(pi.rid));
        propSeen.set(pi.rid, pr.meshes.reduce((a, m) => a + m.triangleCount, 0)); stats.propOk++;
        pr.textures.forEach((t) => t && stats.tex.add(t));
      } catch (e) { propSeen.set(pi.rid, -1); stats.propFail++; err('prop: ' + (e as Error).message.slice(0, 60)); }
    }
    stats.tris += Math.max(0, propSeen.get(pi.rid)!);
  }
}
const fmt = new Map<string, number>();
for (const t of stats.tex) {
  if (!store.has(t)) { stats.missingRid++; err('texture rid missing ' + ridHex(t).slice(0, 2)); continue; }
  try { const x = parseTxa(await store.read(t)); stats.texOk++; fmt.set(x.format, (fmt.get(x.format) ?? 0) + 1); }
  catch (e) { stats.texFail++; err('txa: ' + (e as Error).message.slice(0, 60)); }
}
console.log({ ...stats, tex: stats.tex.size, formats: Object.fromEntries(fmt), uniqueEprf: eprfSeen.size, uniqueProps: propSeen.size,
  bytesRead: store.bytesRead, reads: store.reads, ms: Math.round(performance.now() - t0) });
console.log('errors', Object.fromEntries(errors));
