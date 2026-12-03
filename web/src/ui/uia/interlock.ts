/**
 * The stock close-combat window Interlock.uia (0x02000005, UI view 0x0e), as client.dll's viewinterlock.cpp builds it.
 *
 * Lifecycle: the sole UIManager::OpenView(0x0e) is in the interlock-enter function 0x6219f1b0 (0x6219f1c7, right after
 * combat+0xae = 1) and the sole CloseView(0x0e) in the interlock-exit function 0x621a08f0 (0x621a090e, combat+0xae = 0).
 *
 * Construction (0x620bad90; vtable 0x628764a0, action handler slot 2 = 0x620baba0) binds these widgets:
 * - tactic buttons Interlock_Speed_Button +0x70, _Power_Button +0x74, _Grab_Button +0x78, _Block_Button +0x84,
 *   Interlock_PassiveBlock_Button +0x7c, Interlock_Button_Withdraw +0x80, Interlock_StylePicker +0x88; their
 *   backgrounds Interlock_SpeedBG_Button +0x134, _PowerBG +0x128, _GrabBG +0x12c, _BlockBG +0x130, Interlock_StyleBG
 *   +0x138, Interlock_Button_Style +0x228;
 * - the 36 variant buttons "Interlock_" + {Normal, Energized, Precise} + {Speed, Power, Defense | Burst, AimedShot,
 *   Retaliate} + {"", "_Left"} (strings 0x62876ad4..0x62876b34, array +0x8c..+0x118, 0x620bb2b0..0x620bb4c0);
 * - the "WW code" queue: Interlock_Next_Slot +0x22c, Player_StaticNextText +0x230, Interlock_Next_Arrow +0x234,
 *   Interlock_Player_Tactic_Move_To_Pending +0x238, _Move_To_Lock +0x254, Interlock_Player_Next_Tactic +0x188,
 *   PlayerQueueClamp +0x13c, TargetQueueClamp +0x140, Interlock_Player_Active_Tactic +0x150, _Target_Active_Tactic
 *   +0x16c, PlayerQueueClamp_TacticValue +0x1c0, TargetQueueClamp_TacticValue +0x1c4;
 * - Interlock_Active_Tactic_Border +0x1c8, Interlock_Progress_Timer +0x1d0 (range 100, 0x620bc1f4), Interlock_Text_VsCard
 *   +0x120, Interlock_Label_DebugText +0x124, Interlock_Tactic_Bash_Left_FX +0x144 / _Right_FX +0x148,
 *   Interlock_AutoUse_Overlay +0x68, Interlock_NextSlideFromPosition +0x6c.
 *
 * Then it hides (flag clears through the widget vtable +0x98; +0x94 sets them; bit 1 = shown, 2 = enabled):
 * - always (0x620bbed5..0x620bc1d5): AutoUse_Overlay, Move_To_Pending, Move_To_Lock, PassiveBlock_Button, VsCard,
 *   Active_Tactic_Border, both TacticValue texts, Progress_Timer, DebugText, NextSlideFromPosition (0x620bc253) and all
 *   36 variant buttons (flags 0x13, loop 0x620bc180);
 * - with cvar CombatUINoWWCode (0x629e4160, value +0x34 = 0x629e4194, default 1; 0x620bc27a): Next_Slot,
 *   Player_StaticNextText, Next_Arrow, both QueueClamps, Player_Next_Tactic and both Active_Tactic images;
 * - with cvar CombatUINoTacticsBar (0x629e419c, value 0x629e41d0, default 1; 0x620bc306): the four tactic buttons, their
 *   four backgrounds, Withdraw, Button_Style, StylePicker and StyleBG.
 * Both cvars are registered with default 1 (0x62002460 bool cvar; no install .cfg sets them), so the stock 7.6005 view
 * opens on interlock with nothing of its own drawn: Interlock_Tactic_Bar (the root) has no image. Tactics come from the
 * hotbar's tactic abilities and keys. With CombatUINoTacticsBar 0:
 * - the backgrounds pack leftwards from Interlock_StyleBG, Block, Grab, Power, Speed (0x620b9120);
 * - the ToolBar hides Toolbar_ForceCombat_Frame1, Button_Force_Combat, ToolBar_FreeFirePickerButton and
 *   ToolBar_StylePickerButton on entering interlock (0x62102ab0, called from 0x6219f2a9);
 * - Withdraw is enabled only while the combat manager allows a withdraw (0x6219f540; 0x620bc21e).
 *
 * Actions (0x620baba0, only once the view is built, [view+0x5c]):
 * - ITSp / ITPo / ITGr / ITBl: tactic 0..3 with setting 0 (Normal); IESp / IEPo / IEGr: setting 1 (Energized);
 *   IPSp / IPPo / IPGr: setting 2 (Precise). Each needs the level at 0x6298ac64 + 8*tactic (all 0 in 7.6005), then
 *   0x620ba5a0: Block with no block available prints 0x7a00029f; a changed tactic goes to the combat manager
 *   (0x6219c5a0, the 42 tactic message), is kept as [view+0x18d], and 0x620b7a50 puts Active_Tactic_Border centred on
 *   that tactic's button (Withdraw's for a withdraw).
 * - CbWd (0x620baa00): when 0x6219f540 allows it, the pending move becomes withdraw (type 4, setting 2) and
 *   0x6219ebd0(1) asks to leave (the web's 44 01).
 * - ISPi (0x620b77f0): toggles CombatPicker.uia (view 0x4e) in Close Combat mode ([picker+0x84] = 0) anchored at
 *   Interlock_StylePicker's bottom-left (0x62076620); a second click with the same anchor closes it (0x62076970).
 * Button_Style shows the Force Combat style's icon (0x620b8350: [char+0x8c], 0 or 0x1000 -> 17 Self Defense,
 * (id & 0xfff | 0xffe00000) << 10 -> 0x621d0f10 icon).
 */
