/**
 * Read-only probe: looks for the widgets' SnapTo_TopLeft / SnapTo_BottomRight properties (names from client.dll's
 * cuiwidgetmanager.cpp) in the .uia records. Writes nothing.
 *   npx vite-node tools/probe-anchor.ts [hist|roots|words <off hex>]
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseUia, type UiaWidget } from '../src/formats/uia';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const store = await AssetStore.open(new NodeFS(root));
const lta = readFileSync(join(root, 'rezmap.lta'), 'latin1');
const uias: { rid: number; path: string }[] = [];
for (const m of lta.matchAll(/^([0-9A-F]{8}) [0-9A-F]{8} "([^"]+\.uia)"/gm)) uias.push({ rid: parseInt(m[1], 16), path: m[2] });
const all: { file: string; w: UiaWidget; raw: DataView; depth: number }[] = [];
for (const u of uias) {
  const b = await store.read(u.rid);
  const l = parseUia(b);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const depth = (w: UiaWidget) => { let d = 0; for (let p = w.parent; p; p = p.parent) d++; return d; };
  for (const w of l.widgets) all.push({ file: u.path.split('/').pop()!.replace('.uia', ''), w, raw: new DataView(dv.buffer, dv.byteOffset + w.offset, 0x3ac), depth: depth(w) });
}
const cmd = process.argv[2] ?? 'hist';
const U = (x: { raw: DataView }, o: number) => x.raw.getUint32(o, true);
if (cmd === 'hist') {
  // Per word offset in the fixed part (outside strings/name/pointers): number of distinct values and the top values.
  const offs: number[] = [];
  for (let o = 0; o < 0xb0; o += 4) offs.push(o);
  for (let o = 0x2b0; o < 0x2c8; o += 4) offs.push(o);
  offs.push(0x34c, 0x350, 0x354, 0x358);
  for (const o of offs) {
    const m = new Map<number, number>();
    for (const x of all) m.set(U(x, o), (m.get(U(x, o)) ?? 0) + 1);
    const top = [...m].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([v, n]) => `${v.toString(16)}×${n}`).join(' ');
    console.log('0x' + o.toString(16).padStart(3, '0'), String(m.size).padStart(5), top);
  }
}
if (cmd === 'roots') {
  const offs = (process.argv[3] ?? '8,c,10,44,48,4c,50,54,74,7c,80,84,88,8c,90,94,2c4,350').split(',').map((h) => parseInt(h, 16));
  for (const x of all) if (x.depth <= Number(process.argv[4] ?? 0)) console.log(x.file.padEnd(28), x.w.name.slice(0, 30).padEnd(31), `${x.w.x},${x.w.y} ${x.w.w}x${x.w.h}`.padEnd(18), offs.map((o) => o.toString(16) + '=' + U(x, o).toString(16)).join(' '));
}
if (cmd === 'snap') {
  // For each (0x34, 0x38) combination: count, and how the widget sits in its parent (left/right/top/bottom distances).
  const m = new Map<string, { n: number; ex: string[] }>();
  for (const x of all) {
    const k = `${U(x, 0x34)}/${U(x, 0x38)}${x.w.parent ? '' : ' root'}`;
    let e = m.get(k); if (!e) m.set(k, (e = { n: 0, ex: [] }));
    e.n++;
    if (e.ex.length < Number(process.argv[3] ?? 12)) {
      const p = x.w.parent;
      const rel = p ? `L${x.w.x - p.x} T${x.w.y - p.y} R${p.x + p.w - x.w.x - x.w.w} B${p.y + p.h - x.w.y - x.w.h} in ${p.w}x${p.h}` : `@${x.w.x},${x.w.y} ${x.w.w}x${x.w.h}`;
      e.ex.push(`${x.file}/${x.w.name} [${x.w.className}] ${rel}`);
    }
  }
  for (const [k, e] of m) { console.log(k, e.n); for (const s of e.ex) console.log('   ', s); }
}
if (cmd === 'nz') {
  const o = parseInt(process.argv[3], 16);
  for (const x of all) if (U(x, o)) { const p = x.w.parent; console.log(`${o.toString(16)}=${U(x, o).toString(16)}`, x.file, x.w.name, x.w.className, `@${x.w.x},${x.w.y} ${x.w.w}x${x.w.h}`, p ? 'in ' + p.name : 'ROOT'); }
}
if (cmd === 'pair') {
  const m = new Map<string, string[]>();
  for (const x of all) {
    const a = U(x, 0x4c), b = U(x, 0x50);
    if (!a && !b) continue;
    const p = x.w.parent;
    const rel = p ? `L${x.w.x - p.x} T${x.w.y - p.y} R${p.x + p.w - x.w.x - x.w.w} B${p.y + p.h - x.w.y - x.w.h} in ${p.w}x${p.h}` : `ROOT @${x.w.x},${x.w.y} ${x.w.w}x${x.w.h} R${800 - x.w.x - x.w.w} B${600 - x.w.y - x.w.h}`;
    const k = `${a.toString(16)}/${b.toString(16)}`;
    (m.get(k) ?? m.set(k, []).get(k)!).push(`${x.file}/${x.w.name} [${x.w.className}${x.w.action !== 'NoOp' ? ' ' + x.w.action : ''}] ${rel}`);
  }
  for (const [k, v] of [...m].sort()) { console.log(k, v.length); for (const s of v.slice(0, Number(process.argv[3] ?? 10))) console.log('   ', s); }
}
if (cmd === 'tree') {
  for (const x of all) if (x.file.toLowerCase() === process.argv[3].toLowerCase()) {
    const w = x.w;
    console.log('  '.repeat(x.depth) + `${w.name} [${w.className}${w.action !== 'NoOp' ? ' ' + w.action : ''}] ${w.x},${w.y} ${w.w}x${w.h} snap ${w.snapTL}/${w.snapBR} text ${w.textId.toString(16)} imgs ${w.images.map((i) => `${i.state}:${i.rid.toString(16)}${i.keys.length ? '×' + i.keys.length : ''}`).join(',')}${w.fxRid ? ' fx ' + w.fxRid.toString(16) : ''}`);
  }
}
if (cmd === 'fx') {
  const m = new Map<string, number>();
  for (const x of all) if (x.w.classId === 18) {
    const k = `${x.w.images.length} imgs, keys ${x.w.images.map((i) => i.keys.length).join('/')}, rid ${x.w.images.map((i) => i.rid.toString(16)).join('/')}`;
    m.set(k, (m.get(k) ?? 0) + 1);
    if (/^(Player|Target|ToolBar|Compass|Chat_Text|Chat_Toolbar|Tabs|LagMeter|MiniGroup|Inventory|Map|Casting|BuffsHud)$/.test(x.file)) console.log(x.file, x.w.name, `${x.w.x},${x.w.y} ${x.w.w}x${x.w.h}`, 'fx', x.w.fxRid.toString(16), x.w.fxScale, k, 'parent', x.w.parent?.name);
  }
  console.log([...m].sort((a, b) => b[1] - a[1]).slice(0, 15));
  const names = new Map<string, number>(); for (const x of all) if (x.w.classId === 18) { const n = x.w.name.replace(/\d+/g, '#'); names.set(n, (names.get(n) ?? 0) + 1); }
  console.log([...names].sort((a, b) => b[1] - a[1]).slice(0, 30));
}
if (cmd === 'fxkeys') {
  for (const x of all) if (x.w.classId === 18 && (x.w.images.some((i) => i.rid) || /Chat/.test(x.w.name))) console.log(x.file, x.w.name, `${x.w.x},${x.w.y} ${x.w.w}x${x.w.h}`, 'fx', x.w.fxRid.toString(16), x.w.fxScale, x.w.images.map((i) => `${i.state}:${i.rid.toString(16)} src ${i.src.x},${i.src.y},${i.src.w}x${i.src.h} frame ${i.frame.w}x${i.frame.h} keys ${i.keys.map((k) => k.sx + ',' + k.sy + '/' + k.ms).join(' ')}`).join(' | '), 'parent', x.w.parent?.name);
}
