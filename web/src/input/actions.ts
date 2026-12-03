/**
 * The named input actions and their default bindings (docs/INPUT.md).
 *
 * Names, groups and labels follow the original client's key-binding window (Options_KeyBinding*.uia, its
 * KeyBindOptions_KeysPage_Action_<n> widgets and the ID_CONFIG_KEYS_* strings of stringtable_client); `orig` is that
 * action number where the original has the action. Web-only actions (fly, the combat keys the web client added before
 * Stage 7, the graphics and key-binding windows) have no `orig`.
 *
 * Presets mirror the original's "Control Presets" (Options_Game.uia: Default, FPS, MMP/"All Chat"):
 *  - `fps` (the web client's layout since Stage 2: WASD with A/D strafing under mouse look, E use, Q withdraw) is
 *    the initial preset, so nothing changes for existing players;
 *  - `classic` is the original's Default movement (W/S forward/back, A/D turn, Q/E strafe, as the native QA tools
 *    drive the retail client), with the web-only keys moved off Q/E.
 * Gamepad bindings are one per action and the same in both presets.
 */

export type ActionGroup = 'move' | 'target' | 'combat' | 'chat' | 'ui' | 'camera';

export interface ActionDef {
  id: string;
  label: string;
  group: ActionGroup;
  /** 'hold': has a held state (movement, run); 'press': fires once per press. */
  kind: 'press' | 'hold';
  /** The original client's action number (KeyBindOptions_KeysPage_Action_<n>), when it has this action. */
  orig?: number;
  /** Fires again on keyboard auto-repeat (e.g. cycling targets while Tab is held). */
  repeat?: boolean;
  /** Only meaningful in this mode; bindings in different contexts don't conflict. */
  context?: 'fly';
  /** Shown in the key-binding window. */
  tip?: string;
}

/** Group titles: the original's pages (ID_CONFIG_KEYS_BTN_*), plus Combat for the interlock keys. */
export const GROUPS: { id: ActionGroup; label: string }[] = [
  { id: 'move', label: 'Movement/Actions' },
  { id: 'target', label: 'Targeting/Hot Bar' },
  { id: 'combat', label: 'Combat' },
  { id: 'chat', label: 'Chat/Community' },
  { id: 'ui', label: 'UI Hotkeys' },
  { id: 'camera', label: 'Camera' },
];

const slot = (n: number): ActionDef => ({ id: `hotbar.slot${n}`, label: `Slot ${n}`, group: 'target', kind: 'press', orig: 59 + n });
/** Bar n (the original's Bar 1-10, actions 70-79): show pane n on the hot bar. */
const bar = (n: number): ActionDef => ({ id: `hotbar.bar${n}`, label: `Bar ${n}`, group: 'target', kind: 'press', orig: 69 + n });
/** The second hot bar row's slots (web: the original binds only the first row). */
const slot2 = (n: number): ActionDef => ({ id: `hotbar.row2.slot${n}`, label: `Row 2 Slot ${n}`, group: 'target', kind: 'press', tip: 'The second hot bar row (Options: Second hotbar row)' });

