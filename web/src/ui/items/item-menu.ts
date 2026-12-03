/**
 * Pure stock 7.6005 right-click `PopupMenu.uia` action builders for Inventory slots, Abilities, Loot, and Vendors.
 *
 * Proved from `client.dll`:
 *  - `viewinventory.cpp` (`0x620c0306`..`0x620c093c`):
 *    - Bag slot (`slot < 0x60`, server slots 1..96):
 *      1. `Insq` (`0xb2000034` "Split Quantity...") — when `CanSplit` (`0x621cd790`: quantity > 1)
 *      2. `TbAI` (`0xb2000032` "Add Item to Hotbar") — omitted here when no hotbar slot callback is wired
 *      3. `InfO` (`0xb2000033` "Details") — opens `InfoPanel.uia` (`0xb2001644`)
 *      4. `InvR` (`0x02000045` "Recycle") — when in world (not Loading Area)
 *      5. `MApr` (`0x60000068` "Appraise") & `MSel` (`0x6000005c` "Sell") — when Vendor window (`0x3f`) is open (`0x620c0572`)
 *      6. `IUse` (`0x5e0000eb` "Activate Item") — when `ActivatedAbility != 0 && !ActivatedAbilityRequiresEquip` (`0x625da340`/`0x625da380`)
 *    - Paper-doll worn slot (`0x60 < slot < 0x6b`, server slots `0x61..0x6a`):
 *      1. `IUEq` (`0xaa000119` "Unequip")
 *      2. `InfO` (`0xb2000033` "Details")
 *      3. `IUse` (`0x5e0000eb` "Activate Item") — when `ActivatedAbility != 0` (`0x620c0847`)
 *  - `InGame_Abilities` (`0x6205a8c0`..`0x6205ab00`): `InfO` (`0xb2000033` "Details")
 *  - `Vendor` / `Container` (`0x620fb5e0`..`0x620fb6c5`): `InfO` (`0xb2000033` "Details")
 */
import type { InventoryEntry } from '../../net/margin';
import { isBag, isWorn, PILLS } from '../../net/items';
import { canSplit } from './split';

export const ITEM_MENU_STR = {
  split: 0xb2000034,        // "Split Quantity..."
  addHotbar: 0xb2000032,    // "Add Item to Hotbar"
  details: 0xb2000033,      // "Details"
  recycle: 0x02000045,      // "Recycle"
  appraise: 0x60000068,     // "Appraise"
  sell: 0x6000005c,         // "Sell"
  read: 0x0200012f,         // "Read"
  useItem: 0x6000010c,      // "Use Item"
  activateItem: 0x5e0000eb, // "Activate Item"
  setPreferred: 0x7a0002ce, // "Set As Preferred"
  unequip: 0xaa000119,      // "Unequip"
  removeHotbar: 0xb2000031, // "Remove from Hotbar"
} as const;

export const ITEM_MENU_FALLBACK: Record<keyof typeof ITEM_MENU_STR, string> = {
  split: 'Split Quantity...',
  addHotbar: 'Add Item to Hotbar',
  details: 'Details',
  recycle: 'Recycle',
  appraise: 'Appraise',
  sell: 'Sell',
  read: 'Read',
  useItem: 'Use Item',
  activateItem: 'Activate Item',
  setPreferred: 'Set As Preferred',
  unequip: 'Unequip',
  removeHotbar: 'Remove from Hotbar',
};

export type ItemMenuActionId =
  | 'split'
  | 'unequip'
  | 'details'
  | 'recycle'
  | 'appraise'
  | 'sell'
  | 'activate';

export interface ItemMenuEntrySpec {
  action: ItemMenuActionId;
  fourcc: string;
  stringId: number;
  fallback: string;
}

export interface InventoryMenuContext {
  vendorOpen?: boolean;
  inLoadingArea?: boolean;
  fields?: Record<string, number>;
}