import { Tactic } from '../../net/combat';

export const INTERLOCK_RID = 0x02000005;
export const INTERLOCK_VIEW = 0x0e;

/** client.dll's combat UI cvars that shape this view (registered at 0x627c7b20.., bool cvars value at +0x34). */
export interface CombatUiCvars {
  /** CombatUINoTacticsBar (0x629e419c): 1 hides the tactic bar (default 1). */
  noTacticsBar: boolean;
  /** CombatUINoWWCode (0x629e4160): 1 hides the tactic queue (default 1). */
  noWWCode: boolean;
}
export const COMBAT_UI_CVAR_DEFAULTS: CombatUiCvars = { noTacticsBar: true, noWWCode: true };

const VARIANT_SETTINGS = ['Normal', 'Energized', 'Precise'] as const;
const VARIANT_MELEE = ['Speed', 'Power', 'Defense'] as const;
const VARIANT_RANGED = ['Burst', 'AimedShot', 'Retaliate'] as const;

/** The 36 variant buttons the constructor binds and hides (0x620bb2b0 loop: 9 x {melee, ranged} x {"", "_Left"}). */
export function interlockVariantButtons(): string[] {
  const out: string[] = [];
  for (let i = 0; i < 9; i++) {
    const setting = VARIANT_SETTINGS[Math.floor(i / 3)];
    for (const kind of [VARIANT_MELEE[i % 3], VARIANT_RANGED[i % 3]]) {
      for (const side of ['', '_Left']) out.push(`Interlock_${setting}_${kind}${side}`);
    }
  }
  return out;
}

export const INTERLOCK_TACTIC_BUTTONS = ['Interlock_Speed_Button', 'Interlock_Power_Button', 'Interlock_Grab_Button', 'Interlock_Block_Button'] as const;
export const INTERLOCK_TACTIC_BGS = ['Interlock_SpeedBG_Button', 'Interlock_PowerBG_Button', 'Interlock_GrabBG_Button', 'Interlock_BlockBG_Button'] as const;
const ALWAYS_HIDDEN = [
  'Interlock_AutoUse_Overlay', 'Interlock_Player_Tactic_Move_To_Pending', 'Interlock_Player_Tactic_Move_To_Lock',
  'Interlock_PassiveBlock_Button', 'Interlock_Text_VsCard', 'Interlock_Active_Tactic_Border', 'PlayerQueueClamp_TacticValue',
  'TargetQueueClamp_TacticValue', 'Interlock_Progress_Timer', 'Interlock_Label_DebugText', 'Interlock_NextSlideFromPosition',
];
const WW_CODE = [
  'Interlock_Next_Slot', 'Player_StaticNextText', 'Interlock_Next_Arrow', 'PlayerQueueClamp', 'TargetQueueClamp',
  'Interlock_Player_Next_Tactic', 'Interlock_Player_Active_Tactic', 'Interlock_Target_Active_Tactic',
];
const TACTICS_BAR = [
  ...INTERLOCK_TACTIC_BUTTONS, ...INTERLOCK_TACTIC_BGS, 'Interlock_Button_Withdraw', 'Interlock_Button_Style',
  'Interlock_StylePicker', 'Interlock_StyleBG',
];

