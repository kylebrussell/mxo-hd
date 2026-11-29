/**
 * Read-only probe of the mission-related .uia layouts (Stage 8 lane B): prints each widget's tree position, class,
 * name, rect and text (resolved in stringtable_client). Writes nothing.
 *   npx vite-node tools/probe-mission-uia.ts [rid hex …]
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseUia, type UiaWidget } from '../src/formats/uia';
import { parseSta, STA } from '../src/ui/install/sta';

const root = process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const store = await AssetStore.open(new NodeFS(root));
const strings = parseSta(await store.read(STA.client));
const DEFAULT = [0x6a000001, 0x020000a2, 0x020000bc, 0x02000029, 0xb2001642, 0x020000a1, 0xc00000e7, 0x0200004b, 0xb2001650];
const rids = process.argv.slice(2).map((s) => parseInt(s, 16)).filter(Boolean);
for (const rid of rids.length ? rids : DEFAULT) {
  const l = parseUia(await store.read(rid));
  console.log(`\n== ${rid.toString(16)} ${l.width}x${l.height}, ${l.widgets.length} widgets`);
  const walk = (w: UiaWidget, d: number) => {
    const t = w.textId && w.textId !== 0x01000003 ? JSON.stringify((strings.get(w.textId) ?? '?' + w.textId.toString(16)).slice(0, 60)) : '';
    console.log(`${'  '.repeat(d)}${w.className} ${w.name} [${w.x},${w.y} ${w.w}x${w.h}] ${w.action !== 'NoOp' ? w.action : ''} ${t} imgs=${w.images.length} snap=${w.snapTL}/${w.snapBR}`);
    for (const c of w.children) walk(c, d + 1);
  };
  for (const r of l.roots) walk(r, 0);
}
