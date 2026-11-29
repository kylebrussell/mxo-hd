/**
 * Read-only: the game-object statics around a point (src/world/objects.ts sectorStatics) by goid, with each goid's
 * gob look (name, Model/DescriptionID and its file type, clips), and how many are drawable as props
 * (src/world/props.ts propKind). Prints only; writes nothing.
 *   npx vite-node tools/probe-props.ts [MxO folder] [world] [x z radius]
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseMetr, WORLDS } from '../src/formats/metr';
import { ObjectCatalog, sectorStatics, type StaticObject } from '../src/world/objects';
import { propKind } from '../src/world/props';

const root = (process.argv[2] || undefined) ?? process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const world = process.argv[3] ?? 'slums';
const [cx, cz, radius] = (process.argv.slice(4).length ? process.argv.slice(4) : ['17020', '2693', '6000']).map(Number);
const store = await AssetStore.open(new NodeFS(root));
const sectors = parseMetr(await store.readPath(WORLDS[world]));
const lta = new Map<number, string>();
for (const l of readFileSync(join(root, 'rezmap.lta'), 'latin1').split('\n')) {
  const m = /^([0-9A-F]{8}) \S+ "([^"]+)"/i.exec(l);
  if (m) lta.set(parseInt(m[1], 16), m[2].replace(/^resource\//i, ''));
}
const all: StaticObject[] = [];
let nSectors = 0;
for (const s of sectors) {
  if (Math.max(s.min[0] - cx, 0, cx - s.max[0]) ** 2 + Math.max(s.min[2] - cz, 0, cz - s.max[2]) ** 2 > radius ** 2) continue;
  nSectors++;
  const read = async (rid: number) => (rid && store.has(rid) ? store.read(rid) : null);
  all.push(...sectorStatics(s, await read(s.sid), await read(s.sidi)));
}
const byGoid = new Map<number, StaticObject[]>();
for (const o of all) { const l = byGoid.get(o.goid) ?? []; l.push(o); byGoid.set(o.goid, l); }
const cat = await ObjectCatalog.open(store);
const kinds = new Map<string, number>(), ext = new Map<string, number>();
const rows: string[] = [];
for (const [g, list] of [...byGoid].sort((a, b) => b[1].length - a[1].length)) {
  const look = await cat.look(g);
  const file = look?.model ? lta.get(look.model) ?? `rid ${look.model.toString(16)}${store.has(look.model) ? '' : ' (missing)'}` : '-';
  const k = propKind(list[0], look);
  kinds.set(k, (kinds.get(k) ?? 0) + list.length);
  const e = look?.model ? (file.match(/\.(\w+)$/)?.[1] ?? '?') : 'none';
  ext.set(e, (ext.get(e) ?? 0) + list.length);
  const near = list.filter((o) => Math.hypot(o.pos[0] - cx, o.pos[2] - cz) < 1500).length;
  rows.push(`${String(list.length).padStart(5)} (${String(near).padStart(3)} <1500) goid ${String(g).padStart(5)} ${k.padEnd(7)} ${look?.name ?? '?'} | ${file} | anims ${look?.anims.filter(Boolean).length ?? 0} | half ${look?.halfExtents?.map((v) => v.toFixed(0)).join(',') ?? '-'}`);
}
console.log(`${world} around ${cx},${cz} r ${radius}: ${nSectors} sectors, ${all.length} statics, ${byGoid.size} goids`);
console.log('by kind', JSON.stringify(Object.fromEntries(kinds)), 'by model file type', JSON.stringify(Object.fromEntries(ext)));
for (const r of rows.slice(0, Number(process.env.ROWS ?? 60))) console.log(r);

// Tilt: statics whose orientation is not a pure turn about +Y (the props layer draws by yaw only).
const tilt = all.filter((o) => Math.hypot(o.quat[0], o.quat[2]) > 0.02 && !o.door);
console.log(`tilted (non-yaw) statics: ${tilt.length} of ${all.length}`, [...new Set(tilt.map((o) => o.goid))].slice(0, 12).join(','));

// Model check for every prop goid: what the layer would load (.prop -> one-bone model, else .moa), bounds, standing.
if (process.env.MODELS !== '0') {
  const { parseProp } = await import('../src/formats/mesh');
  const { CharacterLibrary } = await import('../src/character/library');
  const { propCharacterModel, standsOnGround } = await import('../src/world/props');
  const lib = new CharacterLibrary(store);
  for (const [g, list] of byGoid) {
    const look = await cat.look(g);
    if (propKind(list[0], look) !== 'prop') continue;
    try {
      const bytes = await store.read(look!.model);
      let prop = null;
      try { prop = await parseProp(bytes); } catch { /* moa */ }
      const m = prop ? propCharacterModel(look!.name, prop, new Map()) : await lib.loadMoa(look!.model);
      console.log(`  goid ${g} ${look!.name}: ${prop ? 'prop' : 'moa'} ${m.pieces.length} pieces, ${m.rig.bones.length} bones, y ${m.min[1].toFixed(0)}..${m.max[1].toFixed(0)} ground ${standsOnGround(m)}${prop ? ` textures ${prop.textures.length}` : ''}`);
    } catch (e) { console.log(`  goid ${g} ${look?.name}: FAIL ${(e as Error).message}`); }
  }
}

// The server's table (mxo-hd data/staticObjects_<world>*.csv, read-only): its y against the record's, per prop goid
// (doors stand 145 above their record: the model's half height). Tells whether a model is centred on its record.
if (process.env.MXO_HD !== '0') {
  const { readdirSync } = await import('node:fs');
  const hd = process.env.MXO_HD ?? 'C:/Users/russe/Developer/mxo-hd';
  const METR: Record<string, string> = { slums: '1', downtown: '2', international: '3' };
  const le = (h: string) => parseInt(h.match(/../g)!.reverse().join(''), 16) >>> 0;
  const csv = new Map<number, number[]>();
  try {
    for (const f of readdirSync(join(hd, 'data')).filter((n) => n.startsWith(`staticObjects_${world === 'downtown' ? 'dt' : world}`))) {
      for (const l of readFileSync(join(hd, 'data', f), 'utf8').split('\n').slice(1)) {
        const c = l.split(',');
        if (c.length >= 10 && c[0] === METR[world]) csv.set(le(c[2]), [+c[6], +c[7], +c[8]]);
      }
    }
  } catch (e) { console.log('no server table:', (e as Error).message); }
  const dy = new Map<number, Map<number, number>>();
  for (const o of all) {
    const p = csv.get(o.mxoId);
    if (!p || Math.hypot(p[0] - o.pos[0], p[2] - o.pos[2]) > 2) continue;
    const m = dy.get(o.goid) ?? new Map<number, number>();
    const d = Math.round(p[1] - o.pos[1]);
    m.set(d, (m.get(d) ?? 0) + 1); dy.set(o.goid, m);
  }
  console.log(`server table: ${csv.size} rows; y(server) - y(record) per goid:`);
  for (const [g, m] of dy) {
    const look = await cat.look(g);
    if (propKind({ door: false, goid: g }, look) !== 'prop') continue;
    console.log(`  goid ${g} ${look?.name}: ${JSON.stringify(Object.fromEntries([...m].sort((a, b) => b[1] - a[1]).slice(0, 4)))} half ${look?.halfExtents?.map((v) => v.toFixed(0)).join(',')}`);
  }
}