/** Widgets the constructor hides, for these cvars (0x620bbed5..0x620bc3c3). */
export function interlockHiddenAtSetup(cvars: CombatUiCvars = COMBAT_UI_CVAR_DEFAULTS): string[] {
  return [...ALWAYS_HIDDEN, ...interlockVariantButtons(), ...(cvars.noWWCode ? WW_CODE : []), ...(cvars.noTacticsBar ? TACTICS_BAR : [])];
}

/** The tactic bar widgets drawn with CombatUINoTacticsBar 0 (0x620b9120 shows the backgrounds; the rest keep their flags). */
export function interlockTacticsBarShown(): string[] { return TACTICS_BAR.slice(); }

/** ToolBar.uia widgets hidden on entering interlock with CombatUINoTacticsBar 0 (0x62102ab0). */
export const TOOLBAR_HIDDEN_WITH_TACTICS_BAR = ['Toolbar_ForceCombat_Frame1', 'Button_Force_Combat', 'ToolBar_FreeFirePickerButton', 'ToolBar_StylePickerButton'] as const;

export type InterlockAction =
  | { kind: 'tactic'; tactic: Tactic; setting: 0 | 1 | 2 }
  | { kind: 'withdraw' }
  | { kind: 'stylePicker' };

/** The view's action handler (0x620baba0): a widget's action code -> what it does. */
export function interlockAction(code: string): InterlockAction | undefined {
  if (code === 'CbWd') return { kind: 'withdraw' };
  if (code === 'ISPi') return { kind: 'stylePicker' };
  const m = /^I([TEP])(Sp|Po|Gr|Bl)$/.exec(code);
  if (!m) return undefined;
  const setting = ({ T: 0, E: 1, P: 2 } as const)[m[1] as 'T' | 'E' | 'P'];
  const tactic = ({ Sp: Tactic.Speed, Po: Tactic.Power, Gr: Tactic.Grab, Bl: Tactic.Block } as const)[m[2] as 'Sp' | 'Po' | 'Gr' | 'Bl'];
  if (tactic === Tactic.Block && setting !== 0) return undefined; // no IEBl / IPBl case in 0x620baba0
  return { kind: 'tactic', tactic, setting };
}

export interface Rect { x: number; y: number; w: number; h: number }

/**
 * Tactic backgrounds packed leftwards from Interlock_StyleBG (0x620b9120): each takes the style background's y and
 * the next x to its left, Block first (its width; 0x620b91c7 SetPosition(x - w, y)), then Grab, Power, Speed.
 */
export function packTacticBackgrounds(styleBg: Rect, widths: Record<string, number>): Record<string, { x: number; y: number }> {
  const out: Record<string, { x: number; y: number }> = {};
  let x = styleBg.x;
  for (const name of [...INTERLOCK_TACTIC_BGS].reverse()) {
    x -= widths[name] ?? 36;
    out[name] = { x, y: styleBg.y };
  }
  return out;
}

/** The button 0x620b6ef0 picks for the pending move: a tactic's button, or Withdraw's while withdrawing (type 2). */
export function activeTacticButton(tactic: Tactic | null | undefined, withdrawing: boolean): string | undefined {
  if (withdrawing) return 'Interlock_Button_Withdraw';
  return tactic === null || tactic === undefined ? undefined : INTERLOCK_TACTIC_BUTTONS[tactic];
}

/** Active_Tactic_Border centred on a button (0x620b7a50: (button.w - border.w) / 2, (button.h - border.h) / 2). */
export function centreOn(button: Rect, border: { w: number; h: number }): { x: number; y: number } {
  return { x: button.x + Math.trunc((button.w - border.w) / 2), y: button.y + Math.trunc((button.h - border.h) / 2) };
}
