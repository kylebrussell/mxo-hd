/**
 * Stock Chat_Text.uia (0x0200008c) & Chat_Toolbar.uia (0x0200008a) popup menus and pane splitters,
 * verified against client.dll 7.6005:
 *
 *  1. `Chat_Text_Button_Chat` (action `ChCX`, Tooltip_ID 0xce00000f "Chat Options"):
 *     - Handler 0x62070ace -> 0x62070450 builds PopupMenu.uia (0x020000a1) directly above the button
 *       (0x620706a0..0x62070712); a second click toggles it closed (0x62070477).
 *     - 6 entries in exact insertion order:
 *         1. 0xaa000101 "Area Chat"    (`ChAT`, 0)  always enabled
 *         2. 0x5a000014 "Team Chat"    (`ChAT`, 5)  enabled iff in a team (0x6223d070(5)), else `NoOp`
 *         3. 0xaa000102 "Crew Chat"    (`ChAT`, 4)  enabled iff in a crew, else `NoOp`
 *         4. 0xaa000103 "Faction Chat" (`ChAT`, 3)  enabled iff in a faction, else `NoOp`
 *         5. 0xaa00010b "Options"      (`CORn`)     toggles Chat_Options.uia (view 0x3a, 0x62070b0e)
 *         6. 0xc60027c9 "AFK"          (`ChAF`)     toggles AFK (/afk)
 *
 *  2. `Chat_Text_Button_Community` / `ChatTBar_Btn_Comm` (action `ChcX`, Tooltip_ID 0xce00000e "Friends"):
 *     - Handler 0x62070ad5 -> 0x620707b0 builds PopupMenu.uia directly above the button (second click closes):
 *         1. 0xaa0000fe "Buddy List"   (`ChBE`)     toggles Chat_BuddyList.uia
 *         2. 0xaa0000ff "Crew"         (`TCrw`)     toggles Crew window
 *         3. 0xaa000100 "Faction"      (`TFac`)     toggles Faction window
 *
 *  3. `ChatOptions_SubMenu` (action `SMCO`, Tooltip_ID 0xce000010 "Emotes and Commands"):
 *     - Handler 0x6206ab40 -> 0x6206a810 loads `resource/misc/chat_commands.xml` (0x6206a5d7,
 *       `CHAT_MENU_ELEMENT` with `nameid`, `commandid`, `autoexecute`) and builds a hierarchical
 *       PopupMenu.uia via 0x6206a240 (`SMPO` submenu entries with flag 0x2 / `Popup_Icon_More`;
 *       `SMAC` leaf entries).
 *     - Leaf click (`SMAC`, 0x6206a952): resolves `str(commandid)` + `" "` (0x2e00002e), writes into
 *       `Chat_Text_Input` and focuses it (0x62066950); if `autoexecute="1"` (`[ebx+0x20] & 1`),
 *       immediately submits (0x62069600).
 *
 *  4. Chat pane right-click context menu (0x6206acc1 `MRDn` -> 0x62069e60 / 0x62069fb0):
 *     - `Chat_SystemList_Anchor`: 0xaa00010a "Filters" (`ChFO`) + 0x010003c0 "Clear" (`ChCS`).
 *     - `Chat_List_Anchor`: "Filters" (`ChFO`) + "Clear" (`ChCT`), plus on a remote player line:
 *       0xaa000029 "Reply", 0xaa00002e "Add to...", and Ignore / 0xaa00005c "Un-Ignore".
 *
 *  5. Draggable horizontal splitters (`SpHz`, 0x6206ae0c..0x6206aec5):
 *     - `Chat_MessageDivider` (0x62063190): adjusts `Chat_SystemList_Anchor` and `Chat_List_Anchor`,
 *       clamping both panes to >= 0x22 (34 px).
 *     - `Chat_TextDivider` (0x62063370): adjusts `Chat_List_Anchor` and `Chat_Text_Input`,
 *       clamping both to >= 0x22 (34 px) with a 5 px bottom margin inside `Chat_Window_Main`.
 */

