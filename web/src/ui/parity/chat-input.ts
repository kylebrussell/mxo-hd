/**
 * [parity] PARITY-GAPS #22: the chat input's channel words and the "Tell %s>" prompt, as client.dll's chat view
 * (viewchat.cpp) runs them while you type.
 *
 * - Every change to the input (the key handler 0x62069a30 calls 0x62069840 after inserting a character) reads the
 *   first word with 0x6224d820(text, 1): only a registered command word followed by a delimiter (" \t\r\n",
 *   0x62871894) counts. Six words switch the channel, client.dll 0x62069867..0x620698ad:
 *   "/t" 0x2e000003 and "/tell" 0x2e000004 Tell (1), "/s" 0x2e000005 Area (0), "/tc" 0x600000b8 Team (5),
 *   "/fc" 0x600000b9 Faction (3), "/cc" 0x600000c8 Crew (2). "/say", "/area", "/team" … are ordinary commands.
 * - The word is the active channel already: it is only removed from the input (0x620690f0(0)).
 * - A channel you can't use (0x6223d070): the word is removed and the client prints "You are not in a Crew."
 *   0xaa000117, "You are not in a Faction." 0xaa000113 or "You are not on a Mission Team." 0xaa000118.
 * - Otherwise that channel is the one for this line (view +0xf0) in its colour, its name the prompt
 *   (0x62066c30: name + ">" 0x020000b9) and the word removed; for Tell, 0x620690f0(1) waits for the handle and the
 *   delimiter after it, keeps the handle (+0xf4), removes "/t <handle>" and one space, and the prompt is
 *   "Tell %s>" 0xaa000112.
 * - Enter (0x62069600): a tell goes out as "/t %s %s" 0xaa000110 (handle, text); then without Classic Chat Mode
 *   (0x62069726) a channel line makes its channel the active one; the tell never does, as the handle is cleared
 *   and the line's channel reset first. Enter on an empty input and Escape (0x62069380) drop back to the active
 *   channel and its prompt.
 * - Reply Chat (`ChRe`, 0x62069b90) puts "/t" + " " + the newest Tell line's sender + " " (0x2e00002e) in the input
 *   and runs the same parse; so do Send Tell To Selected (`ChTT`, 0x62069d50, the target's name) and the Buddy List's
 *   Tell (0x620602a0).
 */

export const CHAT_INPUT_STR = {
  tellPrompt: 0xaa000112, tellSend: 0xaa000110, prefix: 0x020000b9,
  notFaction: 0xaa000113, notCrew: 0xaa000117, notTeam: 0xaa000118,
} as const;

export type LiveChannel = 'area' | 'tell' | 'team' | 'crew' | 'faction';

/** client.dll 0x62069840's switch: command word -> channel. */
export const LIVE_WORDS: Readonly<Record<string, LiveChannel>> = { t: 'tell', tell: 'tell', s: 'area', tc: 'team', fc: 'faction', cc: 'crew' };

const DELIM = /[ \t\r\n]/;
const FALLBACK: Record<number, string> = {
  [CHAT_INPUT_STR.tellPrompt]: 'Tell %s>', [CHAT_INPUT_STR.tellSend]: '/t %s %s', [CHAT_INPUT_STR.prefix]: '>',
  [CHAT_INPUT_STR.notFaction]: 'You are not in a Faction.', [CHAT_INPUT_STR.notCrew]: 'You are not in a Crew.',
  [CHAT_INPUT_STR.notTeam]: 'You are not on a Mission Team.',
};
type Str = (id: number) => string | undefined;
const s = (id: number, str?: Str) => str?.(id) ?? FALLBACK[id];
/** Fills each %s in turn with a replacer function, so '$&' or '%s' in a handle or the text stays as typed. */
const fill = (tpl: string, args: string[]) => { let i = 0; return tpl.replace(/%s/g, () => args[i++] ?? ''); };

/** The input's state beyond its text: the channel for this line (null = the active one) and a tell's handle. */
export interface LiveState { channel: LiveChannel | null; tellTo: string | null }

export type LiveResult =
  | { kind: 'none' }
  /** Replace the input's text; the line's channel and tell handle become `state`. */
  | { kind: 'switch'; text: string; state: LiveState }
  /** The word is removed and the refusal printed (the channel needs a group you're not in). */
  | { kind: 'refused'; text: string; refusal: string };

/**
 * client.dll 0x62069840 + 0x620690f0 on the input's current text. `active` is the active (sticky) channel,
 * `usable` 0x6223d070 (a channel needing a team, crew or faction you're not in is not).
 */
export function liveChatInput(text: string, active: string, usable: (c: LiveChannel) => boolean, str?: Str): LiveResult {
  const m = /^\/(\S+)[ \t\r\n]/.exec(text);
  if (!m) return { kind: 'none' };
  const ch = LIVE_WORDS[m[1].toLowerCase()];
  if (!ch) return { kind: 'none' };
  const afterWord = m[0].length - 1; // index of the delimiter after the word
  const stripWord = () => text.slice(afterWord + 1);
  if (ch === active && ch !== 'tell') return { kind: 'switch', text: stripWord(), state: { channel: null, tellTo: null } };
  if (!usable(ch)) {
    const id = ch === 'crew' ? CHAT_INPUT_STR.notCrew : ch === 'faction' ? CHAT_INPUT_STR.notFaction : CHAT_INPUT_STR.notTeam;
    return { kind: 'refused', text: stripWord(), refusal: s(id, str)! };
  }
  if (ch !== 'tell') return { kind: 'switch', text: stripWord(), state: { channel: ch, tellTo: null } };
  // 0x620690f0(1): the handle runs from the first non-delimiter after the word to the next delimiter
  let start = afterWord;
  while (start < text.length && DELIM.test(text[start])) start++;
  let end = start;
  while (end < text.length && !DELIM.test(text[end])) end++;
  if (start >= text.length || end >= text.length || end === start) return { kind: 'none' };
  let rest = text.slice(end);
  if (rest[0] === ' ') rest = rest.slice(1);
  return { kind: 'switch', text: rest, state: { channel: 'tell', tellTo: text.slice(start, end) } };
}

/** The prompt before the input: "Tell %s>" for a tell, else the channel's name and ">" (0x62066c30). */
export function chatPrompt(channelName: string, tellTo: string | null, str?: Str): string {
  if (tellTo) return fill(s(CHAT_INPUT_STR.tellPrompt, str)!, [tellTo]);
  return channelName + s(CHAT_INPUT_STR.prefix, str);
}

/** What Enter sends in tell mode: "/t %s %s" 0xaa000110, or null for an empty line (which only resets the prompt). */
export function tellLine(tellTo: string, text: string, str?: Str): string | null {
  if (!text) return null;
  return fill(s(CHAT_INPUT_STR.tellSend, str)!, [tellTo, text]);
}
