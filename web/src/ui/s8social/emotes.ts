/**
 * Emotes: the client's emote commands, played as avatar clips on yourself and on anyone the server relays them for.
 *
 * - **The list** is the server's emote table (mxo-hd hds/resources/Data/DataLoader.loadEmotes, 196 rows) plus its
 *   paired emotes (EmoteHandler.Paired, 17). Each id is the client's own string id of the slash command in
 *   stringtable_client (0x3a00000d is "/clap"), which is also what client 30 carries (little-endian). The names are
 *   read from the install at runtime; only the ids and the server's action numbers are here.
 * - **Playing:** client 30 asks; the server answers with an animation block on your own view (02 00 01 28 …) and on
 *   every client holding a view of you (<view> 01 2a …): `<counter> <kind> <stance> 25 <action u16> 00 10`
 *   (AnimationPackets.Block). Kind 40 plain, 01 paired request, 02 paired accepted. Nothing plays locally before
 *   the server's block arrives, so what you see is what the others see.
 * - **Action → clip (stock 7.6005 pipeline):**
 *   1. `resource/Python/Monolith.ltp` (`emotes.pyc`, loaded by `client.dll 0x626042c0` / `0x62602550`) maps every
 *      server action id `1..239` to its exact suffix `actions[action]`, which `0x62598de0` turns into
 *      `<stance>_emote_<suffix>` (e.g. action 7 `/agree` → `stand_emote_nod`, action 12 `/pointleft` →
 *      `stand_emote_pointl`). Direct lookup in `animations.tbl` (`0x2400002d`) resolves 222 / 239 actions (all 188
 *      plain actions plus paired request/refuse actions `Beckon` / `ShakeHead`).
 *   2. The remaining 17 paired-accept actions resolve via the Interactive Emotes ILDB (`0x3a0002fe`, listed in
 *      `ILMovementDatabaseListRezID` `0x3a0000dd`): each move's `ActionSelectionRule` carries the exact lowercase
 *      key `stand_emote_<suffix>`, and its `AGGR` / `DEFE` tracks carry the actor and partner `animations.tbl` clip
 *      ids (239 / 239 actions and 213 / 213 emote rows = 100%).
 *   3. If `Monolith.ltp` is unavailable, `clipForEmote` falls back to matching the command word against `animations.tbl`.
 */
import type { Ildb, IlEvent } from '../../formats/ilb';

/** Interactive Emotes ILDB resource id (in `ILMovementDatabaseListRezID` `0x3a0000dd`). */
export const INTERACTIVE_EMOTES_ILDB = 0x3a0002fe;

export interface PairedEmoteClip {
  actor: string;
  partner?: string;
}

export interface EmoteClipTable {
  /** Lowercased clip name → canonical clip name from `animations.tbl`. */
  names: Map<string, string>;
  /** Action suffix table from `Monolith.ltp` `emotes.pyc` (`actions[0] === ''`, `actions[1..239]`). */
  actions: string[];
  /** Lowercased `ActionSelectionRule` key (`stand_emote_<suffix>`) → `{ actor, partner }` clips from `0x3a0002fe`. */
  paired: Map<string, PairedEmoteClip>;
}

export interface ResolvedEmoteClip {
  clip: string;
  partnerClip?: string;
  actionName?: string;
  source: 'animtbl' | 'ildb' | 'fallback';
}

