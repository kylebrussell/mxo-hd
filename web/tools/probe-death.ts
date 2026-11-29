/**
 * Death clips and the NPC death-pose bytes: lists animations.tbl names that look like deaths, and what the u16s of
 * the NPC death block (`01 0100 2b00 2500`, docs/STAGE6.md) would name if they were animations.tbl ids.
 * Prints names only; writes nothing.   npx vite-node tools/probe-death.ts [MxO folder]
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseAnimationTable } from '../src/formats/ilb';
import { ANIMATIONS_TBL_RID } from '../src/combat';

const store = await AssetStore.open(new NodeFS(process.argv[2] ?? process.env.MXO_INSTALL ?? ''));
const t = parseAnimationTable(await store.read(ANIMATIONS_TBL_RID));
const names = [...t.names.entries()];
console.log(`${names.length} names`);
for (const id of [0x01, 0x2b, 0x25, 0x0d, 0x7fd, 0x100, 0x2b00, 0x2500]) console.log(`id ${id} (0x${id.toString(16)}): ${t.names.get(id) ?? '-'}`);
const death = names.filter(([, n]) => /death|dead|die_|_die|dying|knockout|ko_/i.test(n));
console.log(`\n${death.length} death-like names:`);
for (const [id, n] of death.slice(0, 200)) console.log(`  ${id} ${n}`);
const prone = names.filter(([, n]) => /^(prone|dead|ko|knocked|lie|lying|faceup|facedown)|prone_?(idle|loop)|_faceup$|_facedown$/i.test(n));
console.log(`\n${prone.length} prone/lying names:`);
for (const [id, n] of prone.slice(0, 80)) console.log(`  ${id} ${n}`);
