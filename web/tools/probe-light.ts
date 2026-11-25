/**
 * Read-only probe of baked lighting data. Prints statistics only; writes nothing.
 *   npx vite-node tools/probe-light.ts [world] [maxSectors]
 * (a) the n x 72-byte "baked triangles" after .sid prop records (buffer 6 and props nested in prefab instances)
 * (b) SHDM / SHDV chunks in .eprf files
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { Reader } from '../src/formats/bin';
import { parseMetr, WORLDS } from '../src/formats/metr';
import { osidBuffers, parsePrefabInstances, readPropRecord } from '../src/formats/sid';
import { parseProp } from '../src/formats/mesh';
import { parseChunkFile, payload, walk } from '../src/formats/chunk';
import { ridHex } from '../src/formats/rezmap';

const root = process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const world = process.argv[2] ?? 'slums';
const maxSectors = Number(process.argv[3] ?? 300);
const store = await AssetStore.open(new NodeFS(root));
const lta = await readFile(join(root, 'rezmap.lta'), 'latin1');
const names = new Map<number, string>();
for (const m of lta.matchAll(/^([0-9A-F]{8}) [0-9A-F]{8} "([^"]+)"/gm)) names.set(parseInt(m[1], 16) >>> 0, m[2]);
const nm = (rid: number) => `${ridHex(rid)} ${names.get(rid >>> 0)?.split('/').pop() ?? '?'}`;

const sectors = parseMetr(await store.readPath(WORLDS[world])).slice(0, maxSectors);
let records = 0, withTris = 0, tris = 0;
const kinds = new Map<number, [number, number]>();          // kind -> [records, records with tris]
const byProp = new Map<number, number>();                   // prop rid -> baked tris
const kindProps = new Map<number, Map<number, number>>();    // kind -> prop rid -> records
const alphaHist = new Map<number, number>();
const rgbSamples: string[] = [];
let dyMin = Infinity, dyMax = -Infinity, uvMin = Infinity, uvMax = -Infinity, flatY = 0, nonFlat = 0, insideBox = 0, outsideBox = 0;
let greys = 0, coloured = 0;
const offs: { kind: number; dx: number; dz: number; ext: number; propExt: number; yAbove: number; cdx: number; cdz: number }[] = [];
let half: [number, number] = [0, 0];
for (const s of sectors) {
  if (!store.has(s.sid)) continue;
  const bufs = osidBuffers(await store.read(s.sid));
  half = [(s.max[0] - s.min[0]) / 2, (s.max[2] - s.min[2]) / 2];
  const visit = (r: Reader) => {
    const start = r.pos;
    const rec = readPropRecord(r);
    records++;
    const k = kinds.get(rec.kind) ?? [0, 0]; k[0]++; if (rec.bakedTriangles) k[1]++; kinds.set(rec.kind, k);
    if (!rec.bakedTriangles) return;
    withTris++; tris += rec.bakedTriangles;
    byProp.set(rec.rid, (byProp.get(rec.rid) ?? 0) + rec.bakedTriangles);
    let kp = kindProps.get(rec.kind); if (!kp) kindProps.set(rec.kind, kp = new Map()); kp.set(rec.rid, (kp.get(rec.rid) ?? 0) + 1);
    const t = new Reader(r.bytes, start + 80);
    let cx = 0, cz = 0, n = 0, lo = [Infinity, Infinity], hi = [-Infinity, -Infinity], ymax = -Infinity;
    {
      const q = new Reader(r.bytes, start + 80);
      for (let i = 0; i < rec.bakedTriangles * 3; i++) {
        const x = q.f32(), y = q.f32(), z = q.f32(); q.skip(12);
        cx += x; cz += z; n++; lo = [Math.min(lo[0], x), Math.min(lo[1], z)]; hi = [Math.max(hi[0], x), Math.max(hi[1], z)]; ymax = Math.max(ymax, y);
      }
      offs.push({ kind: rec.kind, dx: cx / n - rec.position[0], dz: cz / n - rec.position[2], ext: Math.max(hi[0] - lo[0], hi[1] - lo[1]),
        propExt: Math.max(rec.bboxMax[0] - rec.bboxMin[0], rec.bboxMax[2] - rec.bboxMin[2]), yAbove: ymax - rec.position[1],
        cdx: cx / n + half[0] - rec.position[0], cdz: cz / n + half[1] - rec.position[2] });
    }
    for (let i = 0; i < rec.bakedTriangles; i++) {
      const ys: number[] = [];
      for (let v = 0; v < 3; v++) {
        const x = t.f32(), y = t.f32(), z = t.f32();
        const rgba = t.u32();
        const u = t.f32(), w = t.f32();
        ys.push(y);
        const a = rgba >>> 24;
        alphaHist.set(a >> 5, (alphaHist.get(a >> 5) ?? 0) + 1);
        const rr = (rgba >>> 16) & 0xff, gg = (rgba >>> 8) & 0xff, bb = rgba & 0xff;
        if (rr === gg && gg === bb) greys++; else coloured++;
        if (rgbSamples.length < 12 && v === 0) rgbSamples.push(rgba.toString(16).padStart(8, '0'));
        dyMin = Math.min(dyMin, y - rec.position[1]); dyMax = Math.max(dyMax, y - rec.position[1]);
        uvMin = Math.min(uvMin, u, w); uvMax = Math.max(uvMax, u, w);
        const pad = 50;
        if (x >= rec.bboxMin[0] - pad && x <= rec.bboxMax[0] + pad && z >= rec.bboxMin[2] - pad && z <= rec.bboxMax[2] + pad) insideBox++; else outsideBox++;
      }
      if (Math.max(...ys) - Math.min(...ys) < 1) flatY++; else nonFlat++;
    }
  };
  // buffer 6: sector props
  const b6 = bufs[6];
  if (b6.length) { const r = new Reader(b6); const n = r.u32(); r.u32(); for (let i = 0; i < n; i++) visit(r); }
  // nested props: re-walk buffer 1 byte-exactly using the EPI parser for counts, then read raw records
  for (const pf of parsePrefabInstances(bufs[1])) for (const p of pf.props) {
    records++;
    const k = kinds.get(p.kind) ?? [0, 0]; k[0]++; if (p.bakedTriangles) k[1]++; kinds.set(p.kind, k);
    if (p.bakedTriangles) { withTris++; tris += p.bakedTriangles; byProp.set(p.rid, (byProp.get(p.rid) ?? 0) + p.bakedTriangles); }
  }
}
console.log(`${world}: ${sectors.length} sectors, ${records} prop records, ${withTris} with baked triangles, ${tris} triangles`);
console.log(`  kind -> [records, with tris]: ${[...kinds].map(([k, v]) => `${k}:${v.join('/')}`).join(' ')}`);
console.log(`  (sector props only:) vertex y - prop y: ${dyMin.toFixed(1)}..${dyMax.toFixed(1)}; flat triangles ${flatY}, sloped ${nonFlat}; inside prop XZ bbox (+50) ${insideBox}, outside ${outsideBox}`);
console.log(`  uv range ${uvMin.toFixed(2)}..${uvMax.toFixed(2)}; colour greys ${greys}, coloured ${coloured}; alpha (top 3 bits) histogram ${[...alphaHist].sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k * 32}+:${v}`).join(' ')}`);
console.log(`  sample rgba (as u32): ${rgbSamples.join(' ')}`);
for (const k of [1, 2, 3]) {
  const o = offs.filter((x) => x.kind === k);
  if (!o.length) continue;
  const med = (f: (x: typeof o[0]) => number) => { const a = o.map(f).sort((p, q) => p - q); return a[a.length >> 1]; };
  const ang = o.map((x) => Math.atan2(x.dz, x.dx) * 180 / Math.PI);
  const hist = new Map<number, number>(); for (const a of ang) { const b = Math.round(a / 45) * 45; hist.set(b, (hist.get(b) ?? 0) + 1); }
  console.log(`  kind ${k}: ${o.length} props; centroid offset from prop pos median |d| ${med((x) => Math.hypot(x.dx, x.dz)).toFixed(0)}, direction histogram ${[...hist].sort((a, b) => a[0] - b[0]).map(([a, c]) => `${a}:${c}`).join(' ')}; decal XZ extent median ${med((x) => x.ext).toFixed(0)} vs prop bbox extent ${med((x) => x.propExt).toFixed(0)}; max y above prop pos median ${med((x) => x.yAbove).toFixed(1)}`);
  const cd = o.map((x) => Math.hypot(x.cdx, x.cdz)).sort((p, q) => p - q);
  console.log(`    if baked positions are relative to the sector CENTRE: |centroid + half size - prop pos| median ${cd[cd.length >> 1].toFixed(1)}, 90th pct ${cd[Math.floor(cd.length * 0.9)].toFixed(1)}, within 200 units ${cd.filter((d) => d < 200).length}/${cd.length}`);
}
for (const [k, kp] of [...kindProps].sort((a, b) => a[0] - b[0])) {
  console.log(`  kind ${k} top props: ${[...kp].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([r, c]) => `${names.get(r)?.split('/').slice(-3).join('/') ?? ridHex(r)} x${c}`).join(', ')}`);
}
const top = [...byProp].sort((a, b) => b[1] - a[1]).slice(0, 8);
for (const [rid, n] of top) {
  let tex = '';
  try { const p = await parseProp(await store.read(rid)); tex = p.textures.map(nm).join(', '); } catch { /* ignore */ }
  console.log(`  ${nm(rid)}: ${n} tris; prop textures ${tex}`);
}