/** Matches `client.dll` `0x625da0d0` / `0x625da150` (`ActivatedAbility` + `ActivatedAbilityRequiresEquip`) and known pills. */
export function canActivateItem(
  item: Pick<InventoryEntry, 'goid' | 'ability'>,
  fields: Record<string, number> | undefined,
  worn: boolean,
): boolean {
  if (!worn && (PILLS[item.goid] || item.ability)) return true;
  if (!fields) return false;
  const act = fields['Tool/ActivatedAbility'] ?? fields['InvItem/ActivatedAbility'] ?? fields['ActivatedAbility'] ?? 0;
  if (!act) return false;
  if (worn) return true;
  const reqEquip = fields['Tool/ActivatedAbilityRequiresEquip'] ?? fields['InvItem/ActivatedAbilityRequiresEquip'] ?? fields['ActivatedAbilityRequiresEquip'] ?? 0;
  return !reqEquip;
}

/**
 * Builds the exact stock `PopupMenu.uia` rows for an Inventory bag slot (`1..96`) or paper-doll worn slot
 * (`0x61..0x6a`), in the exact `client.dll viewinventory.cpp` (`0x620c035b..0x620c08f3`) order.
 */
export function buildInventoryMenuItems(
  slot: number,
  item: Pick<InventoryEntry, 'goid' | 'count' | 'ability'> | undefined,
  ctx: InventoryMenuContext = {},
): ItemMenuEntrySpec[] {
  if (!item) return [];
  const out: ItemMenuEntrySpec[] = [];

  if (isWorn(slot)) {
    // client.dll 0x620c079c..0x620c0890: Unequip -> Details -> (Activate Item)
    out.push({ action: 'unequip', fourcc: 'IUEq', stringId: ITEM_MENU_STR.unequip, fallback: ITEM_MENU_FALLBACK.unequip });
    out.push({ action: 'details', fourcc: 'InfO', stringId: ITEM_MENU_STR.details, fallback: ITEM_MENU_FALLBACK.details });
    if (canActivateItem(item, ctx.fields, true)) {
      out.push({ action: 'activate', fourcc: 'IUse', stringId: ITEM_MENU_STR.activateItem, fallback: ITEM_MENU_FALLBACK.activateItem });
    }
    return out;
  }

  if (!isBag(slot)) return [];

  // client.dll 0x620c0383..0x620c06db: Split Quantity... -> Details -> Recycle -> (Appraise, Sell) -> (Activate Item)
  if (canSplit(slot, item)) {
    out.push({ action: 'split', fourcc: 'Insq', stringId: ITEM_MENU_STR.split, fallback: ITEM_MENU_FALLBACK.split });
  }
  out.push({ action: 'details', fourcc: 'InfO', stringId: ITEM_MENU_STR.details, fallback: ITEM_MENU_FALLBACK.details });
  if (!ctx.inLoadingArea) {
    out.push({ action: 'recycle', fourcc: 'InvR', stringId: ITEM_MENU_STR.recycle, fallback: ITEM_MENU_FALLBACK.recycle });
  }
  if (ctx.vendorOpen) {
    out.push({ action: 'appraise', fourcc: 'MApr', stringId: ITEM_MENU_STR.appraise, fallback: ITEM_MENU_FALLBACK.appraise });
    out.push({ action: 'sell', fourcc: 'MSel', stringId: ITEM_MENU_STR.sell, fallback: ITEM_MENU_FALLBACK.sell });
  }
  if (canActivateItem(item, ctx.fields, false)) {
    out.push({ action: 'activate', fourcc: 'IUse', stringId: ITEM_MENU_STR.activateItem, fallback: ITEM_MENU_FALLBACK.activateItem });
  }
  return out;
}

/** Stock `Details` entry for Abilities (`0x6205a8c0`), Vendor stock, and Loot (`0x620fb5e0`). */
export function buildDetailsOnlyMenu(): ItemMenuEntrySpec[] {
  return [{ action: 'details', fourcc: 'InfO', stringId: ITEM_MENU_STR.details, fallback: ITEM_MENU_FALLBACK.details }];
}

/** Lightweight bridge registered by VendorWindow (s8social) so Inventory right-click shows Appraise/Sell when Vendor is open. */
export interface VendorMenuBridge {
  readonly isOpen: boolean;
  appraise(slot: number): void;
  sell(slot: number): void;
}

let vendorBridge: VendorMenuBridge | null = null;
export function setVendorMenuBridge(bridge: VendorMenuBridge | null) { vendorBridge = bridge; }
export function getVendorMenuBridge(): VendorMenuBridge | null { return vendorBridge; }
