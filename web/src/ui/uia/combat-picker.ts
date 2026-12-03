/**
 * Stock ToolBar.uia Close Combat & Free Fire style picker (CombatPicker.uia 0x7a000034; client.dll 7.6005).
 *
 * Evidence in client.dll:
 * - ToolBar_StylePickerButton (TbFP, 0x621073f1 -> 0x62103050): toggles view 0x4e (CombatPicker.uia 0x7a000034)
 *   anchored at the button's bottom-left (x, y + h; 0x62076620) in mode 0 ([esi+0x84] = 0, [esi+0x81] = 1).
 * - ToolBar_FreeFirePickerButton (TbFF, 0x621073a6 -> 0x62103100): toggles the same view 0x4e anchored at the Free
 *   Fire button's bottom-left in mode 1 ([esi+0x84] = 1, [esi+0x81] = 0 while MeleeFreeFire 0x62b12608 is 0).
 * - Fighting styles (0x6251ce80, called by 0x62077710): exact ordered list of 7 style ability IDs
 *   [17 Self Defense, 132 Karate, 133 Kung-Fu, 101 Aikido, 1006 Hacker Style, 1112 Spy Style, 1008 Coder Style],
 *   filtered by usability/loadout (0x621d5ad0 -> 0x625c2720; Self Defense 17 is always usable as the default style).
 * - Bag weapons (0x621dd770 -> 0x621d0750 -> 0x621d0640): scans bag slots 0..95 (0x00..0x5f) in slot order for items
 *   whose InvItem/GOCategoryID descends from 'IW00' (0x30305749: IWDH, IWDS, IWHg, IWRf, IWSm — all 632 weapons).
 * - Grid layout (0x620778f0, 0x62077710, 0x620777f0): CombatPicker_Basic_Picker is a 2x4 grid of 32x32 tiles (64x128).
 *   - Close Combat (mode 0, 2 columns): styles in left column (indices 0, 2, 4, 6), first 4 bag weapons in right
 *     column (indices 1, 3, 5, 7).
 *   - Free Fire (mode 1, MeleeFreeFire=0): first 4 bag weapons in slots 0, 1, 2, 3.
 *   - Overflow: CombatPicker_AdvanceDropDownButton (CPPD) is shown only when bag weapons > 4 (0x62077995..0x620779b0)
 *     and toggles CombatPicker_Advanced_Background / CombatPicker_Advanced_Picker (CPPA) for the remaining weapons.
 * - Selection (0x62076ae0 / 0x62076a00): mode 0 calls SetForceCombat (0x6219f460 -> 3e); mode 1 calls SetFreeFire
 *   (0x6219f340 -> 3f); clicking an entry or focus loss (0x62077b80 VoLF) closes the picker (0x62076970).
 */
import { DEFAULT_FORCE_COMBAT, FORCE_COMBAT_SLOT_FLAG } from './toolbar-tactics';

export const COMBAT_PICKER_RID = 0x7a000034;
export const PICKER_ROWS = 4;
export const PICKER_COLS = 2;
export const PICKER_BAG_SLOTS = 0x60; // 96 bag slots (0x00..0x5f, client.dll 0x621dd7ee)

/** Ordered fighting style ability IDs from client.dll 0x6251ce80. */
export const FIGHTING_STYLES = [
  17,   // Self Defense (SelfDefenseAbility)
  132,  // Karate (KarateAbility)
  133,  // Kung-Fu (KungFuAbility)
  101,  // Aikido (AikidoAbility)
  1006, // Hacker Style (HackerCombatStyleAbility)
  1112, // Spy Style (SpyStyleAbility)
  1008, // Coder Style (CoderCombatStyleAbility)
] as const;

export type CombatPickerMode = 'closeCombat' | 'freeFire';

export type PickerEntry =
  | { kind: 'ability'; id: number }
  | { kind: 'weapon'; slot: number; goid: number };

export interface PickerGridLayout {
  /** Fixed 2x4 = 8 basic cells (null = empty cell). */
  basic: (PickerEntry | null)[];
  /** Overflow weapons shown inside CombatPicker_Advanced_Picker (indices >= PICKER_ROWS). */
  advanced: PickerEntry[];
  /** Whether CombatPicker_AdvanceDropDownButton is visible (weapons > PICKER_ROWS, 0x62077995). */
  showAdvancedButton: boolean;
}

/**
 * True when an item's GOB InvItem/GOCategoryID FourCC is a weapon ('IW00' / 'IWHg' / 'IWRf' / 'IWSm' / 'IWDH' / 'IWDS',
 * matching client.dll 0x621d0640's walk to 'IW00' = 0x30305749).
 */
