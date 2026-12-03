/**
 * Stock Compass.uia (0x02000071) minimize/restore (`CmpH` / `CmpS`) and Character / Operations popup menus
 * (`CmpC` / `CmpM`), verified against client.dll 7.6005:
 *
 *  1. Minimize / Restore (`Compass_ButtonHide` -> `CmpH` 0x6207f162; `Compass_ButtonShow` -> `CmpS` 0x6207f1ea):
 *     - `CmpH` hides `Compass_ButtonHide` ([esi+0x8c]) and shows `Compass_ButtonShow` ([esi+0x90], containing
 *       `Compass_Button_Character_Small` and `Compass_Button_Mission_Small`), persisting `CompassMinimized` (0x6207cc39).
 *     - `CmpS` restores `Compass_ButtonHide` and hides `Compass_ButtonShow`.
 *
 *  2. Character popup menu (`Compass_Button_Character` / `Compass_Button_Character_Small` -> `CmpC` 0x6207ed00):
 *     - Builds `PopupMenu.uia` (0x020000a1) right-aligned directly above the button's parent frame
 *       (`Compass_Frame_Character` or `CUIStaticImage-5`, 0x6207f0a9..0x6207f0c9); a second click closes (0x6207ed30).
 *     - Items in exact insertion order (keybinding tokens expanded via 0x622666e0):
 *         1. 0x8800004b "Inventory (%IPMCI)"   (`TInv`) -> Inventory
 *         2. 0x8000007a "Upgrade (%UPMCI)"     (`TUgr`) -> Upgrade / LevelUp
 *         3. 0x88000042 "Actions (%APMCI)"     (`TAbl`) -> Abilities
 *         4. 0x8800004e "Status (%SPMCI)"      (`TSta`) -> Character / Status
 *         5. 0xc60027c4 "Background"           (`TBac`) -> EditBackground / Player Info
 *         6. 0x02000159 "Simulacra (%SIMMCI)"  (`TSim`) -> only while active simulacra > 0 (0x6207ee7b..0x6207ee9d)
 *
 *  3. Operations popup menu (`Compass_Button_Mission` / `Compass_Button_Mission_Small` -> `CmpM` 0x6207eae0):
 *     - Builds `PopupMenu.uia` left-aligned directly above the button's parent frame
 *       (`Compass_Frame_Mission` or `CUIStaticImage-4`, 0x6207ecaa..0x6207ecd1); a second click closes (0x6207eb1d).
 *     - Items in exact insertion order:
 *         1. 0x8800004f "Mission (%MPMCI)"     (`TMsn`) -> Missions
 *         2. 0x88000050 "Map (%MAPMCI)"        (`TMap`) -> Map
 *         3. 0xaa00012c "Atlas (%ATLMCI)"      (`TAts`) -> Atlas (not available in web client -> disabled)
 *         4. "Email" (UTF-16LE at 0x62872f14)  (`TEml`) -> Mail inbox
 *         5. 0x88000051 "Team (%TPMCI)"        (`Team`) -> Mission Team
 */

export const COMPASS_MENU_STR = {
  inventory: 0x8800004b,
  upgrade: 0x8000007a,
  actions: 0x88000042,
  status: 0x8800004e,
  background: 0xc60027c4,
  simulacra: 0x02000159,
  mission: 0x8800004f,
  map: 0x88000050,
  atlas: 0xaa00012c,
  team: 0x88000051,
} as const;

export const COMPASS_MENU_ROW_HEIGHT = 22;
export const COMPASS_MENU_FRAME_PAD = 12;
export const COMPASS_MENU_MIN_WIDTH = 140;
export const COMPASS_MENU_MAX_WIDTH = 200;

export type CompassMenuKind = 'character' | 'operations';

export type CompassMenuAction =
  | 'inventory'
  | 'upgrade'
  | 'abilities'
  | 'character'
  | 'background'
  | 'simulacra'
  | 'missions'
  | 'map'
  | 'atlas'
  | 'mail'
  | 'team';

export interface CompassMenuItem {
  readonly action: CompassMenuAction;
  readonly fourcc: string;
  readonly label: string;
  readonly enabled: boolean;
  readonly tip?: string;
}

export type StringLookup = (id: number) => string | undefined;

/** Default web HUD keybind labels for client.dll's %*MCI tokens (matching src/input/hud-actions.ts). */
export const DEFAULT_COMPASS_KEYS: Readonly<Record<string, string | undefined>> = {
  IPMCI: 'I',
  UPMCI: undefined,
  APMCI: 'K',
  SPMCI: 'U',
  SIMMCI: undefined,
  MPMCI: 'J',
  MAPMCI: 'M',
  ATLMCI: undefined,
  TPMCI: 'P',
};

/**
 * Expands client.dll's keybinding tokens (`0x622666e0`, e.g. `"Inventory (%IPMCI)"` -> `"Inventory (I)"`),
 * dropping the parenthesised suffix cleanly when an action has no bound hotkey (e.g. `"Upgrade (%UPMCI)"` -> `"Upgrade"`).
 */
export function formatCompassMenuLabel(
  raw: string,
  keys: Readonly<Record<string, string | undefined>> = DEFAULT_COMPASS_KEYS,
): string {
  return raw
    .replace(/\s*\(%([A-Za-z0-9_]+)\)/g, (_m, tok: string) => {
      const k = keys[tok.toUpperCase()];
      return k ? ` (${k})` : '';
    })
    .replace(/%([A-Za-z0-9_]+)/g, (_m, tok: string) => keys[tok.toUpperCase()] ?? '')
    .trim();
}

