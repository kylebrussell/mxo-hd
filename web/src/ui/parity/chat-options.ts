/**
 * The stock Chat Options window (docs/PARITY-GAPS.md #14), as client.dll 7.6005 builds it (viewchatoptions.cpp):
 *  - Chat_Options.uia (`Chat_Base`, rid 0xaa0000aa, 0x6206e8f2) is the window the chat's options button opens. The
 *    install's Chat_Streams.uia and ColorOptions.uia are never loaded by client.dll; the web drew Chat_Streams.uia before.
 *  - Three tabs (Option widgets): Colors (COAC), Streams (COAS), Options (COAO). Each shows one list in the window:
 *    Chat_List_Streams (rows from ChatStreamListItem.uia), ChatOption_ColorList (rows from ColorOptionListItem.uia,
 *    rid alias 0x5a00000d) and ChatOption_OptionList (rows from ChatOptionListItem.uia, 0xaa000a27) with the font size
 *    frame under it. The layout keeps the colour and option lists off to the right; their headers line up with the
 *    streams list's, so a tab shows its list at the streams list's place.
 *  - Colors (0x6206db30): one row per chat channel of the client's table (0x6223cde0: Area, Tell, Crew, Faction,
 *    Faction Broadcast, Team, Admin, System), Admin left out (the loop skips index 6). The row's label and swatch are
 *    drawn in the channel's colormap colour; the swatch opens ColorPick.uia (Red / Green / Blue sliders, New and
 *    Current). Accept writes the colours into the colormap entries (0x6206ccc0); Default reloads colormap.xml
 *    (0x6206cbf0).
 *  - Options (0x6206dc10): eight checks bound to the client's own settings (defaults applied by 0x6206c150, committed on
 *    Accept at 0x6206e140), and the chat font size (Tiny, Small, Medium, Large: frankgoth_{tiny,small,medium,large}):
 *      0. Modal Chat Mode              ChatModal                     (0x627ceb90, default 0; 0x6216df42 keeps chat input focused after Enter)
 *      1. Classic Chat Mode            ChatClassicMode               (0x627c6230, default 1; 0x62069726 switches active channel on send when 0)
 *      2. Block unknown Matrix IMs     [0x629ee290+0x134] bit 1      (0x6223cfe0, default 0; 0x6225348f drops non-buddy in-game tells when 1)
 *      3. Block unknown External IMs   ChatTellsFromBuddyOnly        (0x627de4e0, default 0; 0x62253456 drops non-buddy external '+' IMs when 1)
 *      4. Safe Chat                    FilterChat                    (0x627de4b0, default 1; 0x6223d000 / 0x623cdde0 masks resource/misc/filterwords.txt with '*')
 *      5. Display Crew Notifications   CrewStatusChangeNotifications (0x627d29d0, default 1; 0x621a9d10 gates 0x76 crew online/offline chat notices)
 *      6. Moving cancels AFK mode      AFK_Auto_cancel               (0x627de570, default 1; 0x62224a36 clears AFK via 2a 00 on movement)
 *      7. Automatically set AFK...     AFK_Auto_On                   (0x627de5a0, default 1; 0x62173779 sets AFK via 2a 01 after cl_idleAFKTime = 600s)
 *  - The Streams tab's "Panel" dropdown (ChatOption_DropDown_ActiveChatTab): Area, Team, Crew, Faction (string ids
 *    0x62871e08, channel values 0x62871df8: 0, 5, 2, 3), the chat's active channel.
 */
import { STOCK_CHAT_COLORS } from '../uia/chat-colors';

export const CHAT_OPTIONS_LAYOUTS = {
  options: { rid: 0xaa0000aa, file: 'Chat_Options', root: 'Chat_Base' },
  colorItem: { rid: 0x28001235, file: 'ColorOptionListItem', root: 'Window' },
  optionItem: { rid: 0xaa000a27, file: 'ChatOptionListItem', root: 'Window' },
  colorPick: { rid: 0x0200008e, file: 'ColorPick', root: 'Color_BG' },
} as const;

