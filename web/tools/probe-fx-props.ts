/**
 * Read-only census of the non-reference properties of the visual FX key types (Sprite, PSys, Auto_Move,
 * Anim_Sprite, FX_Spawner, plus PolyTrail / Massive_Sprite / Lightning_Arc for comparison) in fx_packed.fxb.
 * Prints statistics only (per property: kind census, byte lengths, value ranges of constants and keyed tracks,
 * correlation with effect names); writes nothing.
 *   npx vite-node tools/probe-fx-props.ts [MxO folder] [type ids, e.g. 2,1,8]
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { FX_KEY_TYPES, FX_PACKED_RID, FxEffect, FxKey, FxProp, fxRecordBytes, fxReferences, parseFxPack, parseFxRecord, splitFxName } from '../src/formats/fxb';
import { ridHex } from '../src/formats/rezmap';
import { FxSimulation, autoMoveOffset, blendFromRenderStyle, buildPlan, decodeEmitter, entryList, evalVec } from '../src/render/fx';

const root = (process.argv[2] || undefined) ?? process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const only = process.argv[3] ? process.argv[3].split(',').map(Number) : [2, 1, 8, 11, 6, 3, 20];

const inc = <K>(m: Map<K, number>, k: K, n = 1) => m.set(k, (m.get(k) ?? 0) + n);
const top = <K>(m: Map<K, number>, n = 6) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${String(k)}×${v}`).join(' ');
const fmt = (x: number) => (Number.isInteger(x) && Math.abs(x) < 1e6 ? String(x) : Math.abs(x) >= 1e5 || (Math.abs(x) < 1e-3 && x !== 0) ? x.toExponential(2) : x.toFixed(3));

const fs = new NodeFS(root);
const store = await AssetStore.open(fs);
const bytes = await store.read(FX_PACKED_RID);
const pack = parseFxPack(bytes);
const effects: FxEffect[] = [];
for (const id of pack.records.keys()) {
  try { effects.push(parseFxRecord(fxRecordBytes(pack, bytes, id)!, id, pack.names.get(id))); } catch { /* counted by probe-fx */ }
}
console.log(`${effects.length} effects`);

/** Running stats over float components. */
class Comp {
  n = 0; min = Infinity; max = -Infinity; sum = 0; vals = new Map<string, number>(); ints = 0; nan = 0;
  add(v: number) {
    if (!Number.isFinite(v)) { this.nan++; return; }
    this.n++; this.min = Math.min(this.min, v); this.max = Math.max(this.max, v); this.sum += v;
    inc(this.vals, fmt(v));
  }
  toString() { return this.n ? `[${fmt(this.min)}..${fmt(this.max)}] mean ${fmt(this.sum / this.n)} top ${top(this.vals, 4)}${this.nan ? ` nan×${this.nan}` : ''}` : '-'; }
}

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const floats = (b: Uint8Array, at = 0, n = (b.length - at) >> 2) => { const v = view(b); const o: number[] = []; for (let i = 0; i < n; i++) o.push(v.getFloat32(at + 4 * i, true)); return o; };
const u32s = (b: Uint8Array) => { const v = view(b); const o: number[] = []; for (let i = 0; i + 4 <= b.length; i += 4) o.push(v.getUint32(i, true)); return o; };
const looksFloat = (u: number) => { const e = (u >>> 23) & 0xff; return u === 0 || (e > 100 && e < 160); };

interface PropStat {
  kinds: Map<number, number>; lens: Map<number, number>;
  /** kind 1, per float component (only when every u32 looks like a float). */
  constComps: Comp[]; constU32: Map<string, number>; floaty: number; inty: number;
  /** keyed tracks: key counts, value widths, value components. */
  nKeys: Map<number, number>; width: Map<number, number>; keyComps: Comp[]; firstT: Comp; lastT: Comp;
  /** constant 4-byte float per name tag, to correlate. */
  byTag: Map<string, Comp>;
  hexSamples: Map<string, number>;
}
const newStat = (): PropStat => ({
  kinds: new Map(), lens: new Map(), constComps: [], constU32: new Map(), floaty: 0, inty: 0,
  nKeys: new Map(), width: new Map(), keyComps: [], firstT: new Comp(), lastT: new Comp(), byTag: new Map(), hexSamples: new Map(),
});

const TAGS = ['_hit_', '_power', 'glow', 'spark', 'blood', 'trail', 'smoke', 'muzzle', 'impact', 'level_up', 'flash', 'dust', 'fire'];
const tagsOf = (name: string) => TAGS.filter((t) => name.toLowerCase().includes(t));
const hex = (b: Uint8Array, n = 24) => [...b.subarray(0, n)].map((x) => x.toString(16).padStart(2, '0')).join('');