export const ACTIONS: ActionDef[] = [
  { id: 'move.forward', label: 'Walk Forward', group: 'move', kind: 'hold', orig: 10 },
  { id: 'move.back', label: 'Walk Back', group: 'move', kind: 'hold', orig: 12 },
  { id: 'move.left', label: 'Strafe Left', group: 'move', kind: 'hold', orig: 16 },
  { id: 'move.right', label: 'Strafe Right', group: 'move', kind: 'hold', orig: 17 },
  { id: 'turn.left', label: 'Turn Left', group: 'move', kind: 'hold', orig: 13 },
  { id: 'turn.right', label: 'Turn Right', group: 'move', kind: 'hold', orig: 14 },
  { id: 'move.run', label: 'Run (hold)', group: 'move', kind: 'hold', orig: 11, tip: 'Hold to run instead of walk' },
  { id: 'move.runLock', label: 'Run Lock', group: 'move', kind: 'press', orig: 15, tip: 'Run without holding the run key (the run key then walks)' },
  { id: 'move.jump', label: 'Jump', group: 'move', kind: 'press', orig: 20, tip: 'Jump (forward while moving); the server is told where you land' },
  { id: 'move.hyperJump', label: 'Hyper Jump', group: 'move', kind: 'press', orig: 95, tip: 'Hyper Jump forward: needs Hyper-Jump loaded, 20 Inner Strength, out of combat' },
  { id: 'use', label: 'Use', group: 'move', kind: 'press', orig: 21, tip: 'Use the nearest door or object' },
  { id: 'hardline.travel', label: 'Hardline Travel', group: 'move', kind: 'press', tip: 'At a hardline booth: open the destination map (src/game/session.ts)' },
  { id: 'session.jackOut', label: 'Jack Out', group: 'move', kind: 'press', tip: 'The 30 s jack-out, then character select' },
  { id: 'session.logout', label: 'Log Out', group: 'move', kind: 'press', tip: 'Jack out, then close the connection' },
  { id: 'fly.toggle', label: 'Fly (free camera)', group: 'move', kind: 'press', tip: 'Free camera; your position is not sent while flying' },
  { id: 'fly.up', label: 'Fly Up', group: 'move', kind: 'hold', context: 'fly' },
  { id: 'fly.down', label: 'Fly Down', group: 'move', kind: 'hold', context: 'fly' },

  { id: 'target.select', label: 'Select (click)', group: 'target', kind: 'press', tip: 'Target the character under the cursor (the screen centre in mouse look)' },
  { id: 'target.next', label: 'Next Target', group: 'target', kind: 'press', orig: 28, repeat: true },
  { id: 'target.prev', label: 'Previous Target', group: 'target', kind: 'press', orig: 30, repeat: true },
  { id: 'target.clear', label: 'Clear Target', group: 'target', kind: 'press', orig: 93 },
  slot(1), slot(2), slot(3), slot(4), slot(5), slot(6), slot(7), slot(8), slot(9), slot(10),
  bar(1), bar(2), bar(3), bar(4), bar(5), bar(6), bar(7), bar(8), bar(9), bar(10),
  { id: 'hotbar.next', label: 'Next Bar', group: 'target', kind: 'press', tip: 'The next pane of the hot bar (its arrow buttons)' },
  { id: 'hotbar.prev', label: 'Previous Bar', group: 'target', kind: 'press', tip: 'The previous pane of the hot bar' },
  slot2(1), slot2(2), slot2(3), slot2(4), slot2(5), slot2(6), slot2(7), slot2(8), slot2(9), slot2(10),

  { id: 'combat.engage', label: 'Interlock', group: 'combat', kind: 'press', orig: 228, tip: 'Engage the target in close combat' },
  { id: 'combat.fire', label: 'Free Attack', group: 'combat', kind: 'press', orig: 229, tip: 'Fire the Free Fire weapon at the target' },
  { id: 'combat.tactic', label: 'Next Tactic', group: 'combat', kind: 'press' },
  { id: 'combat.withdraw', label: 'Withdraw', group: 'combat', kind: 'press' },
  { id: 'combat.standDown', label: 'Stand Down', group: 'combat', kind: 'press', tip: 'Put the weapon away' },

  { id: 'chat.open', label: 'Toggle Chat', group: 'chat', kind: 'press', orig: 102 },
  { id: 'chat.reply', label: 'Reply Chat', group: 'chat', kind: 'press', tip: 'The "Tell <name>>" prompt to whoever sent you the newest tell' },
  { id: 'chat.tellTarget', label: 'Send Tell To Selected', group: 'chat', kind: 'press', tip: 'The "Tell <name>>" prompt to your target' },
  // [s8social] economy and social windows (src/ui/s8social)
  { id: 'social.trade', label: 'Trade', group: 'chat', kind: 'press', tip: 'Open a secure trade with the targeted player' },
  { id: 'ui.crew', label: 'Crew', group: 'chat', kind: 'press', tip: 'The crew window (or crew creation)' },
  { id: 'ui.faction', label: 'Faction', group: 'chat', kind: 'press', tip: 'The faction window (or faction creation)' },
  { id: 'ui.teamManage', label: 'Team Management', group: 'chat', kind: 'press', tip: 'Invite, promote, boot, loot sharing' },
  { id: 'ui.emotes', label: 'Emotes', group: 'chat', kind: 'press', tip: 'The emote list' },

  { id: 'ui.abilities', label: 'Abilities', group: 'ui', kind: 'press' },
  { id: 'ui.inventory', label: 'Inventory', group: 'ui', kind: 'press' },
  { id: 'ui.team', label: 'Team', group: 'ui', kind: 'press' },
  { id: 'ui.missions', label: 'Mission', group: 'ui', kind: 'press' },
  { id: 'ui.map', label: 'Map', group: 'ui', kind: 'press' },
  { id: 'ui.character', label: 'Status', group: 'ui', kind: 'press' },
  { id: 'ui.options', label: 'Options', group: 'ui', kind: 'press' },
  { id: 'ui.graphics', label: 'Graphics Settings', group: 'ui', kind: 'press' },
  { id: 'ui.hudEdit', label: 'HUD Edit Mode', group: 'ui', kind: 'press' },
  { id: 'ui.keybindings', label: 'Key Bindings', group: 'ui', kind: 'press' },
  { id: 'ui.menu', label: 'Menu Navigation (gamepad)', group: 'ui', kind: 'press', tip: 'Move a focus ring over the ability bar, target and chat' },

  { id: 'camera.mode', label: 'Next Camera Mode', group: 'camera', kind: 'press', tip: 'First / third person' },
];

export const ACTION_BY_ID = new Map(ACTIONS.map((a) => [a.id, a]));

/** Keyboard/mouse bindings per action: [primary, secondary], as in the original's two columns. */
export type KeyPair = [string | null, string | null];
export type PresetName = 'fps' | 'classic';
export const PRESET_LABELS: Record<PresetName, string> = { fps: 'FPS (web default)', classic: 'MxO Default' };

