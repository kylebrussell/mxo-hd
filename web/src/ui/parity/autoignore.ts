/**
 * /autoignore, as client.dll 7.6005 keeps and runs it. The command is one of the 116 the chat registers (0x62254453,
 * string 0xda000000) and is handled at 0x6225a149 -> 0x62253030 with the line's first word.
 *
 * The setting (0x629e945c, built at 0x62192c40 from the table at 0x6298b5a4) is a list of (string id, ignore flag),
 * every flag 0 ("Allow") at start, in this order: all, none, duel, emote, joincrew, joinfaction, joinmission, trade.
 * 0x62192cb0 compares the word with each entry's string (0x62420920):
 *   - "all" sets every flag (Ignore); "none" clears them all (0x62192910);
 *   - another name flips its flag and hands the new state back;
 * and the command then prints "%s (%s)" (0xda00000d) with the word as typed and "Allow" (0xda00000a) or "Ignore"
 * (0xda00000b) for the state handed back, which "all" and "none" never set: they print "(Allow)".
 * Any other word (or none) prints "/autoignore supports the following commands (followed by current status):"
 * (0xda000009) and one "%s (%s)" line per entry but all and none.
 *
 * What a flag does (each checked with 0x62192940 where the request arrives, and answered "no" without asking):
 *   duel 0xda000008 (a duel challenge, 0x62236959), emote 0xda000007 (a paired emote request, 0x62252d8b),
 *   joincrew 0xda000002 (a crew invitation, 0x621aa39e and 0x621c2f9c), joinfaction 0xda000003 (a faction
 *   invitation, 0x621c2fbf), joinmission 0xda000005 (a mission team invitation, 0x621c2fe2), trade 0xda000006 (a
 *   trade request, 0x62176229).
 */
export type AutoIgnoreKind = 'duel' | 'emote' | 'joincrew' | 'joinfaction' | 'joinmission' | 'trade';

export const AUTOIGNORE_STR = {
  command: 0xda000000, all: 0xda000001, none: 0xda000004, help: 0xda000009, allow: 0xda00000a, ignore: 0xda00000b, line: 0xda00000d,
} as const;
/** The table's entries in client.dll's order (0x6298b5a4). */
export const AUTOIGNORE_ENTRIES: readonly { id: number; name: string; kind?: AutoIgnoreKind }[] = [
  { id: 0xda000001, name: 'all' }, { id: 0xda000004, name: 'none' },
  { id: 0xda000008, name: 'duel', kind: 'duel' }, { id: 0xda000007, name: 'emote', kind: 'emote' },
  { id: 0xda000002, name: 'joincrew', kind: 'joincrew' }, { id: 0xda000003, name: 'joinfaction', kind: 'joinfaction' },
  { id: 0xda000005, name: 'joinmission', kind: 'joinmission' }, { id: 0xda000006, name: 'trade', kind: 'trade' },
];
const FALLBACK: Record<number, string> = {
  [AUTOIGNORE_STR.help]: '/autoignore supports the following commands (followed by current status):',
  [AUTOIGNORE_STR.allow]: 'Allow', [AUTOIGNORE_STR.ignore]: 'Ignore', [AUTOIGNORE_STR.line]: '%s (%s)',
};

type Str = (id: number) => string | undefined;

export class AutoIgnore {
  private flags = new Map<number, boolean>(AUTOIGNORE_ENTRIES.map((e) => [e.id, false]));
  /** 0x62192940: whether requests of this kind are answered "no" without asking. */
  ignores(kind: AutoIgnoreKind): boolean {
    const e = AUTOIGNORE_ENTRIES.find((x) => x.kind === kind);
    return !!e && !!this.flags.get(e.id);
  }
  /** The chat lines /autoignore prints for its first word, after applying it (0x62253030). */
  run(word: string, str?: Str): string[] {
    const s = (id: number) => str?.(id) ?? FALLBACK[id] ?? AUTOIGNORE_ENTRIES.find((e) => e.id === id)?.name ?? '';
    const line = (name: string, on: boolean) => s(AUTOIGNORE_STR.line).replace('%s', name).replace('%s', s(on ? AUTOIGNORE_STR.ignore : AUTOIGNORE_STR.allow));
    const w = word.trim().toLowerCase();
    const hit = w ? AUTOIGNORE_ENTRIES.find((e) => s(e.id).toLowerCase() === w) : undefined;
    if (hit) {
      let state = false;
      if (hit.id === AUTOIGNORE_STR.all) for (const k of this.flags.keys()) this.flags.set(k, true);
      else if (hit.id === AUTOIGNORE_STR.none) for (const k of this.flags.keys()) this.flags.set(k, false);
      else { state = !this.flags.get(hit.id); this.flags.set(hit.id, state); }
      return [line(word.trim(), state)];
    }
    return [s(AUTOIGNORE_STR.help), ...AUTOIGNORE_ENTRIES.filter((e) => e.kind).map((e) => line(s(e.id), !!this.flags.get(e.id)))];
  }
}