/** [command string id, server action] (DataLoader.loadEmotes; the server keys them byte-swapped). */
export const EMOTES: [number, number][] = [
  [0x580002e6,0x01], [0x5800019b,0x02], [0x580002e7,0x03], [0x3a00000d,0x04], [0x3a000010,0x05], [0x3a000011,0x06],
  [0x58000d57,0x07], [0x58000d59,0x08], [0x3a000016,0x09], [0x04000510,0x0a], [0x580002d1,0x0b], [0x3a000013,0x0c],
  [0x3a000014,0x0d], [0x58000cf5,0x0e], [0x58000cfa,0x0f], [0x3a00000e,0x10], [0x3a000012,0x11], [0x58000d58,0x12],
  [0x3e00000d,0x13], [0x580002e9,0x14], [0x3a00000f,0x15], [0x3a00000c,0x16], [0x58000cef,0x17], [0x58000e13,0x18],
  [0x58000cf0,0x19], [0x58000cf0,0x1a], [0x58000cf2,0x1b], [0x3a000015,0x1c], [0x58000cf6,0x1d], [0x58000cf7,0x1e],
  [0x58000cf3,0x1f], [0x58000cf8,0x20], [0x58000cfb,0x21], [0x58000cf4,0x22], [0x58000cfc,0x23], [0x58000cfd,0x24],
  [0x58000cfe,0x25], [0x58000d00,0x26], [0x58000d01,0x27], [0x58000cff,0x28], [0x58000d13,0x29], [0x58000d1f,0x2a],
  [0x58000d27,0x2b], [0x58000d65,0x2c], [0x58000d65,0x2d], [0x58000d7a,0x2e], [0x58000d7b,0x2f], [0x58000d7c,0x30],
  [0x58000d7d,0x31], [0x58000d81,0x32], [0x58000d81,0x33], [0x58000d7e,0x34], [0x580015a9,0x35], [0x580015a5,0x36],
  [0x58000d82,0x37], [0x58000db9,0x38], [0x58000dba,0x39], [0x58000d83,0x3a], [0x58000d84,0x3b], [0x58000d85,0x3c],
  [0x58000dbb,0x3d], [0x58000dbc,0x3e], [0x58000dbd,0x3f], [0x58000d87,0x40], [0x58000d88,0x41], [0x58000d89,0x42],
  [0x58000d89,0x43], [0x58000d89,0x44], [0x58000d89,0x45], [0x58000d89,0x46], [0x58000d89,0x47], [0x58000d89,0x48],
  [0x58000d89,0x49], [0x58000d89,0x4a], [0x58000dbe,0x4b], [0x58000dbe,0x4c], [0x58000dbe,0x4d], [0x58000dbe,0x4e],
  [0x58000dbe,0x4f], [0x58000dbe,0x50], [0x58000dbe,0x51], [0x58000dbe,0x52], [0x58000dbe,0x53], [0x58000d92,0x54],
  [0x58000d7f,0x55], [0x58000da4,0x56], [0xb4000001,0x57], [0x58000d94,0x58], [0x58000d94,0x59], [0x58000d96,0x5a],
  [0x58000d77,0x5b], [0x58000d97,0x5c], [0x58000d78,0x5d], [0x58000d79,0x5e], [0x58000d98,0x5f], [0x58000d99,0x60],
  [0x58000d9a,0x62], [0x58000cf9,0x63], [0x58000d9b,0x64], [0x58000d9c,0x65], [0x3a000012,0x66], [0x58000da2,0x67],
  [0x58000d9d,0x68], [0x58000d9f,0x69], [0x58000d9e,0x6a], [0x58000da0,0x6b], [0x58000da6,0x6c], [0x580002e1,0x6d],
  [0x58000da7,0x6e], [0x58000da5,0x6f], [0xb400024e,0x70], [0x58000db7,0x71], [0x58000e15,0x72], [0xb4000288,0x73],
  [0xb40002a7,0x74], [0xb400029b,0x75], [0xb40002bf,0x76], [0xb40002cc,0x77], [0x58000e25,0x78], [0x58000e1f,0x79],
  [0x58000e1f,0x7a], [0x58000e1d,0x7b], [0x58000e1b,0x7c], [0x58000e19,0x7d], [0x8000000d,0x7e], [0x58000e0d,0x7f],
  [0xb40002d8,0x80], [0x580014d5,0x81], [0x58001417,0x82], [0x58001419,0x83], [0x5800141b,0x84], [0x5800141d,0x85],
  [0x58001421,0x86], [0x5800141f,0x87], [0x58001423,0x88], [0x580014d1,0x89], [0x580014d3,0x8a], [0x580014d5,0x8b],
  [0x580015e3,0x8c], [0x580015dd,0x8d], [0x580014d9,0x8e], [0x580015db,0x8f], [0x580015d7,0x90], [0x580015d9,0x91],
  [0x580014e1,0x92], [0x580014dd,0x93], [0x580014db,0x94], [0x580014df,0x95], [0x58001427,0x96], [0x580014e1,0x97],
  [0x58001651,0x98], [0x58001655,0x99], [0x58001653,0x9a], [0x58001657,0x9b], [0x58001659,0x9c], [0x5800165b,0x9d],
  [0x5800165d,0x9e], [0x5800165f,0x9f], [0x58001661,0xa0], [0x58001663,0xa1], [0x58001667,0xa2], [0x58001665,0xa3],
  [0x5800166b,0xa4], [0x5800166d,0xa5], [0x5800166f,0xa6], [0xb4000282,0xa9], [0xb4000271,0xaa], [0xb400028e,0xac],
  [0xb40002b3,0xad], [0xe000000b,0xaf], [0xb40002a1,0xb0], [0xe000000c,0xb1], [0x580002ea,0xb2], [0xb40000a1,0xb3],
  [0x58000d00,0xb4], [0xb4000276,0xb5], [0xb400028e,0xb6], [0x0400050e,0xba], [0x0400050d,0xbb], [0xb40002c5,0xbc],
  [0x3a00004b,0xbe], [0x580002e4,0xc1], [0x58000dab,0xc7], [0x58000dfd,0xca], [0x58000dca,0xcd], [0x58000dff,0xd0],
  [0x58000dfb,0xd3], [0x58000df5,0xd6], [0x58000e05,0xd9], [0x58000e03,0xdc], [0x58000e01,0xdf], [0x580014c5,0xe2],
  [0x58000dfb,0xe5], [0x58001605,0xe8], [0x58001659,0xee], [0xe0000005,0xa8],
];

