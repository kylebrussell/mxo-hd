/**
 * The client's buff-bar layout (BuffsHud.uia, rid 0x60000029): every widget with its rect and absolute position, so
 * the combat buff bar (src/ui/combat.ts) can sit where the client puts it. Prints names and numbers only.
 *   npx vite-node tools/probe-buffshud.ts [MxO folder]
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseUia, walkUia } from '../src/formats/uia';

const store = await AssetStore.open(new NodeFS(process.argv[2] ?? process.env.MXO_INSTALL ?? ''));
const l = parseUia(await store.read(0x60000029));
console.log(`BuffsHud.uia ${l.width}x${l.height}, ${l.widgets.length} widgets`);
for (const w of walkUia(l.roots)) {
  let x = 0, y = 0, d = 0;
  for (let p: typeof w | undefined = w; p; p = p.parent) { x += p.x; y += p.y; d++; }
  console.log(`${'  '.repeat(d - 1)}${w.name} [${w.className}] rect ${w.x},${w.y} ${w.w}x${w.h} abs ${x},${y} images ${w.images.length}`);
}
