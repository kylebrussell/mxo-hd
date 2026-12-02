/**
 * Stock Inventory.uia (`0x02000003`) display rules from client.dll 7.6005 (`viewinventory.cpp`, ImageBase 0x62000000):
 *
 *  - `ViewInventory::UpdateBagColors` (`0x620be4b0..0x620be603`): counts occupied slots in each of the six 16-slot bags
 *    (`Inventory_Option_Bag1..6`, slots 1..96) and sets normal/highlighted text colour (`0x0d` / `0x0f`) to:
 *      - `0` items     -> `Text_BagHeading_Empty` (`0x6286c9e0`, colormap.xml `0xFFFFFFFF` `#ffffff`)
 *      - `1..15` items -> `Text_BagHeading`       (`0x6286c9c0`, colormap.xml `0xFFFFFF00` `#ffff00`)
 *      - `16` items    -> `Text_BagHeading_Full`  (`0x6286ca0c`, colormap.xml `0xFFFF0000` `#ff0000`)
 *    The pressed/checked state (`0x10`, `Inventory.uia` `styles[3]`) stays `Inventory_Bucket_Pressed` (`0xFF00FFFF`).
 *  - `ViewInventory::UpdateInfo` (`0x620bebb0..0x620bec2c`): overwrites `Inventory_Info_Label` (whose `.uia` placeholder
 *    is `0x60000071` `"Information: %U"`) with string `0x7a00023f` (`"%U"`), comma-grouped (e.g. `"1,100"` in native
 *    `04b-hud-inventory.jpg`).
 *  - `ViewInventory::SetShortName` (`0x620bea70..0x620beb14`): shows the selected slot's plain item name (`0x621e9dd0`)
 *    in `Inventory_ShortName`, or `""` when no slot is selected (`0x6b`), rather than an invented slot-count summary.
 */
import { BAGS, BAG_SIZE } from '../../net/items';
import { fillParams } from '../uia/render';

export type BagOccupancyState = 'empty' | 'partial' | 'full';

export const INVENTORY_BAG_STYLES = {
  empty: 'Text_BagHeading_Empty',
  partial: 'Text_BagHeading',
  full: 'Text_BagHeading_Full',
  active: 'Inventory_Bucket_Pressed',
} as const;

export type InventoryBagStyle = (typeof INVENTORY_BAG_STYLES)[keyof typeof INVENTORY_BAG_STYLES];

export const INVENTORY_BAG_FALLBACK: Record<keyof typeof INVENTORY_BAG_STYLES, string> = {
  empty: '#ffffff',
  partial: '#ffff00',
  full: '#ff0000',
  active: '#00ffff',
};

export const INVENTORY_STRINGS = {
  /** `"%U"` — ViewInventory::UpdateInfo (`0x620bebfc`). */
  info: 0x7a00023f,
} as const;

/** Counts distinct occupied slots in bag `bagIndex` (`0..BAGS-1`, server slots `bagIndex*16+1 .. (bagIndex+1)*16`). */
export function bagOccupancy(bagIndex: number, occupiedSlots: Iterable<number>): { count: number; state: BagOccupancyState } {
  if (bagIndex < 0 || bagIndex >= BAGS) return { count: 0, state: 'empty' };
  const lo = bagIndex * BAG_SIZE + 1;
  const hi = lo + BAG_SIZE - 1;
  const seen = new Set<number>();
  for (const s of occupiedSlots) {
    if (s >= lo && s <= hi) seen.add(s);
  }
  const count = seen.size;
  const state: BagOccupancyState = count === 0 ? 'empty' : count >= BAG_SIZE ? 'full' : 'partial';
  return { count, state };
}

/** Colormap style name for a bag tab (`Inventory_Option_Bag1..6`) given its occupancy state and checked state. */
export function bagTabStyle(state: BagOccupancyState, active: boolean): InventoryBagStyle {
  return active ? INVENTORY_BAG_STYLES.active : INVENTORY_BAG_STYLES[state];
}

/** Fallback hex colour for a bag tab if `colormap.xml` is unavailable. */
export function bagTabFallback(state: BagOccupancyState, active: boolean): string {
  return active ? INVENTORY_BAG_FALLBACK.active : INVENTORY_BAG_FALLBACK[state];
}

/** Formats `Inventory_Info_Label` using stock string `0x7a00023f` (`"%U"`, comma-grouped). */
export function inventoryInfoText(str: (id: number) => string | undefined, info: number): string {
  const n = Math.max(0, Math.trunc(Number.isFinite(info) ? info : 0));
  const fmt = str(INVENTORY_STRINGS.info) ?? '%U';
  return fillParams(fmt, n.toLocaleString('en-US'));
}

/** Formats `Inventory_ShortName`: transient notice when active, else selected item's plain name, else blank `""`. */
export function inventoryShortName(selectedName: string | undefined, notice?: string): { text: string; isNotice: boolean } {
  if (notice) return { text: notice, isNotice: true };
  if (selectedName) return { text: selectedName, isNotice: false };
  return { text: '', isNotice: false };
}
