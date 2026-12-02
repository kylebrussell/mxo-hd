/**
 * The ability bar's two tactic slots, Force Combat (Button_Force_Combat, Image_Icon_ForceCombat,
 * Image_IconStatic_ForceCombat; view + 0x8c / 0x90 / 0x98) and Free Fire (Button_Free_Fire, Image_Icon_FreeFire,
 * Image_IconStatic_FreeFire; view + 0xa8 / 0xac / 0xb4), as client.dll's toolbar view draws them.
 *
 * - Setup (viewtoolbar.cpp, 0x62106320 and 0x62106451): both statics get flags &= ~3, hidden. They show only for a
 *   chosen style or weapon the player can't use now (the 0x621a1ff0 / 0x621a22a0 checks).
 * - Free Fire's icon (0x62103be0): the player's Free Fire reference (0x620f6b60, combat component + 0x104, initialized
 *   to 0 in constructor 0x625fab10 at 0x625fac22) resolved to an item (0x625dd550: high bit = an inventory slot). With
 *   an item, its icon (0x621d0f10, then the icon loader [0x62a31b38] +0x10). With none (no gun: fists),
 *   Toolbar_EmptySlot_REF's own image (view + 0x314, its +0x38 / +0x118), the fist the native bar shows.
 * - Force Combat's icon (0x621037a0): combat component (type 0x11, manager [0x62a2b2bc]) + 0x100 (read by 0x620f6bb0).
 *   No server attribute or record feeds +0x100: its constructor 0x625fab10 initializes +0x100 to 0x11 (17,
 *   SelfDefenseAbility, Info/IconID 0x52000038, the two-fighters icon) at 0x625fac28. Its only setter 0x625dd5f0 is
 *   called solely by 0x6219f460 (SetForceCombat, which sends 3e) from toolbar setup (0x6210677b: local hotbar cache
 *   [0x629ee988 + 0x30] starts 0 -> validated to 0x1000 by 0x622612c0 -> (0x1000, 0x6b) is a no-op in 0x625dd5f0,
 *   keeping 0x11), the Close Combat dropdown (0x62076a91 / 0x62076b71), or a selected bag slot moving (0x621e00a0).
 *   Server attribute 39 CurCombatExclusiveAbility lives separately ([g_629eee08 + 0xb4] + 0x8c, read at 0x621d1480).
 *   0x625dd550 resolves +0x100 the same way: high bit = bag slot (item GOID via 0x625f0c90), otherwise ability id
 *   (val & 0xfff -> 0x80000000 | (id << 10)); 0x621d0f10 loads Info/IconID onto Image_Icon_ForceCombat.
 * - Greyscale usability (UIRenderStyle_GreyScale_RezID 0x60000038, loaded into [0x62a32464]):
 *   - UpdateForceCombat (0x621039f0) calls CanForceCombat (0x621a1ff0): unusable -> greyscale (0x62103bbc). Fails when
 *     self is dead, already in interlock ([combat+0xae] != 0), no living character target (0x62232a90), or target is
 *     outside CombatMaxConnectedRange (600 cm, 0x62b1259c) horizontally or CombatMaxConnectedHeight + 50 (200 cm,
 *     0x62b12564 + 0x6286dae4) vertically.
 *   - UpdateFreeFire (0x62103db0) immediately jumps to greyscale (0x62103e67 -> 0x62103f9b) when no weapon GOID is
 *     chosen (bare fists, slot 0x6b). With a weapon, calls CanFreeFire (0x621a22a0): fails when already in interlock,
 *     self is dead, no living character target, or target is outside Tool/Range * 100 cm (0x621d0450, fallback 600 cm
 *     [0x62b125d0]) horizontally or CombatMaxHeight (1200 cm, 0x62b126b8) vertically.
 */
export const NO_FREE_FIRE_SLOT = 0x6b;
export const DEFAULT_FORCE_COMBAT = 0x11; // 17, SelfDefenseAbility (client.dll 0x625fac28)
export const NO_FORCE_COMBAT_ABILITY = 0x1000;
export const FORCE_COMBAT_SLOT_FLAG = 0x80000000;

/** client.dll combat range cvars (cm): CombatMaxConnectedRange (0x62b1259c), CombatMaxConnectedHeight+50 (0x62b12564), CombatMaxHeight (0x62b126b8). */
export const FORCE_COMBAT_RANGE = 600;
export const FORCE_COMBAT_HEIGHT = 200;
export const FREE_FIRE_DEFAULT_RANGE = 600;
export const FREE_FIRE_HEIGHT = 1200;