/** Paired emotes (EmoteHandler.Paired): [command string id, request, accept, refuse action]. */
export const PAIRED_EMOTES: [number, number, number, number][] = [
  [0x3a00004b, 189, 190, 191], [0x580002e4, 192, 193, 194], [0x58000da8, 195, 196, 197], [0x58000dab, 198, 199, 200],
  [0x58000dfd, 201, 202, 203], [0x58000dca, 204, 205, 206], [0x58000dff, 207, 208, 209], [0x58000dfb, 210, 211, 212],
  [0x58000df5, 213, 214, 215], [0x58000e05, 216, 217, 218], [0x58000e03, 219, 220, 221], [0x58000e01, 222, 223, 224],
  [0x580014c5, 225, 226, 227], [0x58000e0b, 228, 229, 230], [0x58001605, 231, 232, 233], [0xe0000007, 234, 235, 236],
  [0x58001659, 237, 238, 239],
];
export const PAIRED_IDS = new Set(PAIRED_EMOTES.map((p) => p[0]));

/** The command string id behind a server action number (first row wins, as the table has repeats). */
export function emoteOfAction(action: number): { id: number; paired?: 'request' | 'accept' | 'refuse' } | undefined {
  for (const [id, r, a, f] of PAIRED_EMOTES) if (action === r || action === a || action === f) return { id, paired: action === r ? 'request' : action === a ? 'accept' : 'refuse' };
  for (const [id, a] of EMOTES) if (a === action) return { id };
  return undefined;
}

/** The server action number for an emote command string id (for paired emotes, its accept action). */
export function emoteActionOfId(emoteId: number): number | undefined {
  for (const [id, , a] of PAIRED_EMOTES) if (id === emoteId) return a;
  for (const [id, a] of EMOTES) if (id === emoteId) return a;
  return undefined;
}