export interface CharacterMenuState {
  hasSimulacra?: boolean;
  canBackground?: boolean;
  canSimulacra?: boolean;
}

/** Builds the Compass Character (`CmpC`, 0x6207ed00) popup menu items in exact stock order. */
export function characterMenuItems(
  state: CharacterMenuState = {},
  str?: StringLookup,
  keys: Readonly<Record<string, string | undefined>> = DEFAULT_COMPASS_KEYS,
): CompassMenuItem[] {
  const lbl = (id: number, fallback: string) => formatCompassMenuLabel(str?.(id) || fallback, keys);
  const out: CompassMenuItem[] = [
    { action: 'inventory', fourcc: 'TInv', label: lbl(COMPASS_MENU_STR.inventory, 'Inventory (%IPMCI)'), enabled: true },
    { action: 'upgrade', fourcc: 'TUgr', label: lbl(COMPASS_MENU_STR.upgrade, 'Upgrade (%UPMCI)'), enabled: true },
    { action: 'abilities', fourcc: 'TAbl', label: lbl(COMPASS_MENU_STR.actions, 'Actions (%APMCI)'), enabled: true },
    { action: 'character', fourcc: 'TSta', label: lbl(COMPASS_MENU_STR.status, 'Status (%SPMCI)'), enabled: true },
    {
      action: 'background',
      fourcc: 'TBac',
      label: lbl(COMPASS_MENU_STR.background, 'Background'),
      enabled: state.canBackground ?? true,
      tip: state.canBackground === false ? 'Background Editor is not available right now.' : undefined,
    },
  ];
  if (state.hasSimulacra) {
    out.push({
      action: 'simulacra',
      fourcc: 'TSim',
      label: lbl(COMPASS_MENU_STR.simulacra, 'Simulacra (%SIMMCI)'),
      enabled: state.canSimulacra ?? true,
    });
  }
  return out;
}

export interface OperationsMenuState {
  canMail?: boolean;
  canAtlas?: boolean;
}

const ATLAS_TIP = 'Opens the stock client\'s World Atlas view; not available in the web client.';

/** Builds the Compass Operations (`CmpM`, 0x6207eae0) popup menu items in exact stock order. */
export function operationsMenuItems(
  state: OperationsMenuState = {},
  str?: StringLookup,
  keys: Readonly<Record<string, string | undefined>> = DEFAULT_COMPASS_KEYS,
): CompassMenuItem[] {
  const lbl = (id: number, fallback: string) => formatCompassMenuLabel(str?.(id) || fallback, keys);
  return [
    { action: 'missions', fourcc: 'TMsn', label: lbl(COMPASS_MENU_STR.mission, 'Mission (%MPMCI)'), enabled: true },
    { action: 'map', fourcc: 'TMap', label: lbl(COMPASS_MENU_STR.map, 'Map (%MAPMCI)'), enabled: true },
    {
      action: 'atlas',
      fourcc: 'TAts',
      label: lbl(COMPASS_MENU_STR.atlas, 'Atlas (%ATLMCI)'),
      enabled: state.canAtlas ?? false,
      tip: state.canAtlas ? undefined : ATLAS_TIP,
    },
    {
      action: 'mail',
      fourcc: 'TEml',
      label: 'Email', // client.dll 0x62872f14 hardcoded UTF-16LE "Email"
      enabled: state.canMail ?? true,
      tip: state.canMail === false ? 'Email is not available right now.' : undefined,
    },
    { action: 'team', fourcc: 'Team', label: lbl(COMPASS_MENU_STR.team, 'Team (%TPMCI)'), enabled: true },
  ];
}

export function compassMenuFrameHeight(itemCount: number): number {
  return COMPASS_MENU_FRAME_PAD + Math.max(1, itemCount) * COMPASS_MENU_ROW_HEIGHT;
}

export function compassMenuFrameWidth(items: readonly CompassMenuItem[]): number {
  let maxChars = 0;
  for (const it of items) if (it.label.length > maxChars) maxChars = it.label.length;
  return Math.max(COMPASS_MENU_MIN_WIDTH, Math.min(COMPASS_MENU_MAX_WIDTH, 24 + maxChars * 7));
}

/**
 * Places `Popup_Frame` directly above the compass button's parent frame:
 *  - Character (`CmpC`, 0x6207f0a9..0x6207f0c9): right-aligned (`x = anchor.x + anchor.w - popup.w`, `y = anchor.y - popup.h`).
 *  - Operations (`CmpM`, 0x6207ecaa..0x6207ecd1): left-aligned (`x = anchor.x`, `y = anchor.y - popup.h`).
 * Both are clamped inside `screen`.
 */
export function placeCompassMenu(
  kind: CompassMenuKind,
  anchor: { x: number; y: number; w: number; h: number },
  popup: { w: number; h: number },
  screen: { w: number; h: number },
): { x: number; y: number } {
  const maxX = Math.max(0, screen.w - popup.w);
  const maxY = Math.max(0, screen.h - popup.h);
  const rawX = kind === 'character' ? anchor.x + anchor.w - popup.w : anchor.x;
  const x = Math.max(0, Math.min(maxX, rawX));
  const y = Math.max(0, Math.min(maxY, anchor.y - popup.h));
  return { x, y };
}