function addProp(s: PropStat, p: FxProp, name: string) {
  inc(s.kinds, p.kind); inc(s.lens, p.bytes.length);
  if (p.kind === 1) {
    const us = u32s(p.bytes);
    if (p.bytes.length % 4 === 0 && us.length && us.every(looksFloat)) {
      s.floaty++;
      floats(p.bytes).forEach((v, i) => { (s.constComps[i] ??= new Comp()).add(v); });
      if (p.bytes.length === 4) for (const t of tagsOf(name)) { let c = s.byTag.get(t); if (!c) s.byTag.set(t, c = new Comp()); c.add(floats(p.bytes)[0]); }
    } else {
      s.inty++;
      if (p.bytes.length === 4) inc(s.constU32, '0x' + us[0].toString(16));
      else inc(s.hexSamples, `${p.bytes.length}:${hex(p.bytes)}`);
    }
  } else if (p.kind === 2 || p.kind === 3) {
    const v = view(p.bytes);
    const n = v.getUint16(0, true);
    inc(s.nKeys, n);
    if (!n) return;
    const per = (p.bytes.length - 2) / n;
    inc(s.width, per - 4);
    if (!Number.isInteger(per)) return;
    for (let i = 0; i < n; i++) {
      const at = 2 + per * i;
      const t = v.getFloat32(at, true);
      if (i === 0) s.firstT.add(t);
      if (i === n - 1) s.lastT.add(t);
      floats(p.bytes, at + 4, (per - 4) >> 2).forEach((x, j) => (s.keyComps[j] ??= new Comp()).add(x));
    }
  } else inc(s.hexSamples, `k${p.kind}:${p.bytes.length}:${hex(p.bytes, 32)}`);
}

for (const type of only) {
  const keys: { k: FxKey; fx: FxEffect }[] = [];
  for (const fx of effects) for (const k of fx.keys) if (k.type === type) keys.push({ k, fx });
  if (!keys.length) continue;
  const nProps = keys[0].k.props.length;
  const stats = Array.from({ length: nProps }, newStat);
  const lenNorm = new Comp(), dur = new Comp();
  for (const { k, fx } of keys) {
    const name = fx.name ? splitFxName(fx.name).name : '';
    k.props.forEach((p, i) => addProp(stats[i], p, name));
    lenNorm.add(k.end - k.start); dur.add(fx.duration);
  }
  console.log(`\n================ type ${type} ${FX_KEY_TYPES[type]}: ${keys.length} keys, ${nProps} props; key seconds ${lenNorm}`);
  stats.forEach((s, i) => {
    console.log(`p${i}: kinds ${top(s.kinds)} | bytes ${top(s.lens)}${s.floaty || s.inty ? ` | float-like ${s.floaty} other ${s.inty}` : ''}`);
    s.constComps.forEach((c, j) => console.log(`    const[${j}] ${c}`));
    if (s.constU32.size) console.log(`    u32 ${top(s.constU32, 8)} (${s.constU32.size} distinct)`);
    if (s.nKeys.size) {
      console.log(`    keyed: n ${top(s.nKeys)} | value bytes ${top(s.width)} | first t ${s.firstT} | last t ${s.lastT}`);
      s.keyComps.forEach((c, j) => console.log(`    key[${j}] ${c}`));
    }
    if (s.hexSamples.size) console.log(`    raw ${top(s.hexSamples, 4)} (${s.hexSamples.size} distinct)`);
    if (s.byTag.size) console.log(`    by name: ${[...s.byTag].map(([t, c]) => `${t} mean ${fmt(c.sum / c.n)} n${c.n}`).join('; ')}`);
  });
}

// ------------------------------------------------------------------ links and auto-move
{
  const pairs = new Map<string, number>();
  let selfLinks = 0;
  for (const fx of effects) for (const l of fx.links) {
    const a = fx.keys.find((k) => k.index === l.a), b = fx.keys.find((k) => k.index === l.b);
    if (l.a === l.b) selfLinks++;
    inc(pairs, `${a?.typeName ?? '?'}<-${b?.typeName ?? '?'} c=${l.c}`);
  }
  console.log('\nlinks a<-b', top(pairs, 12), 'self', selfLinks);
}