const digits: Record<string, KeyPair> = {};
for (let n = 1; n <= 10; n++) {
  digits[`hotbar.slot${n}`] = [`Digit${n % 10}`, null];
  // Bar n on Alt + digit (Ctrl + digit is the browser's tab switch); the second row unbound by default.
  digits[`hotbar.bar${n}`] = [`Alt+Digit${n % 10}`, null];
  digits[`hotbar.row2.slot${n}`] = [null, null];
}

/** The web client's keys since Stage 2 (play.ts, the HUD and combat), with arrow keys added as secondaries. */
const FPS: Record<string, KeyPair> = {
  'move.forward': ['KeyW', 'ArrowUp'],
  'move.back': ['KeyS', 'ArrowDown'],
  'move.left': ['KeyA', null],
  'move.right': ['KeyD', null],
  'turn.left': ['ArrowLeft', null],
  'turn.right': ['ArrowRight', null],
  'move.run': ['ShiftLeft', 'ShiftRight'],
  'move.runLock': ['CapsLock', null],
  // Space jumps (fly.up keeps Space while flying); CTRL+Space is the stock client's forward Hyper Jump (0400057c).
  'move.jump': ['Space', null],
  'move.hyperJump': ['Ctrl+Space', null],
  'use': ['KeyE', null],
  'hardline.travel': [null, null],
  'session.jackOut': [null, null],
  'session.logout': [null, null],
  'fly.toggle': ['KeyF', null],
  'fly.up': ['Space', null],
  'fly.down': ['KeyC', null],
  'target.select': ['Mouse0', null],
  'target.next': ['Tab', null],
  'target.prev': ['Shift+Tab', null],
  'target.clear': ['Escape', null],
  ...digits,
  'hotbar.next': ['Alt+ArrowRight', null],
  'hotbar.prev': ['Alt+ArrowLeft', null],
  'combat.engage': ['KeyG', null],
  'combat.fire': ['KeyR', null],
  'combat.tactic': ['KeyT', null],
  'combat.withdraw': ['KeyQ', null],
  'combat.standDown': ['KeyX', null],
  'chat.open': ['Enter', 'NumpadEnter'],
  'social.trade': ['KeyY', null],
  'ui.crew': ['KeyL', null],
  'ui.faction': ['KeyN', null],
  'ui.teamManage': ['Shift+KeyP', null],
  'ui.emotes': ['KeyB', null],
  'ui.abilities': ['KeyK', null],
  'ui.inventory': ['KeyI', null],
  'ui.team': ['KeyP', null],
  'ui.missions': ['KeyJ', null],
  'ui.map': ['KeyM', null],
  'ui.character': ['KeyU', null],
  'ui.options': ['KeyO', null],
  'ui.graphics': ['F10', null],
  'ui.hudEdit': ['F7', null],
  'ui.keybindings': ['F9', null],
  'ui.menu': [null, null],
  'camera.mode': ['KeyV', null],
};

/** The original Default movement: A/D turn, Q/E strafe; double-click uses (as on the retail client). */
const CLASSIC: Record<string, KeyPair> = {
  ...FPS,
  'move.left': ['KeyQ', null],
  'move.right': ['KeyE', null],
  'turn.left': ['KeyA', 'ArrowLeft'],
  'turn.right': ['KeyD', 'ArrowRight'],
  'use': ['DblMouse0', 'KeyF'],
  'fly.toggle': ['F8', null],
  'combat.withdraw': ['KeyZ', null],
};

export const PRESETS: Record<PresetName, Record<string, KeyPair>> = { fps: FPS, classic: CLASSIC };

/**
 * Gamepad defaults (standard mapping). Sticks: left moves (full tilt runs), right looks. Face buttons act; holding a
 * trigger turns the face buttons and bumpers into the ability bar: RT + A/B/X/Y = slots 1-4, LT + A/B/X/Y = 5-8,
 * RT + LB/RB = 9/10.
 */
export const PAD_DEFAULTS: Record<string, string | null> = {
  'use': 'Pad:A',
  'target.clear': 'Pad:B',
  'combat.engage': 'Pad:X',
  'combat.fire': 'Pad:Y',
  'target.prev': 'Pad:LB',
  'target.next': 'Pad:RB',
  'move.run': 'Pad:LS',
  'move.jump': 'Pad:RS',
  'move.hyperJump': 'Pad:RT+Down',
  'combat.tactic': 'Pad:Up',
  'combat.standDown': 'Pad:Down',
  'combat.withdraw': 'Pad:Left',
  'camera.mode': 'Pad:Right',
  'ui.menu': 'Pad:Back',
  'ui.options': 'Pad:Start',
  'hotbar.slot1': 'Pad:RT+A', 'hotbar.slot2': 'Pad:RT+B', 'hotbar.slot3': 'Pad:RT+X', 'hotbar.slot4': 'Pad:RT+Y',
  'hotbar.slot5': 'Pad:LT+A', 'hotbar.slot6': 'Pad:LT+B', 'hotbar.slot7': 'Pad:LT+X', 'hotbar.slot8': 'Pad:LT+Y',
  'hotbar.slot9': 'Pad:RT+LB', 'hotbar.slot10': 'Pad:RT+RB',
  'fly.up': 'Pad:A', 'fly.down': 'Pad:B',
};
