/**
 * Read-only probe of the client's .ffa bitmap fonts. Writes nothing.
 *   npx vite-node tools/probe-ffa.ts [dump <name> [bytes]] | cover
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const store = await AssetStore.open(new NodeFS(root));
const lta = readFileSync(join(root, 'rezmap.lta'), 'latin1');
export const fonts: { rid: number; path: string }[] = [];
const txas = new Map<string, number>();
for (const m of lta.matchAll(/^([0-9A-F]{8}) [0-9A-F]{8} "(resource\/fonts\/[^"]+)"/gm)) {
  if (m[2].endsWith('.ffa')) fonts.push({ rid: parseInt(m[1], 16), path: m[2] });
  else txas.set(m[2].toLowerCase(), parseInt(m[1], 16));
}
const cmd = process.argv[2];
if (cmd === 'dump') {
  const u = fonts.find((x) => x.path.toLowerCase().includes(process.argv[3].toLowerCase()))!;
  const b = await store.read(u.rid);
  console.log(u.path, b.length);
  const n = Math.min(b.length, Number(process.argv[4] ?? 512));
  for (let i = 0; i < n; i += 16) {
    const row = b.subarray(i, i + 16);
    console.log(i.toString(16).padStart(5, '0'), [...row].map((x) => x.toString(16).padStart(2, '0')).join(' ').padEnd(48), [...row].map((x) => (x >= 32 && x < 127 ? String.fromCharCode(x) : '.')).join(''));
  }
} else if (!cmd) {
  for (const f of fonts) { const b = await store.read(f.rid); console.log(f.rid.toString(16), b.length, f.path); }
}
if (cmd === 'pages') {
  for (const f of fonts) {
    const b = await store.read(f.rid);
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const hdr = [...b.subarray(0, 0x14)].map((x) => x.toString(16).padStart(2, '0')).join(' ');
    let p = 0x1014; let n = 0; const pages: string[] = [];
    for (let pg = 0; pg < 256; pg++) {
      const flag = b[p++];
      if (flag) { let c = 0; for (let i = 0; i < 256; i++) { const v = dv.getUint16(p + i * 2, true); if (v) { c++; if (v !== pg * 256 + i) pages.push('MISMATCH ' + pg + ':' + i + '=' + v); } } n += c; pages.push(pg.toString(16) + ':' + c); p += 512; }
    }
    const nz: number[] = []; for (let i = 0x14; i < 0x1014; i += 4) if (dv.getUint32(i, true)) nz.push((i - 0x14) / 4);
    console.log(f.path, b.length, 'hdr', hdr, 'ptrs', nz.length, nz.slice(0, 8).join(','), 'mapped', n, 'end of pages', p.toString(16), 'rest', b.length - p, (b.length - p) / 9);
    console.log('  ', pages.join(' '));
    console.log('  ', [...b.subarray(p, p + 48)].map((x) => x.toString(16).padStart(2, '0')).join(' '));
    console.log('  tail', [...b.subarray(b.length - 24)].map((x) => x.toString(16).padStart(2, '0')).join(' '));
  }
}
if (cmd === 'recs') {
  const f = fonts.find((x) => x.path.toLowerCase().includes(process.argv[3].toLowerCase()))!;
  const b = await store.read(f.rid);
  let p = 0x1014;
  for (let pg = 0; pg < 256; pg++) { if (b[p++]) p += 512; }
  const start = p + Number(process.argv[4] ?? 7);
  const rows: string[] = [];
  for (let k = 0; start + k * 9 + 9 <= b.length; k++) {
    const r = b.subarray(start + k * 9, start + k * 9 + 9);
    rows.push(k + ':' + [...r].map((x) => x.toString(16).padStart(2, '0')).join(''));
  }
  console.log(f.path, 'prefix', [...b.subarray(p, start)].map((x) => x.toString(16)).join(' '), 'tail', [...b.subarray(start + rows.length * 9)].map((x) => x.toString(16)).join(' '));
  console.log(rows.join('  '));
}
if (cmd === 'try') {
  for (const f of fonts) {
    const b = await store.read(f.rid);
    let p = 0x1014;
    for (let pg = 0; pg < 256; pg++) { if (b[p++]) p += 512; }
    const p0 = p;
    // glyph pages: u8 flag; per char u8 present + 8 bytes
    let glyphs = 0; const pagesOn: number[] = []; let bad = '';
    for (let pg = 0; pg < 256 && p < b.length; pg++) {
      const fl = b[p++];
      if (!fl) continue;
      if (fl !== 1) { bad = 'pageflag ' + fl + ' at ' + (p - 1).toString(16); break; }
      pagesOn.push(pg);
      for (let c = 0; c < 256; c++) { const pr = b[p++]; if (pr === 1) { glyphs++; p += 8; } else if (pr) { bad = 'present ' + pr + ' pg ' + pg + ' c ' + c; break; } }
      if (bad) break;
    }
    console.log(f.path, 'glyph region', p0.toString(16), 'pages', pagesOn.map((x) => x.toString(16)).join(','), 'glyphs', glyphs, 'end', p.toString(16), 'len', b.length.toString(16), 'left', b.length - p, [...b.subarray(p)].join(' '), bad);
  }
}
if (cmd === 'glyphs') {
  const f = fonts.find((x) => x.path.toLowerCase().includes(process.argv[3].toLowerCase()))!;
  const b = await store.read(f.rid);
  let p = 0x1014;
  for (let pg = 0; pg < 256; pg++) { if (b[p++]) p += 512; }
  const out: string[] = [];
  for (let pg = 0; pg < 256 && p < b.length - 1; pg++) {
    if (!b[p++]) continue;
    for (let c = 0; c < 256; c++) { if (b[p++] === 1) { const r = b.subarray(p, p + 8); p += 8; out.push(`${String.fromCharCode(pg * 256 + c)}${(pg*256+c).toString(16)}[${r[0]} ${(r[1] << 24) >> 24} w${r[2]} ${r[3]} @${r[4] | (r[5] << 8)},${r[6] | (r[7] << 8)}]`); } }
  }
  console.log(f.path, out.join(' '));
}
if (cmd === 'atlas') {
  // atlas <name> <out.png>: the font page with glyph rects outlined, x4, written OUTSIDE the repo (evidence folder).
  const { parseTxa } = await import('../src/formats/txa');
  const { txaToRgba } = await import('../src/ui/install/pixels');
  const { deflateSync } = await import('node:zlib');
  const { writeFileSync } = await import('node:fs');
  const f = fonts.find((x) => x.path.toLowerCase().includes(process.argv[3].toLowerCase()))!;
  const tx = txas.get(f.path.toLowerCase().replace(/\.ffa$/, '_000.txa'))!;
  const t = parseTxa(await store.read(tx));
  console.log('txa', t.format, t.width, t.height, t.mips.length);
  const px = txaToRgba(t);
  const b = await store.read(f.rid);
  const line = b[10] | (b[11] << 8);
  let p = 0x1014;
  for (let pg = 0; pg < 256; pg++) { if (b[p++]) p += 512; }
  const S = 4, W = px.width * S, H = px.height * S;
  const img = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const s = ((y / S | 0) * px.width + (x / S | 0)) * 4, d = (y * W + x) * 4;
    const a = px.rgba[s + 3] / 255;
    img[d] = px.rgba[s] * a; img[d + 1] = px.rgba[s + 1] * a; img[d + 2] = px.rgba[s + 2] * a + 40 * (1 - a); img[d + 3] = 255;
  }
  const rgbaStats = new Set<string>(); for (let i = 0; i < px.rgba.length; i += 4) if (px.rgba[i + 3]) rgbaStats.add(px.rgba[i] + ',' + px.rgba[i+1] + ',' + px.rgba[i+2]);
  console.log('distinct rgb where alpha>0', rgbaStats.size, [...rgbaStats].slice(0, 6));
  for (let pg = 0; pg < 256 && p < b.length - 1; pg++) {
    if (!b[p++]) continue;
    for (let c = 0; c < 256; c++) if (b[p++] === 1) {
      const w = b[p + 2], x = b[p + 4] | (b[p + 5] << 8), y = b[p + 6] | (b[p + 7] << 8); p += 8;
      for (let i = 0; i < w * S; i++) for (const yy of [y * S, (y + line) * S - 1]) { const d = (yy * W + x * S + i) * 4; if (d >= 0 && d < img.length) { img[d] = 255; img[d+1] = 0; img[d+2] = 0; } }
    }
  }
  const raw = new Uint8Array(H * (W * 4 + 1));
  for (let y = 0; y < H; y++) { raw[y * (W * 4 + 1)] = 0; raw.set(img.subarray(y * W * 4, (y + 1) * W * 4), y * (W * 4 + 1) + 1); }
  const crcT = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (u: Uint8Array) => { let c = 0xffffffff; for (const v of u) c = crcT[(c ^ v) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Uint8Array) => { const o = new Uint8Array(12 + data.length); const dv = new DataView(o.buffer); dv.setUint32(0, data.length); o.set(new TextEncoder().encode(type), 4); o.set(data, 8); dv.setUint32(8 + data.length, crc(o.subarray(4, 8 + data.length))); return o; };
  const ihdr = new Uint8Array(13); const dv = new DataView(ihdr.buffer); dv.setUint32(0, W); dv.setUint32(4, H); ihdr[8] = 8; ihdr[9] = 6;
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array())];
  writeFileSync(process.argv[4], Buffer.concat(parts));
}
if (cmd === 'cover') {
  // Every font through src/formats/ffa.ts, checked against its glyph page: glyph rects inside the page, no ink
  // outside the rects, the baseline against the bottom of 'H', and the stray bytes of the glyph records.
  const { parseFfa, ffaGlyph } = await import('../src/formats/ffa');
  const { parseTxa } = await import('../src/formats/txa');
  const { txaToRgba } = await import('../src/ui/install/pixels');
  let ok = 0;
  for (const f of fonts) {
    try {
      const b = await store.read(f.rid);
      const ffa = parseFfa(b);
      const tx = txas.get(f.path.toLowerCase().replace(/\.ffa$/, '_000.txa'));
      const px = tx ? txaToRgba(parseTxa(await store.read(tx))) : undefined;
      let outside = 0, inkOutside = 0, inked = 0; const pads = new Set<string>();
      const covered = px ? new Uint8Array(px.width * px.height) : undefined;
      for (const g of ffa.glyphs.values()) {
        pads.add(g.pad.join(','));
        if (!px) continue;
        if (g.x + g.w > px.width || g.y + ffa.lineHeight > px.height) outside++;
        for (let y = g.y; y < Math.min(px.height, g.y + ffa.lineHeight); y++) for (let x = g.x; x < Math.min(px.width, g.x + g.w); x++) covered![y * px.width + x] = 1;
      }
      if (px) for (let i = 0; i < px.width * px.height; i++) if (px.rgba[i * 4 + 3] > 8) { inked++; if (!covered![i]) inkOutside++; }
      let hBottom = -1;
      const H = ffaGlyph(ffa, 0x48);
      if (H && px) for (let y = 0; y < ffa.lineHeight; y++) for (let x = 0; x < H.w; x++) if (px.rgba[((H.y + y) * px.width + H.x + x) * 4 + 3] > 64) hBottom = y + 1;
      const mapped = [...ffa.map.keys()].filter((c) => ffaGlyph(ffa, c)).length;
      console.log(f.path.padEnd(52), `size ${ffa.size} line ${ffa.lineHeight} base ${ffa.baseline} (H ends ${hBottom}) space ${ffa.spaceWidth}`, `glyphs ${ffa.glyphs.size} map ${ffa.map.size} (${mapped} drawable)`,
        px ? `page ${px.width}x${px.height} rects outside ${outside} ink ${inked} px, outside rects ${inkOutside}` : 'NO PAGE', 'pads', [...pads].join(' '));
      ok++;
    } catch (e) { console.log(f.path, 'FAILED', (e as Error).message); }
  }
  console.log(`${ok} / ${fonts.length} fonts parse to the last byte`);
}
if (cmd === 'overhang') {
  const { parseFfa } = await import('../src/formats/ffa');
  const { parseTxa } = await import('../src/formats/txa');
  const { txaToRgba } = await import('../src/ui/install/pixels');
  for (const f of fonts) {
    const ffa = parseFfa(await store.read(f.rid));
    const px = txaToRgba(parseTxa(await store.read(txas.get(f.path.toLowerCase().replace(/\.ffa$/, '_000.txa'))!)));
    const ink = (x: number, y: number) => x >= 0 && y >= 0 && x < px.width && y < px.height && px.rgba[(y * px.width + x) * 4 + 3] > 8;
    const right = new Map<number, number>(), left = new Map<number, number>(), below = new Map<number, number>(); const ex: string[] = [];
    for (const g of ffa.glyphs.values()) {
      let r = 0, l = 0, bl = 0;
      for (let y = g.y; y < g.y + ffa.lineHeight; y++) { for (let d = 1; d <= 1; d++) { if (ink(g.x + g.w - 1 + d, y)) r = Math.max(r, d); if (ink(g.x - d, y)) l = Math.max(l, d); } }
      for (let x = g.x; x < g.x + g.w; x++) for (let d = 0; d < 2; d++) if (ink(x, g.y + ffa.lineHeight + d)) bl = Math.max(bl, d + 1);
      right.set(r, (right.get(r) ?? 0) + 1); left.set(l, (left.get(l) ?? 0) + 1); below.set(bl, (below.get(bl) ?? 0) + 1);
      if ((r || l || bl) && ex.length < 12) ex.push(String.fromCodePoint(g.code) + (r ? ' r' + r : '') + (l ? ' l' + l : '') + (bl ? ' b' + bl : ''));
    }
    console.log(f.path.split('/').pop()!.padEnd(24), 'right', [...right].join(' '), '| left', [...left].join(' '), '| below', [...below].join(' '), '|', ex.join(', '));
  }
}
