/**
 * The at-rest special motions (mxo-hd PR 1200, StealthShieldAbilities.PlayThrow): for each built-in action byte the
 * server can name in the record (src/net/combat.ts SPECIAL_MOTIONS), the Aggro clip it plays, the clip's duration and
 * its `.ana` events (effects and sounds by name). Reads the install; prints only; writes nothing.
 *   npx vite-node tools/probe-throws.ts [MxO folder]
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseAna } from '../src/formats/ana';
import { parseAnimTable, resolveClip } from '../src/formats/animtbl';
import { ANIMATIONS_TBL_RID } from '../src/combat';
import { SPECIAL_MOTIONS, specialMotionClip } from '../src/net/combat';

const root = process.argv[2] ?? process.env.MXO_INSTALL ?? '';
const store = await AssetStore.open(new NodeFS(root));
const table = parseAnimTable(await store.read(ANIMATIONS_TBL_RID));
for (const [action, name] of Object.entries(SPECIAL_MOTIONS)) {
  const clip = specialMotionClip(Number(action));
  const rid = clip ? resolveClip(table, clip, []) : undefined;
  if (rid === undefined || !store.has(rid)) { console.log(`0x${Number(action).toString(16)} ${name}: ${clip} not found`); continue; }
  const a = parseAna(await store.read(rid));
  console.log(`0x${Number(action).toString(16)} ${name}: ${clip} rid ${rid.toString(16)} ${a.duration.toFixed(3)} s`);
  for (const e of a.events) console.log(`    ${e.time.toFixed(3)} ${e.text}`);
}
