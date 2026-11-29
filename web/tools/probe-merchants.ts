/**
 * Read-only probe: the designer statics (.sidgo) of every sector, and the merchant NPCs among them (mxo-hd PR 1184's
 * vendor ids are `sector << 20 | index` of these statics). Prints only; writes nothing.
 *   npx vite-node tools/probe-merchants.ts [world ...]     (default: slums downtown international)
 * For each world: sectors with a .sidgo, how many parse to the end, the statics they hold, and every static whose GO
 * has a Vendor component (Vendor/VendorWelcomeAnimID), with its model, idle list, display string and position.
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseMetr, WORLDS } from '../src/formats/metr';
import { ObjectCatalog, parseDesignerStatics, sectorStatics } from '../src/world/objects';
import { Gob, GOB_PACK } from '../src/ui/install/gob';
import { parseSta, STA } from '../src/ui/install/sta';

const root = process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const store = await AssetStore.open(new NodeFS(root));
const strings = parseSta(await store.read(STA.client));
const gob = await Gob.open(await store.fs.open(GOB_PACK));
const catalog = await ObjectCatalog.open(store);
const worlds = process.argv.slice(2).length ? process.argv.slice(2) : ['slums', 'downtown', 'international'];
const rd = async (rid: number) => (rid && store.has(rid) ? store.read(rid) : null);

for (const world of worlds) {
  const path = (WORLDS as Record<string, string>)[world];
  if (!path) { console.log(world, ': unknown world'); continue; }
  const sectors = parseMetr(await store.readPath(path));
  let files = 0, ok = 0, statics = 0, vendors = 0;
  const failures: string[] = [];
  for (const s of sectors) {
    const b = await rd(s.sidg);
    if (!b) continue;
    files++;
    let list;
    try { list = parseDesignerStatics(b); ok++; } catch (e) { failures.push(`${s.index}: ${(e as Error).message}`); continue; }
    statics += list.length;
    if (!list.length) continue;
    const placed = sectorStatics(s, null, null, b);
    for (const o of placed) {
      const look = await catalog.look(o.goid);
      if (!look?.welcome) continue;
      vendors++;
      const r = await gob.record(o.goid);
      const label = (strings.get(r?.moreInfoId ?? 0) ?? strings.get(r?.infoId ?? 0) ?? '').replace(/\r?\n/g, ' ');
      console.log(`  ${world} 0x${o.mxoId.toString(16).padStart(8, '0')} GO ${o.goid} ${look.name} "${label}" model ${look.model.toString(16)} idle ${look.anims[0].toString(16)} loop ${(look.loopList ?? 0).toString(16)} at ${o.pos.map((v) => v.toFixed(0)).join(', ')} yaw ${o.yaw.toFixed(2)}`);
    }
  }
  console.log(`${world}: ${sectors.length} sectors, ${files} .sidgo, ${ok} parse to the end, ${statics} designer statics, ${vendors} with a Vendor component`);
  for (const f of failures.slice(0, 10)) console.log('  failed', f);
}
