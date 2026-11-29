/**
 * The sneak openers' ILDB moves ("Sneak Attacks" group: 19590 Punt … 19616): each move's tracks, clip names, times,
 * durations and the root bone's displacement over each clip (what a dive or running opener moves the fighter by).
 * Reads the install; prints only; writes nothing.
 *   npx vite-node tools/probe-openers.ts [MxO folder]
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseAna } from '../src/formats/ana';
import { parseAnimTable, resolveClip } from '../src/formats/animtbl';
import { loadInterlock, ANIMATIONS_TBL_RID } from '../src/combat';
import { COMBAT_MASTER_RID } from '../src/formats/ilb';

const root = process.argv[2] ?? process.env.MXO_INSTALL ?? '';
const store = await AssetStore.open(new NodeFS(root));
const moves = await loadInterlock(store);
const table = parseAnimTable(await store.read(ANIMATIONS_TBL_RID));
for (let id = 19590; id <= 19616; id++) {
  const m = moves.move(id, COMBAT_MASTER_RID);
  if (!m) { console.log(id, 'missing'); continue; }
  console.log(`${id} ${m.groupName} / ${m.name}: ${m.durationMs} ms, flags ${m.flags.toString(16)} (${m.flagInfo.names.join(',')})`);
  for (const [side, track] of [['AGGR', m.aggressor], ['DEFE', m.defender]] as const) {
    for (const e of track) {
      if (e.kind !== 'anim' && e.kind !== 'refAnim') { console.log(`   ${side} ${e.timeMs} ${e.kind}`); continue; }
      if (!e.animId) continue;
      const name = moves.clipName(e.animId) ?? `#${e.animId}`;
      const rid = resolveClip(table, name, []);
      let info = '';
      if (rid !== undefined && store.has(rid)) {
        const a = parseAna(await store.read(rid));
        const t = a.tracks[0];
        const n = t ? t.pos.length / 3 : 0;
        const d = n >= 2 ? [t.pos[(n - 1) * 3] - t.pos[0], t.pos[(n - 1) * 3 + 1] - t.pos[1], t.pos[(n - 1) * 3 + 2] - t.pos[2]] : [0, 0, 0];
        info = `${a.duration.toFixed(3)} s, root '${t?.name}' d=(${d.map((v) => v.toFixed(1)).join(', ')}) |xz| ${Math.hypot(d[0], d[2]).toFixed(1)}`;
      }
      console.log(`   ${side} ${e.timeMs} ms ${e.kind} ${e.animId} ${name}  ${info}`);
    }
  }
}
