/**
 * Read-only check of the HUD's install readers (GOB names/icons, string tables, atlas maps) against a local install.
 * Prints statistics and a few lookups; writes nothing.
 *   npx vite-node tools/probe-hud.ts [MxO folder] [ability ids…]
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { Gob, GOB_PACK, abilityKey } from '../src/ui/install/gob';
import { parseSta, STA, CHAT_STRINGS } from '../src/ui/install/sta';
import { parseAtlas, ATLAS_ROOT } from '../src/ui/install/atlas';
import { parseTxa } from '../src/formats/txa';
import { txaToRgba } from '../src/ui/install/pixels';

const root = (process.argv[2] || undefined) ?? process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const ids = process.argv.slice(3).map(Number).filter(Boolean);
const fs = new NodeFS(root);
const store = await AssetStore.open(fs);

let t = performance.now();
const strings = parseSta(await store.read(STA.client));
console.log(`stringtable_client: ${strings.size} strings (${(performance.now() - t).toFixed(0)} ms)`);
console.log('chat channel names:', Object.entries(CHAT_STRINGS).map(([k, id]) => `${k}=${strings.get(id)}`).join(', '));

t = performance.now();
const gob = await Gob.open(await fs.open(GOB_PACK));
const withInfo = gob.tables.filter((f) => f.info >= 0).length;
console.log(`gob: ${gob.index.size} records, ${gob.tables.length} tables (${withInfo} with Info/InfoID) in ${(performance.now() - t).toFixed(0)} ms`);

let abilities = 0, named = 0, iconed = 0, iconOk = 0;
for (const key of gob.index.keys()) {
  if (!(key & 0x80000000)) continue;
  abilities++;
  const r = (await gob.record(key))!;
  if (r.infoId && strings.has(r.infoId)) named++;
  if (r.iconId && store.has(r.iconId)) {
    iconed++;
    if (iconOk < 20) { const px = txaToRgba(parseTxa(await store.read(r.iconId))); if (px.width === 32) iconOk++; }
  }
}
console.log(`ability templates: ${abilities}, named ${named}, with an icon in rezmap ${iconed} (decoded ${iconOk} sample icons)`);
for (const id of ids.length ? ids : [215, 44, 537, 2]) {
  const r = await gob.record(abilityKey(id));
  console.log(`  ability ${id}: ${r?.name} -> "${r?.infoId ? strings.get(r.infoId) : '?'}" icon ${r?.iconId?.toString(16)} ${r?.iconId && store.has(r.iconId) ? store.record(r.iconId).pack : ''}`);
}
let items = 0, itemNamed = 0;
for (const key of [...gob.index.keys()].filter((k) => !(k & 0x80000000)).slice(0, 2000)) {
  items++;
  const r = (await gob.record(key))!;
  if (r.infoId && strings.has(r.infoId)) itemNamed++;
}
console.log(`first 2000 goids: ${itemNamed} named`);

const atlas = parseAtlas(new TextDecoder().decode(await store.readPath('resource/interface/GUI/XML/atlas.xml')));
const districts = atlas.filter((p) => p.parent === ATLAS_ROOT);
console.log(`atlas: ${atlas.length} pages, districts: ${districts.map((d) => `${strings.get(d.header)} (${d.imageId.toString(16)}, ${store.has(d.imageId) ? 'in rezmap' : 'missing'})`).join(', ')}`);
for (const d of districts.slice(0, 1)) {
  const tx = parseTxa(await store.read(d.imageId));
  const px = txaToRgba(tx);
  let sum = 0; for (let i = 0; i < px.rgba.length; i += 4) sum += px.rgba[i];
  console.log(`  ${strings.get(d.header)}: ${tx.format} ${tx.width}x${tx.height}, mean red ${(sum / (px.rgba.length / 4)).toFixed(1)}`);
}
