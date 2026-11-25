/**
 * Read-only probe of the client's .uia UI layouts. Writes nothing.
 *   npx vite-node tools/probe-uia.ts [dump <name>]
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const fs = new NodeFS(root);
const store = await AssetStore.open(fs);
const lta = readFileSync(join(root, 'rezmap.lta'), 'latin1');
const uias: { rid: number; path: string }[] = [];
for (const m of lta.matchAll(/^([0-9A-F]{8}) [0-9A-F]{8} "([^"]+\.uia)"/gm)) uias.push({ rid: parseInt(m[1], 16), path: m[2] });
const cmd = process.argv[2];
if (cmd === 'dump') {
  const u = uias.find((x) => x.path.toLowerCase().includes(process.argv[3].toLowerCase()))!;
  const b = await store.read(u.rid);
  console.log(u.path, b.length);
  const n = Math.min(b.length, Number(process.argv[4] ?? 1024));
  for (let i = 0; i < n; i += 16) {
    const row = b.subarray(i, i + 16);
    console.log(i.toString(16).padStart(5, '0'), [...row].map((x) => x.toString(16).padStart(2, '0')).join(' ').padEnd(48), [...row].map((x) => (x >= 32 && x < 127 ? String.fromCharCode(x) : '.')).join(''));
  }
} else {
  let total = 0;
  for (const u of uias) { const r = store.record(u.rid); total += r.size; }
  console.log(uias.length, 'uia', total, 'bytes');
}
if (cmd === 'strings') {
  const u = uias.find((x) => x.path.toLowerCase().includes(process.argv[3].toLowerCase()))!;
  const b = await store.read(u.rid);
  let s = '', at = 0;
  for (let i = 0; i <= b.length; i++) {
    const c = b[i];
    if (i < b.length && c >= 32 && c < 127) { if (!s) at = i; s += String.fromCharCode(c); }
    else { if (s.length >= 3) console.log(at.toString(16).padStart(5, '0'), s); s = ''; }
  }
}
if (cmd === 'words') {
  // words <file> <start hex> <len hex>...: print u32 words (non-zero) for several ranges side by side
  const u = uias.find((x) => x.path.toLowerCase().includes(process.argv[3].toLowerCase()))!;
  const b = await store.read(u.rid);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const starts = process.argv.slice(5).map((h) => parseInt(h, 16));
  const len = parseInt(process.argv[4], 16);
  for (let o = 0; o < len; o += 4) {
    const vals = starts.map((s) => (s + o + 4 <= b.length ? dv.getUint32(s + o, true) : 0));
    if (vals.every((v) => v === 0)) continue;
    const fmt = (v: number) => { const f = dv.getFloat32(0, true); void f; const h = v.toString(16).padStart(8, '0'); const fl = new Float32Array(new Uint32Array([v]).buffer)[0]; const asc = [0, 8, 16, 24].map((k) => (v >> k) & 255).every((c) => c >= 32 && c < 127) ? ' "' + String.fromCharCode(...[0, 8, 16, 24].map((k) => (v >> k) & 255)) + '"' : ''; return (h + (Math.abs(fl) > 1e-4 && Math.abs(fl) < 1e6 && (v & 0xff800000) !== 0 ? ' f' + +fl.toFixed(3) : ' ' + (v | 0)) + asc).padEnd(28); };
    console.log('+' + o.toString(16).padStart(4, '0'), vals.map(fmt).join(''));
  }
}
if (cmd === 'heads') {
  const seen = new Map<string, number>();
  for (const u of uias) {
    const b = await store.read(u.rid);
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const w = (o: number) => (o + 4 <= b.length ? dv.getUint32(o, true) : -1);
    const k = (b.length < 0x400 ? 'small' + b.length + ' ' : '') + [w(0), w(4), w(8), w(12), w(16), w(0x14), w(0x18), w(0x14 + 0x358)].join(',');
    seen.set(k, (seen.get(k) ?? 0) + 1);
  }
  console.log([...seen].sort((a, b) => b[1] - a[1]));
}
if (cmd === 'scan') {
  const pr = (c: number) => c >= 32 && c < 127;
  const sizes = new Map<number, Map<number, number>>();
  const typeCount = new Map<number, number>();
  let files = 0;
  for (const u of uias) {
    const b = await store.read(u.rid);
    if (b.length < 0x400) continue;
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const cands: number[] = [];
    for (let p = 0x14; p + 0x3b0 <= b.length; p += 4) {
      let ok = dv.getUint32(p, true) === 3 && dv.getUint32(p + 4, true) === 7;
      for (let k = 0; ok && k < 8; k++) if (!pr(b[p + 0xb0 + k * 0x40])) ok = false;
      if (ok && !pr(b[p + 0x2cc])) ok = false;
      if (ok) cands.push(p);
    }
    files++;
    cands.push(b.length);
    for (let i = 0; i + 1 < cands.length; i++) {
      const t = dv.getUint32(cands[i] + 0x358, true);
      typeCount.set(t, (typeCount.get(t) ?? 0) + 1);
      const gap = cands[i + 1] - cands[i];
      let m = sizes.get(t); if (!m) sizes.set(t, (m = new Map()));
      m.set(gap, (m.get(gap) ?? 0) + 1);
    }
  }
  console.log('files', files);
  for (const [t, m] of [...sizes].sort((a, b) => a[0] - b[0])) console.log('type', t, 'n', typeCount.get(t), [...m].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([g, n]) => `0x${g.toString(16)}:${n}`).join(' '));
}
if (cmd === 'scan2') {
  const pr = (c: number) => c >= 32 && c < 127;
  const odd = new Map<string, number>();
  const lead = new Map<number, number>();
  let recs = 0, files = 0, tail = new Map<number, number>();
  for (const u of uias) {
    const b = await store.read(u.rid);
    if (b.length < 0x400) continue;
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const cands: number[] = [];
    for (let p = 0x10; p + 0x3ac <= b.length; p += 4) {
      if (dv.getUint32(p + 4, true) === 3 && dv.getUint32(p + 8, true) === 7 && pr(b[p + 0x2d0]) && dv.getUint32(p + 0x35c, true) < 64) cands.push(p);
    }
    files++;
    for (let i = 0; i < cands.length; i++) {
      const p = cands[i];
      const n = dv.getUint32(p + 0x35c, true);
      const want = 0x3ac + 0x5c * n;
      const next = i + 1 < cands.length ? cands[i + 1] : b.length;
      lead.set(dv.getUint32(p, true), (lead.get(dv.getUint32(p, true)) ?? 0) + 1);
      recs++;
      if (next - p !== want) {
        const k = `n${n} extra ${next - p - want}${i + 1 === cands.length ? ' (last)' : ''}`;
        odd.set(k, (odd.get(k) ?? 0) + 1);
        if (process.argv[3]) console.log(u.path.split('/').pop(), p.toString(16), new TextDecoder().decode(b.subarray(p + 0x2d0, p + 0x2d0 + 40)).split('\0')[0], k);
      }
    }
  }
  console.log({ files, recs }, 'lead', [...lead], [...odd].sort((a, b) => b[1] - a[1]));
}
if (cmd === 'classes') {
  const pr = (c: number) => c >= 32 && c < 127;
  // field offset -> class -> value histogram
  const byOff = new Map<number, Map<string, Map<number, number>>>();
  const classN = new Map<string, number>();
  for (const u of uias) {
    const b = await store.read(u.rid);
    if (b.length < 0x400) continue;
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    for (let p = 0x10; p + 0x3ac <= b.length; p += 4) {
      if (!(pr(b[p + 0x2d0]) && dv.getUint32(p + 0x35c, true) < 64 && pr(b[p + 0xb4]) && pr(b[p + 0xf4]))) continue;
      const name = new TextDecoder().decode(b.subarray(p + 0x2d0, p + 0x350)).split('\0')[0];
      const m = /^(CUI[A-Za-z]+)-/.exec(name);
      if (!m) continue;
      const cls = m[1];
      classN.set(cls, (classN.get(cls) ?? 0) + 1);
      for (let o = 0; o < 0xb4; o += 4) {
        let a = byOff.get(o); if (!a) byOff.set(o, (a = new Map()));
        let c = a.get(cls); if (!c) a.set(cls, (c = new Map()));
        const v = dv.getUint32(p + o, true);
        c.set(v, (c.get(v) ?? 0) + 1);
      }
      for (const o of [0x2b8, 0x2bc, 0x2c0, 0x2c4, 0x2c8, 0x350, 0x354, 0x358, 0x35c]) {
        let a = byOff.get(o); if (!a) byOff.set(o, (a = new Map()));
        let c = a.get(cls); if (!c) a.set(cls, (c = new Map()));
        const v = dv.getUint32(p + o, true);
        c.set(v, (c.get(v) ?? 0) + 1);
      }
    }
  }
  console.log([...classN]);
  for (const [o, a] of [...byOff].sort((x, y) => x[0] - y[0])) {
    const line = [...a].map(([cls, c]) => cls.replace('CUI', '') + ':' + [...c].sort((x, y) => y[1] - x[1]).slice(0, 4).map(([v, n]) => (v > 0xffff ? v.toString(16) : v) + 'x' + n).join(',')).join('  ');
    if (/x\d/.test(line) && [...a].some(([, c]) => c.size > 1 || ![...c.keys()].includes(0))) console.log('+' + o.toString(16), line);
  }
}
if (cmd === 'extras') {
  const pr = (c: number) => c >= 32 && c < 127;
  const ex = new Map<number, Map<string, number>>();
  const verbose = process.argv[3];
  for (const u of uias) {
    const b = await store.read(u.rid);
    if (b.length < 0x400) continue;
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const c: number[] = [];
    for (let p = 0x10; p + 0x3ac <= b.length; p += 4)
      if (pr(b[p + 0x2d0]) && dv.getUint32(p + 0x35c, true) < 64 && pr(b[p + 0xb4]) && pr(b[p + 0xf4]) && dv.getUint32(p + 0x350, true) < 32 && dv.getUint32(p + 0x44, true) === 19) c.push(p);
    for (let i = 0; i < c.length; i++) {
      const p = c[i], cls = dv.getUint32(p + 0x350, true), n = dv.getUint32(p + 0x35c, true);
      const next = i + 1 < c.length ? c[i + 1] : b.length;
      const e = next - p - (0x3ac + 0x5c * n);
      const k = String(e) + (i + 1 === c.length ? 'L' : '');
      let m = ex.get(cls); if (!m) ex.set(cls, (m = new Map()));
      m.set(k, (m.get(k) ?? 0) + 1);
      if (verbose && Number(verbose) === cls && e !== 0) console.log(u.path.split('/').pop(), p.toString(16), new TextDecoder().decode(b.subarray(p + 0x2d0, p + 0x310)).split('\0')[0], k);
    }
  }
  for (const [cls, m] of [...ex].sort((a, b) => a[0] - b[0])) console.log('class', cls, [...m].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, n]) => k + ':' + n).join(' '));
}
import { parseUia, walkUia, UIA_CLASS, type UiaWidget } from '../src/formats/uia';
if (cmd === 'cover') {
  let ok = 0, fail = 0, widgets = 0, images = 0, keys = 0, empty = 0;
  const cls = new Map<string, number>();
  const sizes = new Map<string, number>();
  for (const u of uias) {
    const b = await store.read(u.rid);
    try {
      const l = parseUia(b);
      if (l.trailing) throw new Error(`${l.trailing} trailing bytes`);
      if (l.missingChildren) throw new Error(`${l.missingChildren} missing children`);
      ok++; widgets += l.widgets.length; if (!l.widgets.length) empty++;
      const sz = `${l.width}x${l.height}`; sizes.set(sz, (sizes.get(sz) ?? 0) + 1);
      for (const w of l.widgets) { cls.set(w.className, (cls.get(w.className) ?? 0) + 1); images += w.images.length; for (const im of w.images) keys += im.keys.length; }
    } catch (e) { fail++; console.log('FAIL', u.path.split('/').pop(), b.length, (e as Error).message); }
  }
  console.log({ ok, fail, empty, widgets, images, keys }, [...sizes], [...cls].sort((a, b) => b[1] - a[1]));
}
if (cmd === 'tree') {
  const u = uias.find((x) => x.path.toLowerCase().includes(process.argv[3].toLowerCase()))!;
  const l = parseUia(await store.read(u.rid));
  console.log(u.path, l.width, l.height, l.widgets.length);
  const pr = (w: UiaWidget, d: number) => {
    const im = w.images.map((i) => `${i.state}:${i.rid ? i.rid.toString(16) : '-'}[${i.src.x},${i.src.y},${i.src.w},${i.src.h}]${i.keys.length ? 'k' + i.keys.length : ''}`).join(' ');
    console.log('  '.repeat(d) + `${w.className} ${w.name} <${w.action}> a${w.hAlign}/${w.vAlign} (${w.x},${w.y} ${w.w}x${w.h}) txt${w.textId ? w.textId.toString(16) : ''} al${w.font} ${w.styles[0]} ${im}`);
    for (const c of w.children) pr(c, d + 1);
  };
  for (const r of l.roots) pr(r, 0);
}
if (cmd === 'classnames') {
  const by = new Map<number, string[]>();
  let roots = new Map<number, number>();
  for (const u of uias) {
    const l = parseUia(await store.read(u.rid));
    roots.set(l.roots.length, (roots.get(l.roots.length) ?? 0) + 1);
    for (const w of l.widgets) { let a = by.get(w.classId); if (!a) by.set(w.classId, (a = [])); if (a.length < 12) a.push(w.name); }
  }
  console.log('roots per file', [...roots]);
  for (const [c, a] of [...by].sort((x, y) => x[0] - y[0])) console.log(c, UIA_CLASS[c], a.join(', '));
}
if (cmd === 'fieldhist') {
  // fieldhist <classId> : histogram of every u32 in the 0x3ac common area for that class (non-text offsets)
  const want = Number(process.argv[3]);
  const h = new Map<number, Map<number, number>>();
  let n = 0;
  for (const u of uias) {
    const b = await store.read(u.rid);
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    for (const w of parseUia(b).widgets) {
      if (w.classId !== want) continue; n++;
      for (let o = 0; o < 0x3ac; o += 4) {
        if (o >= 0xb0 && o < 0x2b0) continue; if (o >= 0x2c8 && o < 0x34c) continue; if (o >= 0x35c) continue;
        let m = h.get(o); if (!m) h.set(o, (m = new Map()));
        const v = dv.getUint32(w.offset + o, true); m.set(v, (m.get(v) ?? 0) + 1);
      }
    }
  }
  console.log('class', want, UIA_CLASS[want], 'n', n);
  for (const [o, m] of [...h].sort((a, b) => a[0] - b[0])) { if (m.size === 1 && m.has(0)) continue; console.log('+' + o.toString(16).padStart(3, '0'), m.size, [...m].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([v, c]) => (v > 0xffff ? '0x' + v.toString(16) : v) + '×' + c).join(' ')); }
}
if (cmd === 'rid') {
  const rid = parseInt(process.argv[3], 16);
  const b = await store.read(rid);
  console.log(rid.toString(16), b.length, store.record(rid));
  const n = Math.min(b.length, Number(process.argv[4] ?? 512));
  for (let i = 0; i < n; i += 16) {
    const row = b.subarray(i, i + 16);
    console.log(i.toString(16).padStart(5, '0'), [...row].map((x) => x.toString(16).padStart(2, '0')).join(' ').padEnd(48), [...row].map((x) => (x >= 32 && x < 127 ? String.fromCharCode(x) : '.')).join(''));
  }
}
import { parseSta, STA } from '../src/ui/install/sta';
if (cmd === 'str') {
  const s = parseSta(await store.read(STA.client));
  for (const h of process.argv.slice(3)) console.log(h, JSON.stringify(s.get(parseInt(h, 16) >>> 0)));
  const ids = [...s.keys()];
  const hi = new Map<number, number>(); for (const i of ids) hi.set(i >>> 24, (hi.get(i >>> 24) ?? 0) + 1);
  console.log([...hi].map(([k, n]) => k.toString(16) + ':' + n).join(' '));
}
if (cmd === 'roots') {
  for (const u of uias) {
    const l = parseUia(await store.read(u.rid));
    for (const r of l.roots) console.log(u.path.split('/').pop()!.padEnd(40), `${l.width}`.padEnd(5), r.className.padEnd(12), r.name.padEnd(34), `(${r.x},${r.y} ${r.w}x${r.h})`.padEnd(22), 'p', r.params.map((v, i) => v ? `${(i * 4).toString(16)}:${v > 0xffff ? v.toString(16) : v}` : '').filter(Boolean).join(' '), 'n', l.widgets.length);
  }
}
if (cmd === 'states') {
  const h = new Map<string, number>();
  const ex = new Map<string, string>();
  const rids = new Map<number, number>();
  for (const u of uias) {
    const l = parseUia(await store.read(u.rid));
    for (const w of l.widgets) {
      const sig = w.className + ' n' + w.images.length + ' states ' + w.images.map((i) => i.state + (i.rid ? '*' : '')).join(',');
      h.set(sig, (h.get(sig) ?? 0) + 1);
      if (!ex.has(sig)) ex.set(sig, u.path.split('/').pop() + ':' + w.name);
      for (const i of w.images) if (i.rid) rids.set(i.rid, (rids.get(i.rid) ?? 0) + 1);
    }
  }
  for (const [s, n] of [...h].sort((a, b) => b[1] - a[1]).slice(0, 45)) console.log(String(n).padStart(5), s, '  e.g.', ex.get(s));
  console.log('distinct textures', rids.size);
  const missing = [...rids.keys()].filter((r) => !store.has(r));
  console.log('missing from rezmap', missing.map((r) => r.toString(16)));
}
import { parseTxa } from '../src/formats/txa';
if (cmd === 'textures') {
  const rids = new Map<number, { n: number; maxX: number; maxY: number }>();
  for (const u of uias) for (const w of parseUia(await store.read(u.rid)).widgets) for (const i of w.images) if (i.rid) {
    const e = rids.get(i.rid) ?? { n: 0, maxX: 0, maxY: 0 }; e.n++;
    e.maxX = Math.max(e.maxX, i.src.x + i.src.w, ...i.keys.map((k) => k.sx + i.frame.w)); e.maxY = Math.max(e.maxY, i.src.y + i.src.h, ...i.keys.map((k) => k.sy + i.frame.h)); rids.set(i.rid, e);
  }
  const lta2 = new Map<number, string>();
  for (const m of lta.matchAll(/^([0-9A-F]{8}) [0-9A-F]{8} "([^"]+)"/gm)) lta2.set(parseInt(m[1], 16), m[2]);
  const fmts = new Map<string, number>(); let over = 0, bad = 0;
  for (const [rid, e] of [...rids].sort((a, b) => b[1].n - a[1].n)) {
    let d = '';
    try { const t = parseTxa(await store.read(rid)); d = `${t.format} ${t.width}x${t.height} mips${t.mips.length}`; fmts.set(t.format, (fmts.get(t.format) ?? 0) + 1); if (e.maxX > t.width || e.maxY > t.height) { over++; d += ' OVER'; } }
    catch (err) { d = 'ERR ' + (err as Error).message; bad++; }
    console.log(rid.toString(16), String(e.n).padStart(5), `max ${e.maxX}x${e.maxY}`.padEnd(16), d.padEnd(32), lta2.get(rid) ?? '(no path)');
  }
  console.log([...fmts], { over, bad });
}
import { parseColormap, COLORMAP_PATH } from '../src/ui/install/colormap';
if (cmd === 'refs') {
  const s = parseSta(await store.read(STA.client));
  const src = await fs.open(COLORMAP_PATH);
  const cm = parseColormap(new TextDecoder().decode(await src.read(0, src.size)));
  let texts = 0, textOk = 0, helps = 0, helpOk = 0, styles = 0, styleOk = 0, imgs = 0, imgOk = 0;
  const missStyle = new Map<string, number>(); const missText = new Map<string, number>();
  const texOk = new Map<number, boolean>();
  for (const u of uias) for (const w of parseUia(await store.read(u.rid)).widgets) {
    if (w.textId) { texts++; if (s.has(w.textId)) textOk++; else missText.set(w.textId.toString(16), (missText.get(w.textId.toString(16)) ?? 0) + 1); }
    if (w.helpId) { helps++; if (s.has(w.helpId)) helpOk++; }
    for (const st of w.styles.slice(0, 4)) if (st && st !== '0' && st !== '-1') { styles++; if (cm.has(st.toLowerCase())) styleOk++; else missStyle.set(st, (missStyle.get(st) ?? 0) + 1); }
    for (const im of w.images) if (im.rid) {
      imgs++;
      if (!texOk.has(im.rid)) { let ok = false; try { if (store.has(im.rid)) { parseTxa(await store.read(im.rid)); ok = true; } } catch { /* */ } texOk.set(im.rid, ok); }
      if (texOk.get(im.rid)) imgOk++;
    }
  }
  console.log({ colormap: cm.size, texts, textOk, helps, helpOk, styles, styleOk, imgs, imgOk, textures: texOk.size, texturesOk: [...texOk.values()].filter(Boolean).length });
  console.log('missing styles', [...missStyle].sort((a, b) => b[1] - a[1]).slice(0, 20));
  console.log('missing text ids', [...missText].sort((a, b) => b[1] - a[1]).slice(0, 20));
}
if (cmd === 'rel') {
  // How often does a child sit inside its parent when read as absolute vs as parent-relative?
  let abs = 0, rel = 0, both = 0, neither = 0;
  const inside = (c: { x: number; y: number; w: number; h: number }, p: { x: number; y: number; w: number; h: number }, slack = 4) =>
    c.x >= p.x - slack && c.y >= p.y - slack && c.x + c.w <= p.x + p.w + slack && c.y + c.h <= p.y + p.h + slack;
  const relList: string[] = [];
  for (const u of uias) for (const w of parseUia(await store.read(u.rid)).widgets) {
    const p = w.parent; if (!p || p.w <= 0 || p.h <= 0) continue;
    const a = inside(w, p), r = inside({ ...w, x: w.x + p.x, y: w.y + p.y }, p);
    if (a && r) both++; else if (a) abs++; else if (r) { rel++; if (relList.length < 30) relList.push(`${u.path.split('/').pop()}:${p.name}>${w.name} p${w.params.map((v, i) => v ? (i * 4).toString(16) + ':' + v : '').filter(Boolean).join(',')}`); } else neither++;
  }
  console.log({ abs, rel, both, neither }); console.log(relList.join('\n'));
}
if (cmd === 'fontfield') {
  const by = new Map<number, { n: number; hs: number[]; ex: string[] }>();
  for (const u of uias) for (const w of parseUia(await store.read(u.rid)).widgets) {
    if (w.classId !== 8) continue;
    const e = by.get(w.font) ?? { n: 0, hs: [], ex: [] }; e.n++; e.hs.push(w.h); if (e.ex.length < 10) e.ex.push(`${w.name}(${w.h})`); by.set(w.font, e);
  }
  for (const [k, e] of by) { e.hs.sort((a, b) => a - b); console.log(k, e.n, 'median h', e.hs[e.hs.length >> 1], 'min', e.hs[0], e.ex.join(' ')); }
}
if (cmd === 'blocks') {
  const u = uias.find((x) => x.path.toLowerCase().includes(process.argv[3].toLowerCase()))!;
  const l = parseUia(await store.read(u.rid));
  const w = l.widgets.find((x) => x.name === process.argv[4])!;
  console.log(w.name, w.className, w.params.map((v) => v.toString(16)).join(' '));
  for (const i of w.images) console.log(i.state, i.raw.map((v) => v.toString(16)).join(' '));
}
if (cmd === 'tints') {
  const h = new Map<string, number>();
  for (const u of uias) for (const w of parseUia(await store.read(u.rid)).widgets) for (const i of w.images) if (i.rid) {
    const k = i.colors.map((c) => c.toString(16)).join(',');
    h.set(k, (h.get(k) ?? 0) + 1);
  }
  console.log([...h].sort((a, b) => b[1] - a[1]).slice(0, 25));
}
if (cmd === 'markup') {
  const s = parseSta(await store.read(STA.client));
  const tags = new Map<string, number>(); const ex = new Map<string, string>();
  for (const [id, t] of s) for (const m of t.matchAll(/\{\/?[a-zA-Z]+[:=]?[^{}]{0,12}\}/g)) { const k = m[0].replace(/[:=].*\}/, ':…}'); tags.set(k, (tags.get(k) ?? 0) + 1); if (!ex.has(k)) ex.set(k, id.toString(16) + ' ' + t.slice(0, 80)); }
  console.log([...tags].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([k, n]) => `${k} ${n}  e.g. ${ex.get(k)}`).join('\n'));
}
