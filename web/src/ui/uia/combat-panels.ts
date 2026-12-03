/**
 * Stock `.uia` HUD lifecycle for the Stage 6 combat panels (`combat-actions`, `combat-log`, `combat-round`,
 * `combat-buffs`; `src/ui/combat.ts`, `src/combat/mount.ts`).
 *
 * client.dll evidence (7.6005, ImageBase 0x62000000):
 * - Interlock tactics view (`viewinterlock.cpp`, UI view ID `0x0e`):
 *     - Sole `UIManager::OpenView(0x0e)` (`0x62020860`) in the binary is at `0x6219f1c7` inside `0x6219f1b0`
 *       (immediately after `mov byte ptr [esi+0xae], 1` on entering interlock).
 *     - Sole `UIManager::CloseView(0x0e)` (`0x62020400`) in the binary is at `0x621a090e` inside `0x621a08f0`
 *       (immediately after `mov byte ptr [edi+0xae], 0` on exiting interlock; `0x621a091b` then refreshes ToolBar `0x22`).
 *     - That view is Interlock.uia (./interlock.ts). Its tactic bar is hidden by the stock cvar CombatUINoTacticsBar
 *       (default 1, 0x620bc306), so the stock client draws no tactics bar in interlock either; the web draws Interlock.uia's
 *       own bar when the player turns CombatUINoTacticsBar off (HUD Options > Interlock tactics bar).
 *     - Outside interlock, native MxO shows no action bar above the compass (`01-mara-street.jpg`, `04-hud-status.jpg`,
 *       `04b-hud-inventory.jpg`). Close Combat and Free Fire are initiated from `ToolBar.uia` (`Button_Force_Combat` ->
 *       `0x62103680`, `Button_Free_Fire` -> `0x62103570`).
 * - Combat log:
 *     - None of the 97 `view*.cpp` modules in `client.dll` is a separate Combat log window. Combat messages render in
 *       `Chat_Window_Main`'s System pane (`viewchatsystem.cpp`, `Chat_SystemList_Anchor` `0x6206b1e0`, styles
 *       `Text_Chat_System_Combat_Dmg_Other` `0x6286c6c8`, `Text_Chat_System_Combat_Dmg_Self` `0x6286c680`; native
 *       `06-combat.jpg`). Native chat does not print raw `80 bc` modifier debug lines (`Buff on: ability ...`).
 */
export type CombatPanelId = 'combat-log' | 'combat-round' | 'combat-buffs' | 'combat-actions';

/**
 * Design-space rect (800x600) for the interlock tactics bar above the compass: wide and tall enough for its six
 * in-interlock buttons (Speed, Power, Grab, Block, Withdraw, Stand down) with no scrollbar overflow.
 */
export const COMBAT_ACTIONS_RECT = { x: 190, y: 498, w: 420, h: 30 } as const;

/**
 * Whether a CombatHud panel should be mounted on the active HUD view.
 * - CSS fallback (`stockHud === false`): all four panels stay mounted (no `ToolBar.uia` combat buttons or stock System
 *   chat pane).
 * - Stock `.uia` HUD (`stockHud === true`):
 *   - `combat-buffs` (`BuffsHud.uia`) and `combat-round` (hidden until interlock) stay mounted.
 *   - `combat-log` is omitted (combat lines route to `Chat_Window_Main`'s System pane).
 *   - `combat-actions` is never mounted: Interlock.uia (view 0x0e, opened and closed with the fight) takes its place.
 */
export function combatPanelMounted(id: CombatPanelId, stockHud: boolean, inCombat: boolean): boolean {
  if (!stockHud) return true;
  if (id === 'combat-log') return false;
  if (id === 'combat-actions') return false;
  return true;
}

/**
 * Whether a CombatHud log line (`cls`) should be forwarded to `Chat_Window_Main`'s System pane on the stock `.uia`
 * HUD. Suppresses the Stage 6 raw modifier debug lines (`buffl`: `Buff on: ability 17 (stat 524 +50)`), which native
 * `client.dll` never prints in chat, and `refused` (`80 ba` refusals are formatted in stock wording by `core.ts`).
 */
export function forwardCombatLogToSystem(cls: string): boolean {
  return cls !== 'buffl' && cls !== 'refused';
}