import type { Rect } from './art';

export const CHAT_COMMANDS_PATH = 'resource/misc/chat_commands.xml';

/** stringtable_client.sta IDs verified from client.dll 7.6005. */
export const CHAT_MENU_STR = {
  areaChat: 0xaa000101,
  teamChat: 0x5a000014,
  crewChat: 0xaa000102,
  factionChat: 0xaa000103,
  options: 0xaa00010b,
  afk: 0xc60027c9,
  buddyList: 0xaa0000fe,
  crew: 0xaa0000ff,
  faction: 0xaa000100,
  filters: 0xaa00010a,
  clear: 0x010003c0,
  reply: 0xaa000029,
  addTo: 0xaa00002e,
  unignore: 0xaa00005c,
  space: 0x2e00002e,
} as const;

/** PopupMenu.uia metrics (client.dll 0x6207bcce row height 0x16 = 22 px). */
export const CHAT_MENU_ROW_HEIGHT = 22;
export const CHAT_MENU_FRAME_PAD = 12;
export const CHAT_MENU_MIN_WIDTH = 140;
export const CHAT_MENU_MAX_WIDTH = 220;

/** Minimum pane height enforced by ViewChat divider drag handlers (0x62063266 / 0x6206342a: 0x22 = 34 px). */
export const CHAT_DIVIDER_MIN_PANE_H = 0x22;
/** Bottom padding inside Chat_Window_Main below Chat_Text_Input (0x6206346f: -0x5). */
export const CHAT_INPUT_BOTTOM_MARGIN = 5;

export type ChatMenuKind = 'chat' | 'community' | 'commands' | 'pane';

export type ChatMenuAction =
  | 'area'
  | 'team'
  | 'crew'
  | 'faction'
  | 'options'
  | 'afk'
  | 'buddyList'
  | 'openCrew'
  | 'openFaction'
  | 'submenu'
  | 'command'
  | 'filters'
  | 'clearSystem'
  | 'clearText'
  | 'reply'
  | 'addBuddy'
  | 'ignore'
  | 'unignore';

export interface ChatMenuEntry {
  readonly action: ChatMenuAction;
  readonly fourcc: string;
  readonly label: string;
  readonly enabled: boolean;
  readonly command?: string;
  readonly autoExecute?: boolean;
  readonly handle?: string;
  readonly children?: readonly ChatMenuEntry[];
}

export interface ChatCommandNode {
  readonly name: string;
  readonly nameId: number;
  readonly command: string;
  readonly commandId: number;
  readonly autoExecute: boolean;
  readonly children: ChatCommandNode[];
}

export type StringLookup = (id: number) => string | undefined;

function parseHexOrDec(raw: string | undefined): number {
  if (!raw) return 0;
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  const n = Number(trimmed);
  return Number.isFinite(n) ? (n >>> 0) : 0;
}

function unescapeXml(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function parseAttrs(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Za-z_][A-Za-z0-9_-]*)\s*=\s*"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) out[m[1].toLowerCase()] = unescapeXml(m[2]);
  return out;
}

/**
 * Parses `resource/misc/chat_commands.xml` (`CHAT_COMMAND_TABLE` / nested `CHAT_MENU_ELEMENT`)
 * identically to client.dll 0x6206a490..0x6206a57d (`nameid`, `commandid`, `autoexecute`).
 */