export type ChatOptionsTab = 'colors' | 'streams' | 'options';
/** Each tab's Option widget and list; the list's offset that brings it to Chat_List_Streams' place (52, 125). */
export const TABS: Record<ChatOptionsTab, { option: string; list: string; dx: number; dy: number }> = {
  colors: { option: 'ChatOptions_ColorTab', list: 'ChatOption_ColorList', dx: 52 - 398, dy: 0 },
  streams: { option: 'ChatOptions_StreamTab', list: 'Chat_List_Streams', dx: 0, dy: 0 },
  options: { option: 'ChatOptions_OptionTab', list: 'ChatOption_OptionList', dx: 52 - 402, dy: 125 - 291 },
};
/** Each list's own design rect (Chat_Options.uia). */
export const LIST_RECT: Record<string, { x: number; y: number }> = {
  ChatOption_ColorList: { x: 398, y: 125 }, Chat_List_Streams: { x: 52, y: 125 }, ChatOption_OptionList: { x: 402, y: 291 },
};

/** The client's chat channels by index (0x6298bc60 names, chat-colors.ts styles). */
export const CHAT_CHANNELS = [
  { index: 0, str: 0x010003dd, name: 'Area', style: STOCK_CHAT_COLORS[0] },
  { index: 1, str: 0x010003e1, name: 'Tell', style: STOCK_CHAT_COLORS[1] },
  { index: 2, str: 0x010003df, name: 'Crew', style: STOCK_CHAT_COLORS[2] },
  { index: 3, str: 0x010003de, name: 'Faction', style: STOCK_CHAT_COLORS[3] },
  { index: 4, str: 0xaa0000ee, name: 'Faction Broadcast', style: STOCK_CHAT_COLORS[4] },
  { index: 5, str: 0x010003e0, name: 'Team', style: STOCK_CHAT_COLORS[5] },
  { index: 6, str: 0x010003e3, name: 'Admin', style: STOCK_CHAT_COLORS[6] },
  { index: 7, str: 0x010003e2, name: 'System', style: STOCK_CHAT_COLORS[7] },
] as const;
/** The Colors tab's rows: every channel but Admin (0x6206dbe8 skips index 6). */
export const COLOR_ROWS = CHAT_CHANNELS.filter((c) => c.index !== 6);

/** The Options tab's checks, in the client's order (0x6206dc10), with the setting each one shows. */
export const OPTION_ROWS = [
  { id: 'modal', str: 0xaa000107, name: 'Modal Chat Mode' },
  { id: 'classic', str: 0xaa00010f, name: 'Classic Chat Mode' },
  { id: 'blockMatrixIms', str: 0xaa0000c9, name: 'Block unknown Matrix IMs' },
  { id: 'blockExternalIms', str: 0xaa000126, name: 'Block unknown External IMs' },
  { id: 'safeChat', str: 0xd8000004, name: 'Safe Chat' },
  { id: 'crewNotices', str: 0xaa000122, name: 'Display Crew Notifications' },
  { id: 'moveCancelsAfk', str: 0xc60027cb, name: 'Moving cancels AFK mode' },
  { id: 'autoAfk', str: 0xc60027ca, name: 'Automatically set AFK when idling' },
] as const;

export type ChatOptionId = (typeof OPTION_ROWS)[number]['id'];
export type ChatOptions = Record<ChatOptionId, boolean>;

/** Stock client.dll 7.6005 defaults for the eight Options checks (ctors 0x627c6230..0x627de5a0; Default button 0x6206c150). */
export const DEFAULT_CHAT_OPTIONS: Readonly<ChatOptions> = {
  modal: false,
  classic: true,
  blockMatrixIms: false,
  blockExternalIms: false,
  safeChat: true,
  crewNotices: true,
  moveCancelsAfk: true,
  autoAfk: true,
};

/** cl_idleAFKTime default (0x627ce247: 0x44160000 = 600.0 seconds = 10 minutes). */
export const IDLE_AFK_MS = 600_000;
/** Install wordlist loaded by libltprofanity (CDictionary::Init, 0x623cc370). */
export const FILTER_WORDS_PATH = 'resource/misc/filterwords.txt';
/** Safe Chat toggle notices (0x62255292) and /safechat command (0x622535a4). */
export const SAFE_CHAT_STR = {
  command: 0x1e000010,
  enabled: 0x1e000013,
  disabled: 0x1e000014,
} as const;
/** Crew status change notice stringtable IDs (0x621a9d3b..62). */
export const CREW_STATUS_STR = {
  online: 0xaa00011a,
  offline: 0xaa00011b,
  afk: 0xaa00011c,
  changed: 0xaa000005,
} as const;