export type TacticVec3 = readonly [number, number, number];
export interface TacticTarget {
  kind: 'player' | 'npc' | 'object';
  pos: TacticVec3 | null;
  isDead?: boolean;
  health?: number;
  self?: boolean;
}
export interface TacticUsabilityContext {
  selfPos: TacticVec3 | null;
  selfDead: boolean;
  inFight: boolean;
  target: TacticTarget | null | undefined;
}
export interface FreeFireUsabilityContext extends TacticUsabilityContext {
  /** Whether a weapon item is selected in the Free Fire slot (0x62103e67: bare fists always greyscale). */
  armed: boolean;
  /** GOB Tool/Range in metres (client.dll 0x621d0450 multiplies by 100 cm; falls back to FREE_FIRE_DEFAULT_RANGE). */
  rangeMetres?: number;
}

export type FreeFireIcon = { kind: 'item'; goid: number } | { kind: 'fists' };
export type ForceCombatIcon = { kind: 'ability'; id: number } | { kind: 'item'; goid: number };

export function freeFireIcon(slot: number | undefined, itemAt: (slot: number) => number | undefined): FreeFireIcon {
  const goid = slot === undefined || slot === NO_FREE_FIRE_SLOT ? undefined : itemAt(slot);
  return goid ? { kind: 'item', goid } : { kind: 'fists' };
}

/** Applies a Force Combat selection update (matching 0x625dd5f0: 0 / 0x1000 / slot 0x6b leave the current value). */
export function nextForceCombat(current: number, value: number): number {
  const v = value >>> 0;
  if ((v & FORCE_COMBAT_SLOT_FLAG) !== 0) return (v & 0xff) === NO_FREE_FIRE_SLOT ? current : v;
  const id = v & 0x7fffffff;
  return id === 0 || id === NO_FORCE_COMBAT_ABILITY ? current : id;
}

export function forceCombatIcon(selection: number | undefined, itemAt: (slot: number) => number | undefined): ForceCombatIcon {
  if (selection !== undefined && (selection & FORCE_COMBAT_SLOT_FLAG) !== 0) {
    const slot = selection & 0xff;
    const goid = slot === NO_FREE_FIRE_SLOT ? undefined : itemAt(slot);
    if (goid) return { kind: 'item', goid };
    return { kind: 'ability', id: DEFAULT_FORCE_COMBAT };
  }
  const id = selection === undefined ? 0 : selection & 0x7fffffff;
  if (id === 0 || id === NO_FORCE_COMBAT_ABILITY) return { kind: 'ability', id: DEFAULT_FORCE_COMBAT };
  return { kind: 'ability', id: id & 0xfff };
}

function validCombatTarget(ctx: TacticUsabilityContext): boolean {
  if (ctx.selfDead || ctx.inFight || !ctx.selfPos || !ctx.target) return false;
  const t = ctx.target;
  if (t.self || t.kind === 'object' || t.isDead || (t.health !== undefined && t.health <= 0) || !t.pos) return false;
  return true;
}

function inRange(a: TacticVec3, b: TacticVec3, maxHorizCm: number, maxVertCm: number): boolean {
  return Math.hypot(b[0] - a[0], b[2] - a[2]) <= maxHorizCm && Math.abs(b[1] - a[1]) <= maxVertCm;
}

/** Whether Image_Icon_ForceCombat renders in full colour vs UIRenderStyle_GreyScale_RezID (client.dll 0x62103ac4 -> 0x621a1ff0). */
export function canForceCombat(ctx: TacticUsabilityContext): boolean {
  return validCombatTarget(ctx) && inRange(ctx.selfPos!, ctx.target!.pos!, FORCE_COMBAT_RANGE, FORCE_COMBAT_HEIGHT);
}

/** Whether Image_Icon_FreeFire renders in full colour vs UIRenderStyle_GreyScale_RezID (client.dll 0x62103e67 / 0x621a22a0). */
export function canFreeFire(ctx: FreeFireUsabilityContext): boolean {
  if (!ctx.armed || !validCombatTarget(ctx)) return false;
  const maxHoriz = ctx.rangeMetres && ctx.rangeMetres > 0 ? ctx.rangeMetres * 100 : FREE_FIRE_DEFAULT_RANGE;
  return inRange(ctx.selfPos!, ctx.target!.pos!, maxHoriz, FREE_FIRE_HEIGHT);
}
