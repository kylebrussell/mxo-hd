/**
 * docs/PERF.md: how many install reads a sector's exterior build needs, and how many distinct pack blocks they fall in
 * (would block-sized range reads cut the request count?). `npx vite-node tools/probe-locality.ts [sector ...]`
 * Reads the user's install (MXO_INSTALL); prints counts only.
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseMetr } from '../src/formats/metr';
import { parseSid } from '../src/formats/sid';

const root = process.env.MXO_INSTALL;
if (!root) throw new Error('set MXO_INSTALL');
const store = await AssetStore.open(new NodeFS(root));
const infos = parseMetr(await store.readPath('resource/worlds/final_world/slums_barrens_full.metr'));
const want = process.argv.slice(2).map(Number);
for (const idx of want.length ? want : [915, 47, 259]) {
  const s = infos.find((x) => x.index === idx)!;
  const st = parseSid(await store.read(s.sid));
  const rids = new Set<number>();
  for (const pf of st.prefabs) { rids.add(pf.rid); for (const p of pf.props) rids.add(p.rid); }
  for (const p of st.props) rids.add(p.rid);
  // textures of the prefabs (first LOD's meshes' materials are names, so count only the model reads here)
  let bytes = 0;
  const blocks = new Map<number, Set<string>>();
  const packs = new Set<string>();
  for (const bs of [64, 256, 1024]) blocks.set(bs, new Set());
  for (const rid of rids) {
    if (!store.has(rid)) continue;
    const r = store.record(rid);
    bytes += r.size;
    packs.add(r.pack ?? 'loose');
    for (const [bs, set] of blocks) {
      const k = 1 << 10;
      for (let o = Math.floor(r.offset / (bs * k)); o <= Math.floor((r.offset + r.size - 1) / (bs * k)); o++) set.add((r.pack ?? 'loose') + ':' + o);
    }
  }
  console.log(`sector ${idx}: ${rids.size} model reads, ${(bytes / 1e6).toFixed(2)} MB in ${packs.size} packs; blocks 64K ${blocks.get(64)!.size}, 256K ${blocks.get(256)!.size}, 1M ${blocks.get(1024)!.size}`);
}