/** Sanitizes a persisted chatOptions object against the client.dll defaults. */
export function cleanChatOptions(raw: unknown): ChatOptions {
  const out: ChatOptions = { ...DEFAULT_CHAT_OPTIONS };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const o = raw as Record<string, unknown>;
  for (const row of OPTION_ROWS) {
    if (typeof o[row.id] === 'boolean') out[row.id] = o[row.id] as boolean;
  }
  return out;
}

/** Parses the install's resource/misc/filterwords.txt (skips blank lines and '#' comments, uppercases words). */
export function parseFilterWords(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const w = line.toUpperCase();
    if (!seen.has(w)) { seen.add(w); out.push(w); }
  }
  return out;
}

// ASCII leet-speak normalization from CDirtyWordFilter::Replace (0x623cd9e0..0x623cda2e).
const LEET_MAP: Record<string, string> = {
  '0': 'O', '1': 'I', '!': 'I', '|': 'I', '3': 'E', '4': 'A', '@': 'A', '5': 'S', '$': 'S', '6': 'G', '9': 'G', '7': 'T', '8': 'B',
};
function normalizeFilterToken(token: string): string {
  let out = '';
  for (let i = 0; i < token.length; i++) {
    const ch = token[i].toUpperCase();
    const mapped = LEET_MAP[ch] ?? ch;
    if (mapped >= 'A' && mapped <= 'Z') out += mapped;
  }
  return out;
}

/**
 * Masks words from `filterwords.txt` with '*' of equal length (CDirtyWordFilter::Filter, 0x623cdde0 / 0x623cdb32
 * `mov eax, 0x2a2a2a2a`). Whole-token matching avoids false positives inside unrelated words without loading the 1.9 MB
 * dictionary.txt.
 */
export function filterProfanity(text: string, words: readonly string[] | ReadonlySet<string>): string {
  const set = words instanceof Set ? words : new Set(words);
  if (!text || set.size === 0) return text;
  return text.replace(/[A-Za-z0-9!@$|]+/g, (tok) => {
    const norm = normalizeFilterToken(tok);
    return norm && set.has(norm) ? '*'.repeat(tok.length) : tok;
  });
}

/**
 * External IM senders (AIM / cross-game SOE gateway, client.dll 0x6224e810 -> 3) carry a '+' network prefix that is
 * NOT the Matrix Online prefix (`SOE+MXO+...`, which 0x6224e810 classifies as 1 or 2 = Matrix IM).
 */
export const isExternalImSender = (rawFrom: string): boolean => rawFrom.includes('+') && !/^SOE\+MXO\+/i.test(rawFrom);

/**
 * Whether an incoming tell from `from` is allowed (client.dll 0x62253420):
 *  - buddies are always allowed (case-insensitive, matching either stripped handle or raw address);
 *  - non-buddy Matrix IMs (plain handle or `SOE+MXO+...`) are blocked when `blockMatrixIms` is true (0x6225348f);
 *  - non-buddy External IMs (other '+' gateway prefixes) are blocked when `blockExternalIms` is true (0x62253456).
 */
export function allowIncomingTell(
  from: string | null | undefined,
  buddies: Iterable<string>,
  opts: Pick<ChatOptions, 'blockMatrixIms' | 'blockExternalIms'>,
  rawFrom?: string | null,
): boolean {
  if (!from) return true;
  const addr = rawFrom ?? from;
  const external = isExternalImSender(addr);
  if (external ? !opts.blockExternalIms : !opts.blockMatrixIms) return true;
  const lowFrom = from.toLowerCase();
  const lowAddr = addr.toLowerCase();
  for (const b of buddies) {
    const lb = b.toLowerCase();
    if (lb === lowFrom || lb === lowAddr) return true;
  }
  return false;
}

const CHANNEL_PREFIX_RE = /^\/(team|tc|crew|cc|faction|fc|say|area|s)(?:\s+.*)?$/i;
const PREFIX_TO_CHANNEL: Record<string, string> = {
  team: 'team', tc: 'team',
  crew: 'crew', cc: 'crew',
  faction: 'faction', fc: 'faction',
  say: 'area', area: 'area', s: 'area',
};

