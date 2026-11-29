/**
 * Read-only: where bump maps, detail textures and the bump-env (lake water) styles are used, by world, for exterior
 * (.sid prefab and prop tokens) and interior (.sidi room tokens) material uses. Prints statistics only; writes nothing.
 *   npx vite-node tools/probe-surface.ts [MxO folder] [worlds=slums,downtown,international,...] [maxSectors]
 * A style is
 *   bump      when a stage samples the material's BUMP texture (or op dotProduct3 / bumpEnvMap),
 *   detail    when a stage combines with addSigned (op 10, the detail-texture op) or samples DECL / DCL2,
 *   bumpEnv   when a pass sets useBumpEnvMap.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { mergeMaterialLibraries } from '../src/formats/mla';
import { parseMetr, WORLDS } from '../src/formats/metr';
import { parseSid } from '../src/formats/sid';
import { parseInteriorInstances } from '../src/formats/sidi';
import { ridHex } from '../src/formats/rezmap';
import { activeStages, colorOpName, parseRsa, type RenderStyle } from '../src/formats/rsa';
import { materialFromRenderStyle } from '../src/render/material';

const root = (process.argv[2] || undefined) ?? process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const worlds = (process.argv[3] ?? Object.keys(WORLDS).join(',')).split(',').filter(Boolean);
const maxSectors = Number(process.argv[4] ?? 1e9);
const store = await AssetStore.open(new NodeFS(root));
const names = new Map<number, string>();
try {
  for (const line of (await readFile(join(root, 'rezmap.lta'), 'latin1')).split(/\r?\n/)) {
    const m = /^([0-9A-Fa-f]{8}) [0-9A-Fa-f]{8} "([^"]+)"/.exec(line);
    if (m) names.set(parseInt(m[1], 16), m[2].replace(/^resource\//i, ''));
  }
} catch { /* names optional */ }
const mats = mergeMaterialLibraries(await store.readMaterialLibraries());
const styles = new Map<number, RenderStyle | null>();
const style = async (rid: number) => {
  if (!styles.has(rid)) { try { styles.set(rid, store.has(rid) ? parseRsa(await store.read(rid)) : null); } catch { styles.set(rid, null); } }
  return styles.get(rid)!;
};

function features(rs: RenderStyle) {
  const f = new Set<string>();
  const m = materialFromRenderStyle(rs);
  for (const p of rs.passes) {
    if (p.bumpEnvMap) f.add('bumpEnv');
    for (const s of activeStages(p)) {
      if (s.source === 'BUMP' || s.colorOp === 11 || s.colorOp === 12) f.add('bump');
      if (s.colorOp === 10) f.add('detail(addSigned)');
      if (s.source === 'DECL' || s.source === 'DCL2') f.add('decal:' + s.source);
    }
  }
  if (m.bump) f.add('desc.bump');
  if (rs.shaders) f.add('shaders');
  return f;
}

const inc = (m: Map<string, number>, k: string, w = 1) => m.set(k, (m.get(k) ?? 0) + w);
const show = (m: Map<string, number>) => Object.fromEntries([...m].sort((a, b) => b[1] - a[1]));

for (const w of worlds) {
  const path = WORLDS[w];
  if (!path) continue;
  let sectors;
  try { sectors = parseMetr(await store.readPath(path)).slice(0, maxSectors); } catch (e) { console.log(w, 'no metr', (e as Error).message); continue; }
  const ext = new Map<string, number>(), int = new Map<string, number>();
  for (const s of sectors) {
    if (s.sid && store.has(s.sid)) {
      try {
        const st = parseSid(await store.read(s.sid));
        for (const p of st.prefabs) {
          for (const t of p.tokens) if (t) inc(ext, t);
          for (const pi of p.props) for (const t of pi.tokens) if (t) inc(ext, t);
        }
        for (const pi of st.props) for (const t of pi.tokens) if (t) inc(ext, t);
      } catch { /* skip */ }
    }
    if (s.sidi && store.has(s.sidi)) {
      try {
        for (const ii of parseInteriorInstances(await store.read(s.sidi))) {
          for (const r of ii.rooms) for (const t of r.tokens) if (t) inc(int, t);
          for (const pi of ii.props) for (const t of pi.tokens) if (t) inc(int, t);
        }
      } catch { /* skip */ }
    }
  }
  for (const [label, uses] of [['exterior', ext], ['interior', int]] as const) {
    const feat = new Map<string, number>(), byStyle = new Map<string, number>(), mats2 = new Map<string, number>();
    let total = 0;
    for (const [tok, n] of uses) {
      total += n;
      const m = mats.get(tok);
      if (!m) continue;
      const rs = await style(m.renderStyle);
      if (!rs) continue;
      const f = features(rs);
      for (const k of f) if (k !== 'shaders') inc(feat, k, n);
      if ([...f].some((k) => k !== 'shaders')) {
        inc(byStyle, `${ridHex(m.renderStyle)} ${names.get(m.renderStyle) ?? '?'} [${[...f].join(' ')}] ops ${rs.passes.map((p) => activeStages(p).map((s) => `${s.source ?? '-'}:${colorOpName(s.colorOp)}:${s.texGen}${s.uvSet ? '/uv' + s.uvSet : ''}`).join(',')).join(' | ')}`, n);
        if (mats2.size < 400) inc(mats2, `${tok} base ${ridHex(m.base)} bump ${ridHex(m.bump)} params ${Object.entries(m.params).map(([k, v]) => k + '=' + ridHex(v)).join(' ')}`, n);
      }
    }
    console.log(`\n== ${w} ${label}: ${total} token uses (${uses.size} distinct), ${sectors.length} sectors`);
    console.log('  features', JSON.stringify(show(feat)));
    for (const [k, v] of [...byStyle].sort((a, b) => b[1] - a[1]).slice(0, 12)) console.log(`  ${String(v).padStart(6)}  ${k}`);
    for (const [k, v] of [...mats2].sort((a, b) => b[1] - a[1]).slice(0, 6)) console.log(`     mat ${String(v).padStart(5)}  ${k}`);
  }
}