// (b) SHDM / SHDV in eprfs used by these sectors
const eprfRids = new Set<number>();
for (const s of sectors.slice(0, 120)) if (store.has(s.sid)) for (const pf of parsePrefabInstances(osidBuffers(await store.read(s.sid))[1])) eprfRids.add(pf.rid);
const tagStats = new Map<string, { n: number; bytes: number; leaf: number; flags: Set<number> }>();
let shown = 0;
for (const rid of eprfRids) {
  if (!store.has(rid)) continue;
  const b = await store.read(rid);
  let roots;
  try { roots = parseChunkFile(b); } catch { continue; }
  for (const c of walk(roots)) {
    if (!['SHDM', 'SHDV', 'GRAS', 'PRJR', 'PDTL'].includes(c.tag)) continue;
    const st = tagStats.get(c.tag) ?? { n: 0, bytes: 0, leaf: 0, flags: new Set() };
    st.n++; st.bytes += c.size; if (c.leaf) st.leaf++; st.flags.add(c.flags);
    tagStats.set(c.tag, st);
    if ((c.tag === 'SHDM' || c.tag === 'SHDV') && c.size > 0 && shown < 4) {
      shown++;
      const p = payload(b, c);
      console.log(`  ${c.tag} in ${nm(rid)} ${c.leaf ? 'leaf' : 'node ' + c.count} size ${c.size}: ${[...p.subarray(0, 48)].map((x) => x.toString(16).padStart(2, '0')).join(' ')}`);
      for (const k of c.children.slice(0, 4)) console.log(`    child ${JSON.stringify(k.tag)} size ${k.size} ${k.leaf ? 'leaf' : 'node'}`);
    }
  }
}
console.log(`eprf chunk stats over ${eprfRids.size} prefabs: ${[...tagStats].map(([t, s]) => `${t} n=${s.n} bytes=${s.bytes} leaf=${s.leaf} flags=${[...s.flags]}`).join('; ')}`);

