/**
 * Read-only: named fields of game objects in gameobjects.gob (door models, animations, extents). Prints only.
 *   npx vite-node tools/probe-gob-object.ts [MxO folder] goid ...
 * Field offsets per class from the attribute tables (mxo-research client-data gob_class_attributes.tsv has the same).
 */
import { NodeFS } from './nodefs';
import { GOB_PACK, GOB_START, parseGobHeader, parseGobIndex } from '../src/ui/install/gob';

const root = (process.argv[2] || undefined) ?? process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const fs = new NodeFS(root);
const src = await fs.open(GOB_PACK);
const header = parseGobHeader(await src.read(GOB_START, 0x28));
const index = parseGobIndex(await src.read(GOB_START + 0x28, header.count * 12), header.count);
const tables = await src.read(GOB_START + header.attrsAt, header.componentsAt - header.attrsAt);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
// Table t: rows (name, type, offset)
function tableRows(want: number): { name: string; type: number; offset: number }[] {
  let p = 4;
  const n = u32(tables, 0);
  for (let t = 0; t < n; t++) {
    const rows = u16(tables, p); p += 2;
    const out: { name: string; type: number; offset: number }[] = [];
    for (let r = 0; r < rows; r++) {
      const len = u32(tables, p); p += 4;
      if (t === want) {
        let s = ''; for (let i = 0; i < len; i++) s += String.fromCharCode(tables[p + i]);
        out.push({ name: s, type: u32(tables, p + len), offset: u32(tables, p + len + 4) });
      }
      p += len + 12;
    }
    if (t === want) return out;
  }
  return [];
}
const hex = (u: Uint8Array) => Array.from(u, (v) => v.toString(16).padStart(2, '0')).join('');
for (const goid of process.argv.slice(3).map(Number)) {
  const e = index.get(goid);
  if (!e) { console.log(goid, 'not in gob'); continue; }
  const b = await src.read(GOB_START + e.offset, e.size);
  const nameLen = u32(b, 0);
  let name = ''; for (let i = 0; i < nameLen; i++) name += String.fromCharCode(b[4 + i]);
  let p = 4 + nameLen;
  const ncomp = u32(b, p + 8);
  p += 16 + ncomp * 5;
  const table = u16(b, p + 6), stored = u32(b, p + 12), storage = p + 16;
  console.log(goid, name, 'table', table, 'stored', stored);
  for (const r of tableRows(table)) {
    if (!/Model\/|Anim|HalfExtents|NavPoly|PortalList|State$|IsOpen|Hidden|NonSolid/.test(r.name)) continue;
    const at = storage + r.offset;
    const size = r.type === 11 || r.type === 12 ? 12 : r.type === 14 ? 16 : r.type === 37 || r.type === 38 ? 6 : r.type === 13 ? 1 : 4;
    if (r.offset + size > stored) continue;
    const v = b.subarray(at, at + size);
    const val = size === 12 ? Array.from({ length: 3 }, (_, k) => new DataView(v.buffer, v.byteOffset + 4 * k, 4).getFloat32(0, true).toFixed(1)).join(',') : hex(v);
    console.log(`  ${r.name} (type ${r.type} @${r.offset}) = ${val}`);
  }
}
// Record heads: u32 kind, u32, u32 ncomp, u32, ncomp x (u8 type, u32 value), then the storage header.
for (const goid of process.argv.slice(3).map(Number)) {
  const e = index.get(goid);
  if (!e) continue;
  const b = await src.read(GOB_START + e.offset, e.size);
  const nameLen = u32(b, 0);
  const p = 4 + nameLen;
  const ncomp = u32(b, p + 8);
  const comps = Array.from({ length: ncomp }, (_, k) => `${b[p + 16 + k * 5]}:${u32(b, p + 17 + k * 5).toString(16)}`);
  console.log(goid, 'head', [0, 4, 8, 12].map((o) => u32(b, p + o).toString(16)).join(' '), 'comps', comps.join(' '), 'storage head', hex(b.subarray(p + 16 + ncomp * 5, p + 32 + ncomp * 5)));
}
// Every u32 in the record that names an install resource (as mxo-research build_objects.py refs() does).
{
  const { AssetStore } = await import('../src/assets');
  const { readFileSync } = await import('node:fs');
  const store = await AssetStore.open(fs);
  const lta = new Map<number, string>();
  for (const l of readFileSync(root + '/rezmap.lta', 'latin1').split('\n')) {
    const m = /^([0-9A-F]{8}) \S+ "([^"]+)"/.exec(l);
    if (m) lta.set(parseInt(m[1], 16), m[2]);
  }
  for (const goid of process.argv.slice(3).map(Number)) {
    const e = index.get(goid);
    if (!e) continue;
    const b = await src.read(GOB_START + e.offset, e.size);
    const seen = new Set<number>();
    for (let i = 0; i + 4 <= b.length; i++) {
      const v = u32(b, i);
      if (v > 0x01000000 && !seen.has(v) && store.has(v)) { seen.add(v); console.log(goid, 'ref @' + i, v.toString(16), lta.get(v) ?? ''); }
    }
  }
}