export function parseChatCommandsXml(xml: string, str?: StringLookup): ChatCommandNode[] {
  const roots: ChatCommandNode[] = [];
  const stack: ChatCommandNode[] = [];
  const tagRe = /<(\/?)CHAT_MENU_ELEMENT\b([^>]*?)(\/?)>/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(xml))) {
    const closing = m[1] === '/';
    const selfClosing = m[3] === '/';
    if (closing) {
      stack.pop();
      continue;
    }
    const attrs = parseAttrs(m[2]);
    const nameId = parseHexOrDec(attrs.nameid);
    const commandId = parseHexOrDec(attrs.commandid);
    const autoExecute = parseHexOrDec(attrs.autoexecute) !== 0;
    // client.dll 0x6206a4f9 / 0x6206a98e resolves nameid and commandid via stringtable_client.sta
    const name = (nameId ? str?.(nameId) : undefined)?.trim() || attrs.name?.trim() || '';
    const command = (commandId ? str?.(commandId) : undefined)?.trim() || attrs.cmd?.trim() || '';
    const node: ChatCommandNode = { name, nameId, command, commandId, autoExecute, children: [] };
    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(node);
    else roots.push(node);
    if (!selfClosing) stack.push(node);
  }
  return roots;
}

/** Converts parsed `CHAT_MENU_ELEMENT` nodes into PopupMenu entries (`SMPO` / `SMAC`, client.dll 0x6206a240). */
export function chatCommandMenuEntries(nodes: readonly ChatCommandNode[]): ChatMenuEntry[] {
  const out: ChatMenuEntry[] = [];
  for (const n of nodes) {
    if (!n.name) continue;
    if (n.children.length > 0) {
      const kids = chatCommandMenuEntries(n.children);
      if (kids.length > 0) {
        out.push({ action: 'submenu', fourcc: 'SMPO', label: n.name, enabled: true, children: kids });
      }
    } else if (n.command) {
      out.push({
        action: 'command',
        fourcc: 'SMAC',
        label: n.name,
        enabled: true,
        command: n.command,
        autoExecute: n.autoExecute,
      });
    }
  }
  return out;
}

/** Builds the `Chat_Text_Button_Chat` (`ChCX`, 0x62070450) popup menu items in exact stock order. */
export function chatButtonMenuItems(
  state: { inTeam: boolean; inCrew: boolean; inFaction: boolean },
  str?: StringLookup,
): ChatMenuEntry[] {
  const s = (id: number, fallback: string) => str?.(id) || fallback;
  return [
    { action: 'area', fourcc: 'ChAT', label: s(CHAT_MENU_STR.areaChat, 'Area Chat'), enabled: true },
    { action: 'team', fourcc: state.inTeam ? 'ChAT' : 'NoOp', label: s(CHAT_MENU_STR.teamChat, 'Team Chat'), enabled: state.inTeam },
    { action: 'crew', fourcc: state.inCrew ? 'ChAT' : 'NoOp', label: s(CHAT_MENU_STR.crewChat, 'Crew Chat'), enabled: state.inCrew },
    { action: 'faction', fourcc: state.inFaction ? 'ChAT' : 'NoOp', label: s(CHAT_MENU_STR.factionChat, 'Faction Chat'), enabled: state.inFaction },
    { action: 'options', fourcc: 'CORn', label: s(CHAT_MENU_STR.options, 'Options'), enabled: true },
    { action: 'afk', fourcc: 'ChAF', label: s(CHAT_MENU_STR.afk, 'AFK'), enabled: true },
  ];
}

/** Builds the `Chat_Text_Button_Community` / `ChatTBar_Btn_Comm` (`ChcX`, 0x620707b0) popup menu items. */
export function communityButtonMenuItems(
  state: { canCrew?: boolean; canFaction?: boolean } = {},
  str?: StringLookup,
): ChatMenuEntry[] {
  const s = (id: number, fallback: string) => str?.(id) || fallback;
  return [
    { action: 'buddyList', fourcc: 'ChBE', label: s(CHAT_MENU_STR.buddyList, 'Buddy List'), enabled: true },
    { action: 'openCrew', fourcc: 'TCrw', label: s(CHAT_MENU_STR.crew, 'Crew'), enabled: state.canCrew ?? true },
    { action: 'openFaction', fourcc: 'TFac', label: s(CHAT_MENU_STR.faction, 'Faction'), enabled: state.canFaction ?? true },
  ];
}