/**
 * Next active chat channel after sending `raw` (client.dll 0x62069726):
 *  - When `classic` is true (default), only a bare channel command (`/team`, `/crew`, `/faction`, `/say`, `/area`)
 *    switches the active channel; `/team hello` sends once without changing the active channel.
 *  - When `classic` is false, sending with any channel prefix (`/tc`, `/team`, `/cc`, `/crew`, `/fc`, `/faction`,
 *    `/s`, `/say`, `/area`) switches the active channel to that channel (0x62069740 -> 0x62068e50).
 */
export function stickyChannelAfterSend(raw: string, currentChannel: string, classic: boolean): string {
  const trimmed = raw.trim();
  const bare = /^\/(team|crew|faction|say|area)\s*$/i.exec(trimmed);
  if (bare) return PREFIX_TO_CHANNEL[bare[1].toLowerCase()] ?? currentChannel;
  if (classic) return currentChannel;
  const m = CHANNEL_PREFIX_RE.exec(trimmed);
  return m ? (PREFIX_TO_CHANNEL[m[1].toLowerCase()] ?? currentChannel) : currentChannel;
}

/** Formats a crew member online/offline/AFK notice (client.dll 0x621a9d10). */
export function crewStatusNotice(handle: string, status: 1 | 2 | 3 | number, str?: (id: number) => string | undefined): string {
  const id = status === 1 ? CREW_STATUS_STR.online
    : status === 2 ? CREW_STATUS_STR.offline
    : status === 3 ? CREW_STATUS_STR.afk
    : CREW_STATUS_STR.changed;
  const fallback = status === 1 ? 'Crew member [%s] has come online.'
    : status === 2 ? 'Crew member [%s] has gone offline.'
    : status === 3 ? 'Crew member [%s] is now AFK.'
    : 'Crew member [%s] online status change.';
  const tpl = str?.(id) ?? fallback;
  return tpl.includes('%s') ? tpl.replace('%s', handle) : `${tpl} ${handle}`;
}

/** Chat font sizes: the Option widget, the .uia font class (UIA_FONT) and its pixel size. */
export const FONT_SIZES = [
  { option: 'Option_Font_Tiny', font: 1, px: 9 },
  { option: 'Option_Font_Small', font: 0, px: 10 },
  { option: 'Option_Font_Normal', font: 2, px: 12 },
  { option: 'Option_Font_Large', font: 3, px: 13 },
] as const;
/** The chat's own font: frankgoth_small (font class 0), what the chat lines are drawn in. */
export const DEFAULT_CHAT_FONT = 0;
export const fontSize = (font: number) => FONT_SIZES.find((f) => f.font === font) ?? FONT_SIZES[1];

/** The active-channel dropdown (0x62871e08 / 0x62871df8) as the web's chat channels. */
export const ACTIVE_CHANNELS = [
  { str: 0x010003dd, name: 'Area', channel: 'area' },
  { str: 0x28000008, name: 'Team', channel: 'team' },
  { str: 0x01000038, name: 'Crew', channel: 'crew' },
  { str: 0x01000051, name: 'Faction', channel: 'faction' },
] as const;

export const COLOR_PICK_STR = { red: 0xaa0000ef, green: 0xaa0000f1, blue: 0xaa0000f0, title: 0x5a00000a } as const;

/** '#rrggbb' (or 'rgb(r, g, b)' / '#rgb') → [r, g, b]; null when it is neither. */
export function parseColor(c: string | undefined | null): [number, number, number] | null {
  if (!c) return null;
  let m = /^#([0-9a-f]{6})$/i.exec(c.trim());
  if (m) { const n = parseInt(m[1], 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(c.trim());
  if (m) return [parseInt(m[1] + m[1], 16), parseInt(m[2] + m[2], 16), parseInt(m[3] + m[3], 16)];
  m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(c.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
export const hexColor = (rgb: readonly number[]) => '#' + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
/** A saved colour override, or undefined when it isn't one. */
export const cleanColor = (c: unknown) => (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c.toLowerCase() : undefined);
