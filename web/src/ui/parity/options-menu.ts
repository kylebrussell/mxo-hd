/**
 * The Options tab's popup menu (docs/PARITY-GAPS.md #18), as client.dll 7.6005 builds and handles it:
 *  - Tabs.uia (`Tab_Parent`, rid 0x280000b2) holds `Tab_Button_Options` (action `TOpt`, 0x74704f54).
 *  - Handler switch 0x620fee9e: `TOpt` (0x620ff233) calls the menu builder 0x620fec00(button).
 *    - When called without `Tab_Button_Options` (0x620fec18 -> 0x620fee49, e.g. hotkey O), it toggles the Options
 *      window directly (view 0x0a via 0x620fe970).
 *    - When `Tab_Button_Options` is already the popup manager's owner ([popupMgr+0x90] == button, 0x620fec39), it
 *      clears the owner and returns, toggling the popup closed.
 *  - Menu builder 0x620fec00 populates PopupMenu.uia (`Popup_Frame`, rid 0x020000a1, row height 0x16 = 22 px at
 *    0x6207bcce, `Popup_Icon_More` hidden at 0x6207bb67) with these items in order:
 *      1. "Options (%OPMCI)"  0x88000052  TOtS -> 0x620fe970(0x0a)  toggles the Options window (0x622666e0 expands %OPMCI)
 *      2. "World Events"      0x0200014c  TOFT -> if [0x629df555] (FlashTrafficEnabled, default 0) view 0x53
 *                                                 EventMessage.uia (0x620b4610), else browser view 0x28 at
 *                                                 WorldEventURL (http://worldevents.lith.thematrixonline.net/, gone)
 *      3. "Radio"             0x4400000a  RdSh -> only added while [0x629e757c] (DisableMediaPlayer, default 0) == 0;
 *                                                 opens MediaPlayer/Radio view 0x52 (0x620ff129)
 *      4. "Support"           0x020000a0  TOtT -> 0x6223ce60(0)     opens CS Assist (#17)
 *      5. "Help"              0x2800003c  TOtH -> browser view 0x28 at HelpTabURL
 *                                                 (http://manual.lith.thematrixonline.net/, gone)
 *      6. "Jackout"           0xc6001a5a  TOtJ -> 0x6214d180(1)     sends 80 fc 02 (30 s emergency jack-out)
 *  - Placement (0x620fedd5..0x620fee2d): `popup.x = button.x + button.w - popup.w`, `popup.y = button.y - popup.h`
 *    (directly above and right-aligned with `Tab_Button_Options`).
 */

export const OPTIONS_MENU_LAYOUT = { key: 'optionsMenu', rid: 0x020000a1, file: 'PopupMenu', root: 'Popup_Frame' } as const;

/** PopupMenu.uia row height (client.dll 0x6207bcce: push 0x16) and vertical frame border (172 - 160). */
export const OPTIONS_MENU_ROW_HEIGHT = 22;
export const OPTIONS_MENU_FRAME_WIDTH = 140;
export const OPTIONS_MENU_FRAME_PAD = 12;

export type OptionsMenuAction = 'options' | 'worldEvents' | 'radio' | 'support' | 'help' | 'jackout';

export interface OptionsMenuItem {
  readonly action: OptionsMenuAction;
  /** FourCC command id written to [ebp-0x44] in client.dll 0x620fec00 and switched in 0x620fee9e. */
  readonly fourcc: string;
  /** stringtable_client.sta id passed to 0x62420fc0 in 0x620fec00. */
  readonly str: number;
  readonly fallback: string;
  /** Whether the web client can execute this action. */
  readonly enabled: boolean;
  /** Tooltip explaining why a stock item is inactive in the web client, if disabled. */
  readonly tip?: string;
}

