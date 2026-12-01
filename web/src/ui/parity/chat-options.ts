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
 *  - Options (0x6206dc10): eight checks bound to the client's own settings, and the chat font size (Tiny, Small,
 *    Medium, Large: the frankgoth_{tiny,small,medium,large} bitmap fonts).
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
