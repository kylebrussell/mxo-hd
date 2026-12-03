/**
 * The stock item tooltip record (client.dll FormatTooltip 0x621eea70, the item path) that MouseText.uia shows over a
 * bag, worn, loot or vendor slot (viewinventory.cpp 0x620bee00 / 0x620bf050 -> SetToolTip):
 * - +0x00 title: the item's Info name (0x621e6310).
 * - +0x46 quantity: for a stackable item the stack size from the descriptor's amount byte ((flags >> 18 & 0x1f) + 1,
 *   0x621eeb50); MouseText shows it above 1.
 * - +0x48 / +0x49 stability and purity: for an item that does not stack, (flags >> 28) & 7 and (flags >> 26) & 3
 *   (0x621eedc1..0x621eedf2), i.e. the descriptor's top byte >> 4 & 7 and >> 2 & 3. 0 / 0 still shows the stability
 *   icon and three unlit pips.
 * - +0x18 statistics: the 0x621eea70 lines InfoPanel.uia's Details also shows (./info-panel.ts formatItemDetailsLines).
 * - +0x38 icon (0x621ef647). The rotating 3D model (+0x34, 0x6200bdb0) is not drawn: the icon stands in for it.
 * Stackable (0x625d9f90): IsAConsumable (0x625d9d10), a CodeFragment component (0x625d93e0) or IsStackable.
 */
import type { MouseTextInfo } from '../uia/mouse-text';
import { formatItemDetailsLines, type InfoFormatDeps } from './info-panel';

/** client.dll 0x625d9f90. */
export function isStackable(f: Record<string, number> | undefined): boolean {
  if (!f) return false;
  return !!(f['InvItem/IsAConsumable'] || f['IsAConsumable'] || f['CodeFragment/FragmentType'] !== undefined
    || f['InvItem/IsStackable'] || f['CodeObj/IsStackable'] || f['IsStackable']);
}

export interface ItemMouseTextInput {
  name: string;
  icon?: string;
  /** GOB fields (undefined while they load: no statistics, no stack test yet). */
  fields?: Record<string, number>;
  /** Stack size (InventoryEntry.count). */
  count?: number;
  /** The descriptor's top byte (InventoryEntry.purity): stability and purity of an item that does not stack. */
  purityByte?: number;
  deps: InfoFormatDeps;
}

export function itemMouseText(i: ItemMouseTextInput): MouseTextInfo {
  const stack = isStackable(i.fields);
  const lines = i.fields ? formatItemDetailsLines(i.fields, i.deps) : [];
  const b = (i.purityByte ?? 0) & 0xff;
  return {
    title: i.name,
    statistics: lines.join('\n'),
    icon: i.icon,
    quantity: stack ? i.count ?? 1 : undefined,
    // a set top bit (flags < 0) reads as 0 / 0
    stability: stack || !i.fields ? undefined : b & 0x80 ? 0 : (b >> 4) & 7,
    purity: stack || !i.fields ? undefined : b & 0x80 ? 0 : (b >> 2) & 3,
  };
}
