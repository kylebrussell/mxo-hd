import { Reader } from './bin';
import { str8 } from './lithobj';

/**
 * Animation table (.tbl, e.g. resource/Characters/animations.tbl 0x2400002d: 5,442 names, 19 groups).
 *
 *   u16 4, u16 ?, u32 nameCount
 *   nameCount x (str8 name, u16 id)          names may contain bytes >= 0x80
 *   u32 default group rid, u16 groupCount (one more than the records present in every file seen)
 *   groupCount x (str8 folder, u32 group rid, u16 n, n x (u16 id, u32 .ana rid))
 *
 * The first group is "shared" (its rid equals the default). The others are folders such as
 * resource\characters\shared-female\ or resource\characters-NPC\Zombie\ whose rid a .moa lists in its animation
 * groups: a clip name resolves through the model's groups in order and falls back to "shared".
 */
export interface AnimGroup { folder: string; rid: number; clips: Map<number, number> }
export interface AnimTable { ids: Map<string, number>; names: Map<number, string>; defaultGroup: number; groups: AnimGroup[] }

export function parseAnimTable(bytes: Uint8Array): AnimTable {
  const r = new Reader(bytes);
  const version = r.u16();
  if (version !== 4) throw new Error(`tbl: version ${version}`);
  r.u16();
  const n = r.u32();
  const ids = new Map<string, number>(), names = new Map<number, string>();
  for (let i = 0; i < n; i++) {
    const name = str8(r);
    const id = r.u16();
    ids.set(name, id);
    if (!names.has(id)) names.set(id, name);
  }
  const defaultGroup = r.u32();
  const ng = r.u16();
  const groups: AnimGroup[] = [];
  for (let g = 0; g < ng && r.remaining > 0; g++) {
    const folder = str8(r);
    const rid = r.u32();
    const c = r.u16();
    const clips = new Map<number, number>();
    for (let i = 0; i < c; i++) { const id = r.u16(); clips.set(id, r.u32()); }
    groups.push({ folder, rid, clips });
  }
  if (r.remaining) throw new Error(`tbl: ${r.remaining} trailing bytes`);
  return { ids, names, defaultGroup, groups };
}

/** Resolve a clip name to an .ana rid through a model's animation groups, then the default group. */
export function resolveClip(t: AnimTable, name: string, groupRids: number[]): number | undefined {
  const id = t.ids.get(name);
  if (id === undefined) return undefined;
  for (const g of [...groupRids, t.defaultGroup]) {
    const group = t.groups.find((x) => x.rid === g);
    const rid = group?.clips.get(id);
    if (rid !== undefined) return rid;
  }
  return undefined;
}

/** Every clip name available to a model (its groups plus the default group). */
export function clipNames(t: AnimTable, groupRids: number[]): string[] {
  const out = new Set<string>();
  for (const g of [...groupRids, t.defaultGroup]) {
    const group = t.groups.find((x) => x.rid === g);
    if (group) for (const id of group.clips.keys()) { const n = t.names.get(id); if (n) out.add(n); }
  }
  return [...out].sort();
}