/** "/Clap" or "/mood cold (L 16)" → "clap" / "mood cold". */
export const commandWord = (s: string) => s.replace(/^\//, '').replace(/\s*\(.*\)\s*$/, '').trim().toLowerCase();

const firstTrackAnim = (evs: readonly IlEvent[], animById: Map<number, string>): string | undefined => {
  for (const ev of evs) {
    if ((ev.kind === 'anim' || ev.kind === 'refAnim') && ev.animId) {
      const name = animById.get(ev.animId);
      if (name) return name;
    }
  }
  return undefined;
};

/**
 * Index the Interactive Emotes ILDB (`0x3a0002fe`): map each move's `ActionSelectionRule` (`stand_emote_<suffix>`)
 * to its `AGGR` (requester) and `DEFE` (partner) clip names in `animations.tbl`.
 */
export function buildPairedEmoteClips(db: Ildb, animById: Map<number, string>): Map<string, PairedEmoteClip> {
  const out = new Map<string, PairedEmoteClip>();
  for (const move of db.moves) {
    const actor = firstTrackAnim(move.aggressor, animById);
    const partner = firstTrackAnim(move.defender, animById);
    if (!actor) continue;
    for (const rule of move.rules.rules) {
      if (rule.kind !== 'actionSelection' || !rule.value) continue;
      const key = rule.value.toLowerCase();
      if (!out.has(key)) out.set(key, partner ? { actor, partner } : { actor });
    }
  }
  return out;
}

/**
 * Resolve a server emote action number to its animation clip(s) following `client.dll 0x62598de0`:
 *  1. `actions[action]` from `Monolith.ltp` `emotes.pyc` → `<stance>_emote_<suffix>` (fallback `stand_emote_<suffix>`)
 *     in `animations.tbl`.
 *  2. Same key in the Interactive Emotes ILDB (`0x3a0002fe` `ActionSelectionRule`), returning both actor and partner clips.
 *  3. Command-word heuristic (`clipForEmote`) only when `Monolith.ltp` was not loaded.
 */
export function resolveEmoteClip(
  action: number,
  table: EmoteClipTable,
  stance = 'stand',
  fallbackCmd?: string,
): ResolvedEmoteClip | undefined {
  const suffix = action > 0 && action < table.actions.length ? table.actions[action] : undefined;
  if (suffix) {
    const low = suffix.toLowerCase();
    const key = `${stance}_emote_${low}`;
    const standKey = `stand_emote_${low}`;
    const direct = table.names.get(key) ?? (stance !== 'stand' ? table.names.get(standKey) : undefined);
    if (direct) return { clip: direct, actionName: suffix, source: 'animtbl' };
    const paired = table.paired.get(key) ?? (stance !== 'stand' ? table.paired.get(standKey) : undefined);
    if (paired) return { clip: paired.actor, partnerClip: paired.partner, actionName: suffix, source: 'ildb' };
  }
  if (!table.actions.length && fallbackCmd) {
    const c = clipForEmote(fallbackCmd, table.names, stance);
    if (c) return { clip: c, source: 'fallback' };
  }
  return undefined;
}

/**
 * Fallback clip matcher when `Monolith.ltp` is unavailable: guesses a clip from the command word in `animations.tbl`.
 */
export function clipForEmote(name: string, names: Map<string, string>, stance = 'stand'): string | undefined {
  const n = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!n) return undefined;
  const exact = names.get(`${stance}_emote_${n}`) ?? (stance !== 'stand' ? names.get(`stand_emote_${n}`) : undefined);
  if (exact) return exact;
  const all = [...names.keys()];
  const pick = (f: (k: string) => boolean) => { const hits = all.filter(f).sort((a, b) => a.length - b.length || (a < b ? -1 : 1)); return hits.length ? names.get(hits[0]) : undefined; };
  return pick((k) => k.startsWith(`stand_emote_${n}`))
    ?? pick((k) => k.includes(`emote_${n}`))
    ?? pick((k) => k.includes('emote') && k.includes(n))
    ?? pick((k) => k.startsWith('stand') && k.includes(n));
}

/** How many of the emote rows (196 plain + 17 paired = 213) resolve to a clip (evidence for the doc). */
export function emoteClipCoverage(strings: (id: number) => string | undefined, namesOrTable: Map<string, string> | EmoteClipTable) {
  const table: EmoteClipTable = namesOrTable instanceof Map
    ? { names: namesOrTable, actions: [], paired: new Map() }
    : namesOrTable;
  const missing: string[] = [];
  let hit = 0;
  // For paired rows, evaluate their accept action (request is Beckon; accept is the emote's own 2-person clip).
  const rows: [number, number][] = [...EMOTES, ...PAIRED_EMOTES.map((p) => [p[0], p[2]] as [number, number])];
  for (const [id, action] of rows) {
    const s = strings(id);
    const cmd = s ? commandWord(s) : undefined;
    const c = resolveEmoteClip(action, table, 'stand', cmd);
    if (c) hit++; else missing.push(s ?? '0x' + id.toString(16));
  }
  return { total: rows.length, hit, missing };
}
