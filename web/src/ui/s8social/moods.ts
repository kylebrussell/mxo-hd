/**
 * Moods (/mood): the player's demeanor, client 35 <demeanor u8> (PlayerHandler.ApplyMood). The server answers on
 * the own view, `02 00 01 01 00 <demeanor>`, and on every client holding a view of you, `<view> 01 01 00 <demeanor>`:
 * a state part (mask 01) whose flag 0x01 field is <action u8> <demeanor u8> (src/net/views.ts reads it as the u16
 * `stance`, demeanor in the high byte). A late joiner gets it as the Object12 `Demeanor` creation attribute.
 *
 * - **Demeanor numbers** are positions in the client's own demeanor list (Monolith.ltp movement.pyc, `demeanors`;
 *   movement.Init gives `Demeanor_<name>` its index). The decompiled research/client-scripts/movement.py lost the
 *   names; the compiled module keeps them, in this order. Native QA confirms one: the stock client sent `35 16` for
 *   /mood drunk (PR1347), Drunk being 22.
 * - **Moods** are the client's own table, emotes.pyc's 19 `moods.addMood(ST.ID_MOOD_<WORD>, Movement.Demeanor_<Name>,
 *   <min level>)` calls (read from its bytecode): the word is that ID_MOOD string ("drunk" 0x580014ef, "off" and
 *   "normal" both None). The client's lines: below the level ID_MOOD_FAILURE_LEVEL "You must be level %1I before you
 *   can use that mood.", an unknown word ID_MOOD_FAILURE_UNKNOWN '"%s" is not a known mood.', the mood you are in
 *   ID_MOOD_SAME "You're already in that mood.", and on sending ID_MOOD_SUCCESS "You have successfully changed your
 *   RSI's mood.".
 * - **Posture:** a demeanor plays its own idle and walk (`Stand_Idle1_<Name>`, `Stand_WalkF_<Name>` in
 *   animations.tbl) on the avatar; None goes back to the plain ones.
 */
export const DEMEANORS = [
  'None', 'Confused', 'Stunned', 'Enraged', 'Blind', 'Powerless', 'Dazed', 'Staggered', 'OffBalance', 'Sexy', 'Sultry',
  'Shy', 'Shifty', 'Regal', 'Cocky', 'Stoic', 'Fidgety', 'Sly', 'Cautious', 'Aggressive', 'Bouncy', 'Casual', 'Drunk',
  'Hurt', 'Cold', 'Umbrella',
] as const;
export type DemeanorName = (typeof DEMEANORS)[number];
export const demeanorId = (name: DemeanorName) => DEMEANORS.indexOf(name);

/** [ID_MOOD_<WORD> string id, demeanor, minimum level]: emotes.pyc's moods.addMood calls, in its order. */
export const MOODS: [number, DemeanorName, number][] = [
  [0x3a00007a, 'None', 0], [0x3a000079, 'None', 0], // off, normal
  [0x580014ef, 'Drunk', 3], [0x580014f1, 'Hurt', 4], [0x580014f5, 'Shy', 5], [0x580013f9, 'Fidgety', 6],
  [0x580014e5, 'Bouncy', 7], [0x580014e7, 'Casual', 8], [0x580014e9, 'Cautious', 9], [0x580014cd, 'Stoic', 10],
  [0x580014f3, 'Shifty', 11], [0x580014c9, 'Aggressive', 12], [0x3a00007b, 'Regal', 13], [0x580014f7, 'Sly', 14],
  [0x580014cf, 'Sultry', 15], [0x580014ed, 'Cold', 16], [0x580014eb, 'Cocky', 17], [0x580014f9, 'Umbrella', 18],
  [0x580014cb, 'Sexy', 20],
];
/** The client's mood lines (stringtable_client ID_MOOD_*), with their text for an install without strings. */
export const MOOD_LINES = {
  level: [0x3a00007c, 'You must be level %1I before you can use that mood.'],
  unknown: [0x3a00007d, '"%s" is not a known mood.'],
  same: [0x02000158, "You're already in that mood."],
  success: [0x3a00007e, "You have successfully changed your RSI's mood."],
} as const;
export const moodLine = (k: keyof typeof MOOD_LINES, str: (id: number) => string | undefined) => str(MOOD_LINES[k][0]) ?? MOOD_LINES[k][1];

export interface MoodChoice { word: string; demeanor: number; name: DemeanorName; level: number }
/** The moods by their install words (fallback: the demeanor's own name), in the client's order. */
export function moodChoices(str: (id: number) => string | undefined): MoodChoice[] {
  return MOODS.map(([id, name, level], i) => ({ word: (str(id)?.trim() || (name === 'None' ? (i === 0 ? 'off' : 'normal') : name)).toLowerCase(), demeanor: demeanorId(name), name, level }));
}

/** /mood <word> → the mood, a refusal line (level, or the mood you are in), or null for an unknown word. */
export function resolveMood(word: string, level: number, str: (id: number) => string | undefined, current?: number): { mood: MoodChoice } | { refused: string } | null {
  const w = word.trim().toLowerCase();
  const m = moodChoices(str).find((c) => c.word === w);
  if (!m) return null;
  if (level < m.level) return { refused: moodLine('level', str).replace(/%1I/g, String(m.level)) };
  if (current !== undefined && current === m.demeanor) return { refused: moodLine('same', str) };
  return { mood: m };
}

/** The demeanor in a state part's flag-0x01 field (views.ts `stance` u16: action low byte, demeanor high byte). */
export const demeanorOfStance = (stance: number) => (stance >>> 8) & 0xff;
