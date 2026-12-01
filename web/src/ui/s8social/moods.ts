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
 * - **Moods** are emotes.py's table: each /mood command string, its demeanor and the minimum level
 *   (`moods.addMood(ST.ID_MOOD_DRUNK, Movement.Demeanor_Drunk, 3)` …). The command words are the install's strings
 *   ("/mood drunk", 0x5800164d); below the level the client says "You must be level %1I before you can use that
 *   mood." (0x3a00007c).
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

/** [command string id ("/mood <word>"), demeanor, minimum level] (emotes.py's moods.addMood calls). */
export const MOODS: [number, DemeanorName, number][] = [
  [0x580015d5, 'None', 0], // /mood normal
  [0x5800164d, 'Drunk', 3], [0x5800164b, 'Hurt', 4], [0x58001647, 'Shy', 5], [0x58001649, 'Fidgety', 6],
  [0x58001645, 'Bouncy', 7], [0x58001643, 'Casual', 8], [0x58001641, 'Cautious', 9], [0x5800163f, 'Stoic', 10],
  [0x5800163d, 'Shifty', 11], [0x5800163b, 'Aggressive', 12], [0x58001639, 'Regal', 13], [0x58001637, 'Sly', 14],
  [0x58001633, 'Sultry', 15], [0x04000513, 'Cold', 16], [0x58001635, 'Cocky', 17], [0x04000514, 'Umbrella', 18],
  [0x58001631, 'Sexy', 20],
];
/** "You must be level %1I before you can use that mood." */
export const MOOD_LEVEL_STRING = 0x3a00007c;
export const MOOD_LEVEL_TEXT = 'You must be level %1I before you can use that mood.';

/** The word after "/mood" in a mood's command string ("/mood drunk" → "drunk"). */
export function moodWord(s: string | undefined): string | null {
  const m = /^\/mood\s+([a-z]+)\s*$/i.exec(s ?? '');
  return m ? m[1].toLowerCase() : null;
}

export interface MoodChoice { word: string; demeanor: number; name: DemeanorName; level: number }
/** The moods by their install words (fallback: the demeanor's own name), in the client's level order. */
export function moodChoices(str: (id: number) => string | undefined): MoodChoice[] {
  return MOODS.map(([id, name, level]) => ({ word: moodWord(str(id)) ?? (name === 'None' ? 'normal' : name.toLowerCase()), demeanor: demeanorId(name), name, level }));
}

/** /mood <word> → the mood, a refusal line (level), or null for an unknown word. */
export function resolveMood(word: string, level: number, str: (id: number) => string | undefined): { mood: MoodChoice } | { refused: string } | null {
  const w = word.trim().toLowerCase();
  const m = moodChoices(str).find((c) => c.word === w);
  if (!m) return null;
  if (level < m.level) return { refused: (str(MOOD_LEVEL_STRING) ?? MOOD_LEVEL_TEXT).replace(/%1I/g, String(m.level)) };
  return { mood: m };
}

/** The demeanor in a state part's flag-0x01 field (views.ts `stance` u16: action low byte, demeanor high byte). */
export const demeanorOfStance = (stance: number) => (stance >>> 8) & 0xff;
