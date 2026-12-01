/**
 * The ability bar's two tactic slots, Force Combat (Button_Force_Combat, Image_Icon_ForceCombat,
 * Image_IconStatic_ForceCombat; view + 0x8c / 0x90 / 0x98) and Free Fire (Button_Free_Fire, Image_Icon_FreeFire,
 * Image_IconStatic_FreeFire; view + 0xa8 / 0xac / 0xb4), as client.dll's toolbar view draws them.
 *
 * - Setup (viewtoolbar.cpp, 0x62106320 and 0x62106451): both statics get flags &= ~3, hidden. They show only for a
 *   chosen style or weapon the player can't use now (the 0x621a1ff0 / 0x621a22a0 checks).
 * - Free Fire's icon (0x62103be0): the player's Free Fire reference (0x620f6b60, player object + 0x104) resolved to
 *   an item (0x625dd550: high bit = an inventory slot). With an item, its icon (0x621d0f10, then the icon loader
 *   [0x62a31b38] +0x10). With none (no gun: fists), Toolbar_EmptySlot_REF's own image (view + 0x314, its +0x38 /
 *   +0x118), the fist the native bar shows.
 * - Force Combat's icon (0x621037a0) comes the same way from player object + 0x100. The web doesn't have that value,
 *   so the slot is left without an icon.
 */
export const NO_FREE_FIRE_SLOT = 0x6b;

export type FreeFireIcon = { kind: 'item'; goid: number } | { kind: 'fists' };

export function freeFireIcon(slot: number | undefined, itemAt: (slot: number) => number | undefined): FreeFireIcon {
  const goid = slot === undefined || slot === NO_FREE_FIRE_SLOT ? undefined : itemAt(slot);
  return goid ? { kind: 'item', goid } : { kind: 'fists' };
}
