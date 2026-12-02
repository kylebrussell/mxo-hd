import { describe, expect, it } from 'vitest';
import {
  bagOccupancy,
  bagTabFallback,
  bagTabStyle,
  INVENTORY_BAG_STYLES,
  INVENTORY_STRINGS,
  inventoryInfoText,
  inventoryShortName,
} from '../src/ui/items/inventory-view';

describe('Inventory.uia view parity (client.dll ViewInventory 0x620be4b0 / 0x620bea70 / 0x620bebb0)', () => {
  it('classifies each 16-slot bag as empty, partial, or full and ignores worn slots', () => {
    const fullBag2 = Array.from({ length: 16 }, (_, i) => 17 + i); // bag index 1 (slots 17..32)
    // Slots: bag 1 has 2 items (1, 5), bag 2 is full (17..32), bag 3 has 1 item (33), worn slot 0x61 ignored.
    const slots = [1, 5, ...fullBag2, 33, 0x61, 0x69];

    expect(bagOccupancy(0, slots)).toEqual({ count: 2, state: 'partial' });
    expect(bagOccupancy(1, slots)).toEqual({ count: 16, state: 'full' });
    expect(bagOccupancy(2, slots)).toEqual({ count: 1, state: 'partial' });
    expect(bagOccupancy(3, slots)).toEqual({ count: 0, state: 'empty' });
    expect(bagOccupancy(4, slots)).toEqual({ count: 0, state: 'empty' });
    expect(bagOccupancy(5, slots)).toEqual({ count: 0, state: 'empty' });
  });

  it('picks stock colormap styles for active vs unchecked empty/partial/full bag tabs', () => {
    expect(bagTabStyle('empty', false)).toBe(INVENTORY_BAG_STYLES.empty);
    expect(bagTabStyle('partial', false)).toBe(INVENTORY_BAG_STYLES.partial);
    expect(bagTabStyle('full', false)).toBe(INVENTORY_BAG_STYLES.full);

    // Checked/active tab uses Inventory_Bucket_Pressed regardless of occupancy (0x620be5a4 only sets 0x0d/0x0f).
    expect(bagTabStyle('empty', true)).toBe(INVENTORY_BAG_STYLES.active);
    expect(bagTabStyle('partial', true)).toBe(INVENTORY_BAG_STYLES.active);
    expect(bagTabStyle('full', true)).toBe(INVENTORY_BAG_STYLES.active);

    expect(bagTabFallback('empty', false)).toBe('#ffffff');
    expect(bagTabFallback('partial', false)).toBe('#ffff00');
    expect(bagTabFallback('full', false)).toBe('#ff0000');
    expect(bagTabFallback('partial', true)).toBe('#00ffff');
  });

  it('formats Inventory_Info_Label via stock 0x7a00023f ("%U") without an "Information:" prefix', () => {
    const str = (id: number) => (id === INVENTORY_STRINGS.info ? '%U' : undefined);
    expect(inventoryInfoText(str, 1100)).toBe('1,100');
    expect(inventoryInfoText(str, 0)).toBe('0');
    expect(inventoryInfoText(str, 1234567)).toBe('1,234,567');
    expect(inventoryInfoText(() => undefined, 1100)).toBe('1,100');
  });

  it('leaves Inventory_ShortName blank when unselected, shows plain item name when selected, and prioritizes notices', () => {
    expect(inventoryShortName(undefined)).toEqual({ text: '', isNotice: false });
    expect(inventoryShortName('Starter Pistol')).toEqual({ text: 'Starter Pistol', isNotice: false });
    expect(inventoryShortName('Starter Pistol', 'Click recycle again to turn it into Information.')).toEqual({
      text: 'Click recycle again to turn it into Information.',
      isNotice: true,
    });
  });
});