/** Builds the chat pane right-click context menu (client.dll 0x62069e60 / 0x62069fb0). */
export function chatPaneMenuItems(
  pane: 'system' | 'text',
  lineContext: { sender?: string; ignored?: boolean; isSelf?: boolean } | null,
  str?: StringLookup,
): ChatMenuEntry[] {
  const s = (id: number, fallback: string) => str?.(id) || fallback;
  const out: ChatMenuEntry[] = [];
  if (pane === 'text' && lineContext?.sender && !lineContext.isSelf) {
    out.push({ action: 'reply', fourcc: 'ChRT', label: s(CHAT_MENU_STR.reply, 'Reply'), enabled: true, handle: lineContext.sender });
    out.push({ action: 'addBuddy', fourcc: 'ChBD', label: s(CHAT_MENU_STR.addTo, 'Add to...'), enabled: true, handle: lineContext.sender });
    if (lineContext.ignored) {
      out.push({ action: 'unignore', fourcc: 'ChTI', label: s(CHAT_MENU_STR.unignore, 'Un-Ignore'), enabled: true, handle: lineContext.sender });
    } else {
      out.push({ action: 'ignore', fourcc: 'ChTI', label: 'Ignore', enabled: true, handle: lineContext.sender });
    }
  }
  out.push({ action: 'filters', fourcc: 'ChFO', label: s(CHAT_MENU_STR.filters, 'Filters'), enabled: true });
  out.push({
    action: pane === 'system' ? 'clearSystem' : 'clearText',
    fourcc: pane === 'system' ? 'ChCS' : 'ChCT',
    label: s(CHAT_MENU_STR.clear, 'Clear'),
    enabled: true,
  });
  return out;
}

/** Computes the text inserted into `Chat_Text_Input` for a leaf `SMAC` command (client.dll 0x6206a97c..0x6206a9c0). */
export function chatCommandInput(
  entry: Pick<ChatMenuEntry, 'command' | 'autoExecute'>,
  str?: StringLookup,
): { text: string; autoExecute: boolean } {
  const cmd = (entry.command ?? '').trim();
  const sep = str?.(CHAT_MENU_STR.space) ?? ' ';
  return { text: cmd ? cmd + sep : '', autoExecute: !!entry.autoExecute };
}

/** Popup_Frame height for `itemCount` rows (border + 22 px per row, clamped to at least one row). */
export function chatMenuFrameHeight(itemCount: number): number {
  return CHAT_MENU_FRAME_PAD + Math.max(1, itemCount) * CHAT_MENU_ROW_HEIGHT;
}

/** Computes a comfortable Popup_Frame width (in design px) for the longest label + optional submenu arrow. */
export function chatMenuFrameWidth(items: readonly ChatMenuEntry[]): number {
  let maxChars = 0;
  let hasSub = false;
  for (const it of items) {
    if (it.label.length > maxChars) maxChars = it.label.length;
    if (it.children && it.children.length > 0) hasSub = true;
  }
  const est = 24 + maxChars * 7 + (hasSub ? 18 : 0);
  return Math.max(CHAT_MENU_MIN_WIDTH, Math.min(CHAT_MENU_MAX_WIDTH, est));
}

/**
 * Places a popup directly above `anchor`, left-aligned with `anchor.x` (client.dll 0x620706a0..0x62070712),
 * clamped inside `screen`.
 */
export function placeChatMenuAbove(
  anchor: { x: number; y: number; w: number; h: number },
  popup: { w: number; h: number },
  screen: { w: number; h: number },
): { x: number; y: number } {
  const maxX = Math.max(0, screen.w - popup.w);
  const maxY = Math.max(0, screen.h - popup.h);
  const x = Math.max(0, Math.min(maxX, anchor.x));
  const y = Math.max(0, Math.min(maxY, anchor.y - popup.h));
  return { x, y };
}