// ------------------------------------------------------------------ render styles
{
  const rsa = new Map<number, number>();
  const rsaByType = new Map<string, number>();
  for (const fx of effects) for (const r of fxReferences(fx)) if (r.kind === 'renderStyle') {
    inc(rsa, r.id);
    inc(rsaByType, `${ridHex(r.id)}:${fx.keys.find((k) => k.index === r.key)?.typeName}`);
  }
  console.log('\nrender styles (rid × uses):');
  for (const [id, n] of [...rsa].sort((a, b) => b[1] - a[1])) {
    const rec = store.rez.get(id);
    let info = '';
    try {
      const b = await store.read(id);
      const strs = (String.fromCharCode(...b).match(/[\x20-\x7e]{4,}/g) ?? []).slice(0, 6).join(' | ');
      const mode = view(b).getUint32(b.length - 49, true);
      info = `${b.length} B blend word (len-49) ${mode} -> ${blendFromRenderStyle(b) ?? '?'} | ${strs}`;
    } catch (e) { info = (e as Error).message; }
    console.log(`  ${ridHex(id)} ×${n} ${rec?.path ?? rec?.pack ?? ''} ${info}`);
  }
  console.log('  by type', top(rsaByType, 40));
}

// ------------------------------------------------------------------ textures: format census
{
  const fmts = new Map<string, number>();
  const seen = new Set<number>();
  for (const fx of effects) for (const r of fxReferences(fx)) if (r.kind === 'texture' && !seen.has(r.id)) {
    seen.add(r.id);
    if (!store.has(r.id)) { inc(fmts, 'missing'); continue; }
    try {
      const b = await store.read(r.id);
      const v = view(b);
      inc(fmts, `fmt${v.getUint32(0x1c, true)} ${v.getUint16(0x20, true)}x${v.getUint16(0x22, true)}`);
    } catch { inc(fmts, 'unreadable'); }
  }
  console.log('\nfx textures', seen.size, top(fmts, 20));
}

// ------------------------------------------------------------------ sub-tables: Auto_Move motions, emitters, modifiers
{
  const motions = new Map<string, number>(), emitters = new Map<string, number>(), mods = new Map<string, number>();
  const grid: string[] = [];
  for (const fx of effects) {
    const name = fx.name ? splitFxName(fx.name).name : '';
    for (const k of fx.keys) {
      if (k.type === 8) {
        const list = entryList(k.props[1], { 0: 2, 1: 3, 2: 1 });
        inc(motions, list.length ? list.map((e) => `m${e.type}`).join('+') : 'undecoded');
        const off = autoMoveOffset(k);
        if (off && /^fx_handcombat_hit_[hml][fblr]_power$/i.test(name)) grid.push(`${name.slice(18, 20)} ${evalVec(off, 0).map((x) => x.toFixed(0)).join(',')}`);
      }
      if (k.type === 1) {
        const e = decodeEmitter(k.props[11]);
        inc(emitters, e ? `t${e.type}${e.interval ? '' : ' no-interval'}${e.life ? '' : ' no-life'}` : 'undecoded');
        for (const m of entryList(k.props[12], { 0: 1, 1: 1 })) inc(mods, `mod${m.type}/${m.props.length}`);
      }
    }
  }
  console.log('\nAuto_Move motion entries', top(motions, 12));
  console.log('Auto_Move offsets of fx_handcombat_Hit_<height><side>_power (x right, y up, z forward):', grid.sort().join(' | '));
  console.log('PSys emitters', top(emitters, 20));
  console.log('PSys modifiers', top(mods, 12));
}

// ------------------------------------------------------------------ whole-install simulation run (CPU only)
{
  const byId = new Map(effects.map((e) => [e.id, e]));
  let seed = 1;
  const sim = new FxSimulation({ effect: (id) => byId.get(id >>> 0) }, { random: () => ((seed = (seed * 16807) % 2147483647) / 2147483647), maxInstances: 4096, maxParticles: 1e6 });
  let visual = 0, played = 0, quads = 0, skipped = 0, maxQuads = 0, errors = 0;
  for (const fx of effects) {
    skipped += buildPlan(fx).skipped;
    if (!sim.isVisual(fx.id)) continue;
    visual++;
    try {
      const h = sim.play(fx.id, { position: [0, 95, 0] });
      if (h === undefined) continue;
      played++;
      for (let t = 0; t < 2; t += 0.1) { sim.update(0.1); const n = sim.collect().length; quads += n; maxQuads = Math.max(maxQuads, n); }
      sim.stopAll();
      for (let t = 0; t < 30 && sim.active; t += 1) sim.update(0.25);
    } catch (e) { errors++; if (errors < 4) console.log('sim error', ridHex(fx.id), (e as Error).message); }
  }
  console.log(`\nsimulation: ${visual} of ${effects.length} effects draw something, ${played} played 2 s, ${errors} errors, quads per 0.1 s step mean ${(quads / Math.max(1, played * 20)).toFixed(1)} max ${maxQuads}; keys skipped (no texture / emitter) ${skipped}`);
}
