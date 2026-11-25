/**
 * Read-only probe for the sky bodies (sun, moon, stars, flare) across every .tsec in the install, plus the skybox
 * render styles (rs_sun / rs_moon / rs_skybox / rs_lens_flares / rs_fog) and the alpha footprint of the sun / moon /
 * star textures. Prints statistics only; writes nothing.
 *   npx vite-node tools/probe-sky-bodies.ts
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseTsec, skyAt, type Tsec } from '../src/formats/sky';
import { parseTxa } from '../src/formats/txa';
import { parseRsa, colorOpName } from '../src/formats/rsa';
import { ridHex } from '../src/formats/rezmap';

const root = process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const store = await AssetStore.open(new NodeFS(root));
const lta = await readFile(join(root, 'rezmap.lta'), 'latin1');
const names = new Map<number, string>();
for (const m of lta.matchAll(/^([0-9A-F]{8}) [0-9A-F]{8} "([^"]+)"/gm)) names.set(parseInt(m[1], 16) >>> 0, m[2]);
const readTsec = async (rid: number) => {
  const rec = store.record(rid);
  return rec.path ? store.readPath(rec.path.startsWith('resource/') ? rec.path : 'resource/' + rec.path) : store.read(rid);
};
const short = (rid: number) => names.get(rid >>> 0)?.split('/').pop() ?? ridHex(rid);

// ---------------------------------------------------------------- render styles
for (const n of ['rs_sun', 'rs_moon', 'rs_skybox', 'rs_lens_flares', 'rs_fog']) {
  const rid = [...names].find(([, p]) => p.endsWith(`skybox/${n}.rsa`))?.[0];
  if (!rid) { console.log(n, 'not found'); continue; }
  const rs = parseRsa(await store.read(rid));
  console.log(`${n} ${ridHex(rid)}: passes ${rs.passes.length} blend ${rs.blend} mode ${rs.blendMode} (src ${rs.srcFactor} dst ${rs.dstFactor}) depthWrite ${rs.depthWrite} depthTest ${rs.depthTest} cull ${rs.cull} alphaTest ${rs.alphaTest} ${rs.alphaFunc} ${rs.alphaRef.toFixed(2)} dynLight ${rs.dynamicLight} tfactor ${rs.textureFactor.toString(16)} shaders ${rs.shaders}`);
  console.log(`   inputs ${rs.inputs.map((i) => `${i.key}:${i.mapTo}/${i.index}`).join(' ')}  lighting diffuse ${rs.lighting.diffuse.map((x) => x.toFixed(2))} emissive ${rs.lighting.emissive.map((x) => x.toFixed(2))}`);
  for (const [pi, p] of rs.passes.entries()) {
    const st = p.stages.filter((s) => s.colorOp > 1).map((s) => `tex${s.textureParam} ${colorOpName(s.colorOp)}(${s.colorArg1},${s.colorArg2}) a ${colorOpName(s.alphaOp)}(${s.alphaArg1},${s.alphaArg2}) uv${s.uvSource} addr ${s.addressU}/${s.addressV}`);
    console.log(`   pass ${pi}: blend ${p.blendMode} z ${p.zMode} cull ${p.cullMode} alphaTest ${p.alphaTestMode}@${p.alphaRef} | ${st.join(' ; ')}`);
  }
}

// ---------------------------------------------------------------- texture alpha footprints (BC2 / BC3 alpha only)
function alphaOf(bytes: Uint8Array, fmt: string, w: number, h: number, lum = false): Float32Array {
  const out = new Float32Array(w * h);
  const bw = Math.ceil(w / 4), bh = Math.ceil(h / 4);
  const bs = fmt === 'bc1' ? 8 : 16;
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
    const o = (by * bw + bx) * bs;
    const a = new Float32Array(16);
    if (fmt === 'bc2') for (let i = 0; i < 16; i++) a[i] = ((bytes[o + (i >> 1)] >> ((i & 1) * 4)) & 15) / 15;
    else if (fmt === 'bc3') {
      const a0 = bytes[o], a1 = bytes[o + 1];
      const pal = [a0, a1];
      if (a0 > a1) for (let k = 1; k < 7; k++) pal.push(((7 - k) * a0 + k * a1) / 7);
      else { for (let k = 1; k < 5; k++) pal.push(((5 - k) * a0 + k * a1) / 5); pal.push(0, 255); }
      let bits = 0n;
      for (let k = 0; k < 6; k++) bits |= BigInt(bytes[o + 2 + k]) << BigInt(8 * k);
      for (let i = 0; i < 16; i++) a[i] = pal[Number((bits >> BigInt(3 * i)) & 7n)] / 255;
    } else a.fill(1);
    if (lum) { // colour block (BC1 layout, at +8 for BC2 / BC3): luminance instead of alpha
      const c = fmt === 'bc1' ? o : o + 8;
      const rgb = (v: number) => [((v >> 11) & 31) / 31, ((v >> 5) & 63) / 63, (v & 31) / 31];
      const c0 = rgb(bytes[c] | (bytes[c + 1] << 8)), c1 = rgb(bytes[c + 2] | (bytes[c + 3] << 8));
      const pal = [c0, c1, c0.map((x, k) => (2 * x + c1[k]) / 3), c0.map((x, k) => (x + 2 * c1[k]) / 3)];
      const bits = bytes[c + 4] | (bytes[c + 5] << 8) | (bytes[c + 6] << 16) | (bytes[c + 7] << 24);
      for (let i = 0; i < 16; i++) { const q = pal[(bits >>> (2 * i)) & 3]; a[i] = Math.max(q[0], q[1], q[2]); }
    }
    for (let i = 0; i < 16; i++) { const x = bx * 4 + (i & 3), y = by * 4 + (i >> 2); if (x < w && y < h) out[y * w + x] = a[i]; }
  }
  return out;
}
for (const n of ['sun_texture', 'sun_corona_texture', 'moon_texture', 'stars_texture', 'halloween_moon', 'red1_sun_texture', 'lens_flare_0', 'lens_flare_1', 'lens_flare_2']) {
  const rid = [...names].find(([, p]) => p.endsWith(`skybox/${n}.txa`))?.[0];
  if (!rid) continue;
  const t = parseTxa(await store.read(rid));
  const m = t.mips[0];
  for (const lum of [false, true]) {
  const a = alphaOf(t.data.subarray(m.offset, m.offset + m.size), t.format, m.width, m.height, lum);
  let sum = 0, cover = 0, rMax = 0, rHalf = 0;
  const cx = m.width / 2, cy = m.height / 2;
  for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++) {
    const v = a[y * m.width + x]; sum += v; if (v > 0.5) cover++;
    const r = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) / cx;
    if (v > 0.05) rMax = Math.max(rMax, r);
    if (v > 0.5) rHalf = Math.max(rHalf, r);
  }
  // radial profile
  const prof: string[] = [];
  for (let r = 0; r <= 1.0001; r += 0.1) {
    let s = 0, c = 0;
    for (let k = 0; k < 64; k++) { const th = (k / 64) * Math.PI * 2; const x = Math.floor(cx + Math.cos(th) * r * cx * 0.999), y = Math.floor(cy + Math.sin(th) * r * cy * 0.999); s += a[y * m.width + x]; c++; }
    prof.push((s / c).toFixed(2));
  }
  console.log(`${n} ${lum ? 'max(rgb)' : 'alpha'} ${t.width}x${t.height} ${t.format}: mean ${(sum / a.length).toFixed(3)} >0.5 ${(cover / a.length).toFixed(3)} radius(a>0.05) ${rMax.toFixed(2)} radius(a>0.5) ${rHalf.toFixed(2)} profile ${prof.join(' ')}`);
  }
}

// The horizon fog rim textures: alpha and brightness by row (v = 0 at the top of the image), to place the rim.
for (const n of ['fog_texture', 'fog_texture_night']) {
  const rid = [...names].find(([, p]) => p.endsWith(`skybox/${n}.txa`))?.[0];
  if (!rid) continue;
  const t = parseTxa(await store.read(rid));
  const m = t.mips[0];
  const rows = (lum: boolean) => {
    const a = alphaOf(t.data.subarray(m.offset, m.offset + m.size), t.format, m.width, m.height, lum);
    const out: string[] = [];
    for (let b = 0; b < 8; b++) {
      let s = 0, c = 0;
      for (let y = Math.floor((b * m.height) / 8); y < Math.floor(((b + 1) * m.height) / 8); y++) for (let x = 0; x < m.width; x++) { s += a[y * m.width + x]; c++; }
      out.push((s / Math.max(1, c)).toFixed(2));
    }
    return out.join(' ');
  };
  console.log(`${n} ${m.width}x${m.height} ${t.format}: alpha by row band (top->bottom) ${rows(false)} | max(rgb) ${rows(true)}`);
}

// ---------------------------------------------------------------- tsec census
const tsecRids = [...names].filter(([, p]) => p.toLowerCase().endsWith('.tsec')).map(([r]) => r).filter((r) => store.has(r));
const range = () => ({ lo: Infinity, hi: -Infinity });
const R = { sunScale: range(), moonScale: range(), flare: range(), sunAlpha: range(), moonAlpha: range(), starsAlpha: range(), sunNS: range(), moonNS: range(), dlNS: range() };
const upd = (k: keyof typeof R, v: number) => { R[k].lo = Math.min(R[k].lo, v); R[k].hi = Math.max(R[k].hi, v); };
const fmt = (x: number) => x.toFixed(2);
for (const rid of tsecRids) {
  const t: Tsec = parseTsec(await readTsec(rid));
  const day = 0;
  const row: string[] = [];
  let ext = '';
  for (let h = 0; h < 24; h += 1) {
    const s = skyAt(t, day, h / 24);
    upd('sunScale', s.sun.scale); upd('moonScale', s.moon.scale); upd('flare', s.sun.flare);
    upd('sunAlpha', s.sun.alpha); upd('moonAlpha', s.moon.alpha); upd('starsAlpha', s.stars.alpha);
    upd('sunNS', s.sun.angles[1]); upd('moonNS', s.moon.angles[1]); upd('dlNS', s.sunLightAngles[1]);
    ext += s.exteriorLights ? 'L' : '.';
  }
  for (const h of [0, 6, 12, 18]) {
    const s = skyAt(t, day, h / 24);
    row.push(`${String(h).padStart(2)}h sun ${s.sun.texture ? 'T' : '-'} a${fmt(s.sun.alpha)} s${fmt(s.sun.scale)} f${fmt(s.sun.flare)} @${s.sun.angles.map((x) => x.toFixed(0))} c(${s.sun.color.map(fmt)}) | moon ${s.moon.texture ? 'T' : '-'} a${fmt(s.moon.alpha)} s${fmt(s.moon.scale)} @${s.moon.angles.map((x) => x.toFixed(0))} | stars ${s.stars.texture ? short(s.stars.texture) : '-'} a${fmt(s.stars.alpha)} | dl @${s.sunLightAngles.map((x) => x.toFixed(0))}`);
  }
  const p = (n: string) => t.byName.get(n);
  console.log(`\n${short(rid)} days ${t.days}  ext lights by hour ${ext}  params SUN_SCALE[${p('SUN_SCALE')?.param}] MOON_SCALE[${p('MOON_SCALE')?.param}] SUN_FLARE[${p('SUN_FLARE')?.param}] keys sunScale ${p('SUN_SCALE')?.keys.length} moonEW ${p('MOON_ANGLE_EW')?.keys.length}`);
  for (const r of row) console.log('   ' + r);
}
console.log('\nranges over all files (hourly, day 0):');
for (const [k, v] of Object.entries(R)) console.log(`  ${k.padEnd(10)} ${v.lo.toFixed(3)} .. ${v.hi.toFixed(3)}`);
