/**
 * Read-only probe of the sky / environment files. Prints statistics only; writes nothing.
 *   npx vite-node tools/probe-sky.ts [env name or tsec rid hex, default bluesky2] [--all]
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { DEFAULT_TSEC_RID, SKY_MESH_PATHS, parseSkyMesh, TsecType, parseRezEventList, parseRezEvents, parseTsec, skyAt, tsecColor } from '../src/formats/sky';
import { parseTxa } from '../src/formats/txa';
import { ridHex } from '../src/formats/rezmap';

const root = process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const arg = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'bluesky2';
const all = process.argv.includes('--all');

const store = await AssetStore.open(new NodeFS(root));
const lta = await readFile(join(root, 'rezmap.lta'), 'latin1');
const names = new Map<number, string>();
for (const m of lta.matchAll(/^([0-9A-F]{8}) [0-9A-F]{8} "([^"]+)"/gm)) names.set(parseInt(m[1], 16) >>> 0, m[2]);
// Loose rezmap records omit the leading "resource/" (rezmap.ts returns e.g. environment/calendar/clearday.tsec).
const readTsec = async (rid: number) => {
  const rec = store.record(rid);
  return rec.path ? store.readPath(rec.path.startsWith('resource/') ? rec.path : 'resource/' + rec.path) : store.read(rid);
};
const nm = (rid: number) => rid ? `${ridHex(rid)} ${names.get(rid >>> 0)?.split('/').pop() ?? '(not in lta)'}${store.has(rid) ? '' : ' MISSING'}` : '0';

const evBytes = new Uint8Array(await readFile(join(root, 'rez_events.ltb')));
const events = parseRezEventList(evBytes);
const envs = parseRezEvents(evBytes);
console.log(`rez_events.ltb: ${events.length} events, ${events.reduce((a, e) => a + e.swaps.length, 0)} swaps`);
for (const e of events) {
  const sky = e.swaps.find((s) => s.sources.includes(DEFAULT_TSEC_RID));
  console.log(`  ${e.name.padEnd(28)} ${e.swaps.length} swap(s)${sky ? ' sky -> ' + nm(sky.replacement) : ''}`);
}

// Every .tsec in the lta: parse, and check value encodings.
const tsecRids = [...names].filter(([, p]) => p.toLowerCase().endsWith('.tsec')).map(([r]) => r);
let ok = 0, fail = 0, texRefs = 0, texMissing = 0;
const texByRole = new Map<string, Set<number>>();
const dayCounts = new Map<number, number>();
let sunsetWarm = 0, sunsetCool = 0, alphaGrey = 0, alphaOther = 0;
for (const rid of tsecRids) {
  if (!store.has(rid)) { console.log(`  no ltb record: ${nm(rid)}`); continue; }
  try {
    const t = parseTsec(await readTsec(rid));
    ok++;
    dayCounts.set(t.days, (dayCounts.get(t.days) ?? 0) + 1);
    for (const p of t.properties) {
      if (p.type === TsecType.Texture) {
        for (const v of new Set(p.values)) {
          if (!v) continue;
          texRefs++; if (!store.has(v)) texMissing++;
          let s = texByRole.get(p.name); if (!s) texByRole.set(p.name, s = new Set()); s.add(v);
        }
      }
    }
    // channel-order heuristic: SUN_COLOR around 18:00 (slot 46 of day 0) should be warm (R > B)
    const c = tsecColor(t.byName.get('SUN_COLOR')!.values[46]);
    if (c[0] > c[2] + 0.02) sunsetWarm++; else if (c[2] > c[0] + 0.02) sunsetCool++;
    for (const p of t.properties) if (p.type === TsecType.Alpha) for (const v of p.values) {
      if ((v & 0xff) === ((v >>> 8) & 0xff) && (v & 0xff) === ((v >>> 16) & 0xff) && v >>> 24 === 0) alphaGrey++; else alphaOther++;
    }
  } catch (e) { fail++; console.log(`  FAIL ${nm(rid)}: ${(e as Error).message}`); }
}
console.log(`\n.tsec: ${tsecRids.length} in lta, parsed ${ok}, failed ${fail}; days per file ${[...dayCounts].map(([d, n]) => `${d}:${n}`).join(' ')}`);
console.log(`  texture refs ${texRefs} (distinct per role), missing from ltb ${texMissing}`);
console.log(`  SUN_COLOR at 18:00 read as bytes R,G,B: warm ${sunsetWarm}, cool ${sunsetCool}; alpha values that are greys ${alphaGrey}, other ${alphaOther}`);
for (const [role, s] of texByRole) console.log(`  ${role.padEnd(20)} ${[...s].map(nm).join(', ')}`);

// The chosen environment
const rid = /^[0-9a-f]{8}$/i.test(arg) ? parseInt(arg, 16) : envs.get(arg.toLowerCase()) ?? DEFAULT_TSEC_RID;
const t = parseTsec(await readTsec(rid));
console.log(`\nenv ${arg} -> ${nm(rid)}: days ${t.days}, slot step ${t.slotStep}, ${t.slots} slots, ${t.properties.length} properties`);
if (all) for (const p of t.properties) {
  const vals = [...p.values].filter((_, i) => i % 8 === 0).map((v) => p.type === TsecType.Color ? (v >>> 0).toString(16).padStart(6, '0') : Number.isInteger(v) ? v : v.toFixed(3));
  console.log(`  ${p.code} ${p.name.padEnd(22)} t${p.type} keys ${p.keys.length} [${p.param}] ${vals.join(' ')}`);
}
const f3 = (c: number[]) => '(' + c.map((x) => x.toFixed(2)).join(', ') + ')';
for (const [label, frac] of [['midnight', 0], ['06:00', 0.25], ['noon', 0.5], ['18:00', 0.75]] as const) {
  const s = skyAt(t, 0, frac);
  console.log(`  ${label.padEnd(8)} clear ${f3(s.clearColor)} fog ${s.fog.enabled ? 'on' : 'off'} ${f3(s.fog.color)} near ${s.fog.near.toFixed(3)} far ${s.fog.far.toFixed(3)}` +
    ` ambient ${f3(s.ambient)} sun ${f3(s.sunLightColor)} @ ${s.sunLightAngles.map((a) => a.toFixed(1))}` +
    ` dome1 a${s.dome1.alpha.toFixed(2)} dome2 a${s.dome2.alpha.toFixed(2)} stars a${s.stars.alpha.toFixed(2)} sun a${s.sun.alpha.toFixed(2)} @ ${s.sun.angles.map((a) => a.toFixed(1))}`);
}
const s = skyAt(t, 0, 0.5);
for (const [k, v] of [['dome1', s.dome1.texture], ['dome2', s.dome2.texture], ['flat1', s.flat1.texture], ['flat2', s.flat2.texture], ['fogrim', s.fogRim.texture], ['stars', s.stars.texture], ['sun', s.sun.texture], ['moon', s.moon.texture], ['7day', s.sevenDay.texture]] as const) {
  let info = '';
  if (v && store.has(v)) { try { const x = parseTxa(await store.read(v)); info = ` ${x.width}x${x.height} ${x.format} ${x.mips.length} mips`; } catch (e) { info = ` (${(e as Error).message})`; } }
  console.log(`  ${k.padEnd(7)} ${nm(v)}${info}`);
}

// Loose skybox .txb meshes: bounds and uv ranges.
for (const [role, path] of Object.entries(SKY_MESH_PATHS)) {
  try {
    const m = parseSkyMesh(await store.readPath(path));
    const lo = Array(5).fill(Infinity), hi = Array(5).fill(-Infinity);
    let rMin = Infinity, rMax = 0, inward = 0;
    for (let i = 0; i < m.vertexCount; i++) {
      const v = m.vertices.subarray(i * 8, i * 8 + 8);
      [v[0], v[1], v[2], v[6], v[7]].forEach((x, k) => { lo[k] = Math.min(lo[k], x); hi[k] = Math.max(hi[k], x); });
      const rr = Math.hypot(v[0], v[1], v[2]); rMin = Math.min(rMin, rr); rMax = Math.max(rMax, rr);
      if (v[0] * v[3] + v[1] * v[4] + v[2] * v[5] < 0) inward++;
    }
    console.log(`
${role} ${path}: ${m.vertexCount} verts, ${m.triangleCount} tris; x ${lo[0].toFixed(0)}..${hi[0].toFixed(0)} y ${lo[1].toFixed(0)}..${hi[1].toFixed(0)} z ${lo[2].toFixed(0)}..${hi[2].toFixed(0)}` +
      ` |p| ${rMin.toFixed(0)}..${rMax.toFixed(0)}; u ${lo[3].toFixed(2)}..${hi[3].toFixed(2)} v ${lo[4].toFixed(2)}..${hi[4].toFixed(2)}; normals inward ${inward}/${m.vertexCount}`);
  } catch (e) { console.log(`${path}: ${(e as Error).message}`); }
}