export function isWeaponCategory(category: number | undefined): boolean {
  return category !== undefined && (category & 0xffff) === 0x5749; // 'IW' little-endian
}

/**
 * Returns the fighting style abilities available to the player in exact client.dll 0x6251ce80 order.
 * Self Defense (17) is always available (granted by Awakened / default combat style); other styles appear when loaded.
 */
export function availableFightingStyles(loadedAbilityIds: ReadonlySet<number>): number[] {
  const out: number[] = [];
  for (const id of FIGHTING_STYLES) {
    if (id === DEFAULT_FORCE_COMBAT || loadedAbilityIds.has(id)) out.push(id);
  }
  return out;
}

/**
 * Collects bag weapon slots in ascending slot order (0..95, client.dll 0x621dd770 -> 0x621d0750).
 */
export function bagWeaponSlots(
  inventory: ReadonlyMap<number, { slot: number; goid: number }>,
  categoryOf: (goid: number) => number | undefined,
): { slot: number; goid: number }[] {
  const out: { slot: number; goid: number }[] = [];
  for (let slot = 0; slot < PICKER_BAG_SLOTS; slot++) {
    const it = inventory.get(slot);
    if (!it) continue;
    if (isWeaponCategory(categoryOf(it.goid))) out.push({ slot: it.slot, goid: it.goid });
  }
  return out;
}

/**
 * Builds the 2x4 CombatPicker_Basic_Picker grid and optional overflow list (client.dll 0x620778f0, 0x62077710, 0x620777f0).
 */
export function buildPickerCells(
  mode: CombatPickerMode,
  styles: readonly number[],
  weapons: readonly { slot: number; goid: number }[],
): PickerGridLayout {
  const basic: (PickerEntry | null)[] = Array(PICKER_ROWS * PICKER_COLS).fill(null);
  const advanced: PickerEntry[] = [];
  if (mode === 'closeCombat') {
    // Left column (even indices 0, 2, 4, 6): up to PICKER_ROWS fighting styles; extras spill to advanced.
    styles.forEach((id, i) => {
      const entry: PickerEntry = { kind: 'ability', id };
      if (i < PICKER_ROWS) basic[i * PICKER_COLS] = entry;
      else advanced.push(entry);
    });
    // Right column (odd indices 1, 3, 5, 7): first PICKER_ROWS bag weapons; extras spill to advanced.
    weapons.forEach((w, i) => {
      const entry: PickerEntry = { kind: 'weapon', slot: w.slot, goid: w.goid };
      if (i < PICKER_ROWS) basic[i * PICKER_COLS + 1] = entry;
      else advanced.push(entry);
    });
  } else {
    // Free Fire (MeleeFreeFire=0, 0x6207788d..0x620778db): sequential slots 0..PICKER_ROWS-1; extras spill to advanced.
    weapons.forEach((w, i) => {
      const entry: PickerEntry = { kind: 'weapon', slot: w.slot, goid: w.goid };
      if (i < PICKER_ROWS) basic[i] = entry;
      else advanced.push(entry);
    });
  }
  return { basic, advanced, showAdvancedButton: advanced.length > 0 };
}

/** Whether a picker cell matches the currently active Force Combat / Free Fire selection. */
export function isPickerEntrySelected(
  mode: CombatPickerMode,
  entry: PickerEntry,
  forceCombat: number | undefined,
  freeFireSlot: number | undefined,
): boolean {
  if (mode === 'freeFire') return entry.kind === 'weapon' && freeFireSlot === entry.slot;
  const sel = forceCombat ?? DEFAULT_FORCE_COMBAT;
  if (entry.kind === 'weapon') return (sel & FORCE_COMBAT_SLOT_FLAG) !== 0 && (sel & 0xff) === entry.slot;
  return (sel & FORCE_COMBAT_SLOT_FLAG) === 0 && (sel & 0x7fffffff) === entry.id;
}

/**
 * Anchors CombatPicker_Background directly below its opener button (x = btn.x, y = btn.y + btn.h; client.dll
 * 0x621030b5..0x621030df / 0x62103162..0x6210318a -> 0x62076620), clamped to the HUD viewport.
 */
export function pickerAnchor(
  button: { x: number; y: number; w: number; h: number },
  picker: { w: number; h: number },
  screen: { w: number; h: number },
): { x: number; y: number } {
  const x = Math.max(0, Math.min(Math.round(button.x), Math.max(0, Math.round(screen.w - picker.w))));
  const y = Math.max(0, Math.min(Math.round(button.y + button.h), Math.max(0, Math.round(screen.h - picker.h))));
  return { x, y };
}