// Decoders in src/formats/lighting.ts over the same sectors and every .shdw
{
  const { parseSidShadows, parseShdw } = await import('../src/formats/lighting');
  let ok = 0, bad = 0, decals = 0, dtris = 0, texKnown = 0;
  for (const s of sectors) {
    if (!store.has(s.sid)) continue;
    try { const d = parseSidShadows(await store.read(s.sid)); ok++; decals += d.length; for (const x of d) { dtris += x.mesh.triangleCount; if (x.texture) texKnown++; } }
    catch (e) { bad++; if (bad < 4) console.log(`  parseSidShadows FAIL ${s.name}: ${(e as Error).message}`); }
  }
  console.log(`parseSidShadows: ${ok} sectors ok, ${bad} failed; ${decals} decals (${texKnown} with a kind texture), ${dtris} triangles`);
  let sok = 0, sbad = 0, stris = 0, slods = 0;
  for (const [rid, path] of names) {
    if (!path.toLowerCase().endsWith('.shdw') || !store.has(rid)) continue;
    try { const l = parseShdw(await store.read(rid)); sok++; slods += l.length; stris += l[0]?.meshes.reduce((a, m) => a + m.triangleCount, 0) ?? 0; }
    catch (e) { sbad++; if (sbad < 4) console.log(`  parseShdw FAIL ${nm(rid)}: ${(e as Error).message}`); }
  }
  console.log(`parseShdw: ${sok} ok, ${sbad} failed; ${slods} LODs, ${stris} LOD0 triangles`);
}