/** Places a context menu at a pointer position, clamped inside `screen`. */
export function placeChatMenuAt(
  point: { x: number; y: number },
  popup: { w: number; h: number },
  screen: { w: number; h: number },
): { x: number; y: number } {
  const maxX = Math.max(0, screen.w - popup.w);
  const maxY = Math.max(0, screen.h - popup.h);
  return {
    x: Math.max(0, Math.min(maxX, point.x)),
    y: Math.max(0, Math.min(maxY, point.y)),
  };
}

/** Places a nested submenu flyout beside `parent` at `rowTop`, flipping left if it would overflow right. */
export function placeChatSubmenu(
  parent: { x: number; y: number; w: number; h: number },
  rowTop: number,
  popup: { w: number; h: number },
  screen: { w: number; h: number },
): { x: number; y: number } {
  const maxX = Math.max(0, screen.w - popup.w);
  const maxY = Math.max(0, screen.h - popup.h);
  const rightX = parent.x + parent.w - 2;
  const x = rightX + popup.w <= screen.w
    ? Math.max(0, rightX)
    : Math.max(0, Math.min(maxX, parent.x - popup.w + 2));
  const y = Math.max(0, Math.min(maxY, rowTop));
  return { x, y };
}

export interface MessageDividerRects {
  readonly sys: Rect;
  readonly msgDiv: Rect;
  readonly text: Rect;
  readonly textDiv: Rect;
}

/**
 * Computes new rects when dragging `Chat_MessageDivider` vertically to `targetY` (design space),
 * matching client.dll 0x62063190..0x620632df (min pane height 0x22 = 34 px above and below).
 */
export function computeMessageDividerLayout(
  cur: MessageDividerRects,
  targetY: number,
): { sys: Rect; msgDiv: Rect; text: Rect } {
  const gap = Math.max(0, cur.msgDiv.y - (cur.sys.y + cur.sys.h));
  const minY = cur.sys.y + CHAT_DIVIDER_MIN_PANE_H + gap;
  // client.dll 0x62063274: lea ecx, [eax + eax*1 + 0x22] (2 * gap + 34 px min height below msgDiv)
  const maxY = cur.textDiv.y - 2 * gap - CHAT_DIVIDER_MIN_PANE_H - cur.msgDiv.h;
  const y = maxY < minY ? cur.msgDiv.y : Math.round(Math.max(minY, Math.min(maxY, targetY)));
  const sysH = y - gap - cur.sys.y;
  const textY = y + cur.msgDiv.h + gap;
  const textH = cur.textDiv.y - gap - textY;
  return {
    sys: { ...cur.sys, h: sysH },
    msgDiv: { ...cur.msgDiv, y },
    text: { ...cur.text, y: textY, h: textH },
  };
}

export interface TextDividerRects {
  readonly main: Rect;
  readonly text: Rect;
  readonly textDiv: Rect;
  readonly input: Rect;
}

/**
 * Computes new rects when dragging `Chat_TextDivider` vertically to `targetY` (design space),
 * matching client.dll 0x62063370..0x620634a9 (min 0x22 = 34 px for both text list and input box,
 * 5 px bottom margin inside `Chat_Window_Main`).
 */
export function computeTextDividerLayout(
  cur: TextDividerRects,
  targetY: number,
): { text: Rect; textDiv: Rect; input: Rect } {
  const gap = Math.max(0, cur.textDiv.y - (cur.text.y + cur.text.h));
  const bottom = cur.main.y + cur.main.h - CHAT_INPUT_BOTTOM_MARGIN;
  const minY = cur.text.y + CHAT_DIVIDER_MIN_PANE_H + gap;
  const maxY = bottom - CHAT_DIVIDER_MIN_PANE_H - gap - cur.textDiv.h;
  const y = maxY < minY ? cur.textDiv.y : Math.round(Math.max(minY, Math.min(maxY, targetY)));
  const textH = y - gap - cur.text.y;
  const inputY = y + cur.textDiv.h + gap;
  const inputH = bottom - inputY;
  return {
    text: { ...cur.text, h: textH },
    textDiv: { ...cur.textDiv, y },
    input: { ...cur.input, y: inputY, h: inputH },
  };
}