const WORLD_EVENTS_TIP = 'Opens WorldEventURL (worldevents.lith.thematrixonline.net) in the client browser; that SOE site is gone.';
const RADIO_TIP = 'Opens the stock client\'s MediaPlayer/Radio view (0x52); not available in the web client.';
const HELP_TIP = 'Opens HelpTabURL (manual.lith.thematrixonline.net) in the client browser; that SOE site is gone.';

/** The stock menu items in client.dll 0x620fec00's exact insertion order. */
export const OPTIONS_MENU_ITEMS: readonly OptionsMenuItem[] = [
  { action: 'options', fourcc: 'TOtS', str: 0x88000052, fallback: 'Options (%OPMCI)', enabled: true },
  { action: 'worldEvents', fourcc: 'TOFT', str: 0x0200014c, fallback: 'World Events', enabled: false, tip: WORLD_EVENTS_TIP },
  { action: 'radio', fourcc: 'RdSh', str: 0x4400000a, fallback: 'Radio', enabled: false, tip: RADIO_TIP },
  { action: 'support', fourcc: 'TOtT', str: 0x020000a0, fallback: 'Support', enabled: true },
  { action: 'help', fourcc: 'TOtH', str: 0x2800003c, fallback: 'Help', enabled: false, tip: HELP_TIP },
  { action: 'jackout', fourcc: 'TOtJ', str: 0xc6001a5a, fallback: 'Jackout', enabled: true },
];

export interface OptionsMenuState {
  /** CConsoleVar DisableMediaPlayer ([0x629e757c], default 0): when non-zero, Radio is omitted (0x620fecd4). */
  disableMediaPlayer?: boolean;
  /** Whether CS Assist is mounted (Support). */
  canSupport?: boolean;
  /** Whether emergency jack-out is available right now (Jackout). */
  canJackout?: boolean;
}

/** Builds the live Options tab popup list, honouring client.dll's DisableMediaPlayer check. */
export function optionsMenuItems(state: OptionsMenuState = {}): OptionsMenuItem[] {
  const out: OptionsMenuItem[] = [];
  for (const item of OPTIONS_MENU_ITEMS) {
    if (item.action === 'radio' && state.disableMediaPlayer) continue;
    if (item.action === 'support') {
      const ok = state.canSupport ?? true;
      out.push(ok ? item : { ...item, enabled: false, tip: 'CS Assist is not available right now.' });
    } else if (item.action === 'jackout') {
      const ok = state.canJackout ?? true;
      out.push(ok ? item : { ...item, enabled: false, tip: 'Jackout is only available in the world.' });
    } else {
      out.push(item);
    }
  }
  return out;
}

/** Expands client.dll's `%OPMCI` keybinding token (0x622666e0) in `"Options (%OPMCI)"` -> `"Options (O)"`. */
export function formatOptionsMenuLabel(raw: string, optionsKey = 'O'): string {
  return raw.replace(/%OPMCI/gi, optionsKey);
}

/** Popup_Frame height for `itemCount` rows (border + 22 px per row, clamped to at least one row). */
export function optionsMenuFrameHeight(itemCount: number): number {
  return OPTIONS_MENU_FRAME_PAD + Math.max(1, itemCount) * OPTIONS_MENU_ROW_HEIGHT;
}

/**
 * Places `Popup_Frame` directly above and right-aligned with `Tab_Button_Options` (client.dll 0x620fee08..0x620fee2d:
 * `x = btn.x + btn.w - pop.w`, `y = btn.y - pop.h`), clamped inside the screen.
 */
export function placeOptionsMenu(
  button: { x: number; y: number; w: number; h: number },
  popup: { w: number; h: number },
  screen: { w: number; h: number },
): { x: number; y: number } {
  const maxX = Math.max(0, screen.w - popup.w);
  const maxY = Math.max(0, screen.h - popup.h);
  const x = Math.max(0, Math.min(maxX, button.x + button.w - popup.w));
  const y = Math.max(0, Math.min(maxY, button.y - popup.h));
  return { x, y };
}
