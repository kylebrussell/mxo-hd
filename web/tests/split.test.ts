import { describe, expect, it } from 'vitest';
import { AmountEntry, NO_SLOT, canSplit, pageDropTarget, slotDropTarget } from '../src/ui/items/split';
import { bagSlots, splitRecord } from '../src/net/items';

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');

describe('the stock split (client.dll 0x6203f5a0, 0x6203d270, 0x620a0000)', () => {
  it('offers "Split Quantity..." for a bag slot holding two or more (0x621cd790)', () => {
    expect(canSplit(3, { goid: 7332, count: 10 })).toBe(true);
    expect(canSplit(3, { goid: 7332, count: 1 })).toBe(false);
    expect(canSplit(0x65, { goid: 7332, count: 5 })).toBe(false); // worn
    expect(canSplit(3, undefined)).toBe(false);
  });

  it('starts "Choose Amount" at 1 and never passes the total (0x620ab860)', () => {
    const e = new AmountEntry(10);
    expect(e.amount).toBe(1);
    expect(new AmountEntry(1).amount).toBe(1);
    expect(e.up()).toBe(2);
    expect(e.up(true)).toBe(10); // Shift: 10 at a time, held at the total
    expect(e.down()).toBe(9);
    expect(e.down(true)).toBe(0); // below the step: 0
    expect(e.down()).toBe(0);
    expect(new AmountEntry(500).up(false, true)).toBe(101); // Ctrl: ×100
    expect(new AmountEntry(500).up(true, true)).toBe(500);
  });

  it('types digits and backspace as the dialog does (0x620ab9c0)', () => {
    const e = new AmountEntry(250);
    e.set(0);
    expect(e.digit(2)).toBe(2);
    expect(e.digit(4)).toBe(24);
    expect(e.digit(9)).toBe(249);
    expect(e.backspace()).toBe(24);
    expect(e.digit(7)).toBe(247);
    expect(e.digit(1)).toBe(250); // 2471 is held at the total
    expect(e.typed('1x7')).toBe(17);
    expect(e.typed('')).toBe(0);
    expect(e.typed('99999')).toBe(250);
  });

  it('drops on a slot: that slot, not the source or a worn slot', () => {
    expect(slotDropTarget(4, 3)).toBe(4);
    expect(slotDropTarget(3, 3)).toBeNull();
    expect(slotDropTarget(0x65, 3)).toBeNull();
  });

  it("drops on a page's empty space: its first same-item stack under 20, else its first free slot (0x620a0127)", () => {
    const page = bagSlots(0); // 1..16
    const inv = new Map<number, { goid: number; count: number }>();
    const at = (s: number) => inv.get(s);
    inv.set(1, { goid: 512, count: 1 }); inv.set(2, { goid: 531, count: 1 }); inv.set(3, { goid: 7332, count: 10 });
    // The source is the page's first Code Bit stack under 20: the client sends nothing.
    expect(pageDropTarget(page, 3, at)).toBeNull();
    // A full source (20 or more) is passed over: the first free slot.
    inv.set(3, { goid: 7332, count: 24 });
    expect(pageDropTarget(page, 3, at)).toBe(4);
    // Another stack of the same item with room, after the first free slot: that stack.
    inv.set(9, { goid: 7332, count: 5 });
    expect(pageDropTarget(page, 3, at)).toBe(9);
    // From another page onto a page with the item: the stack; onto a full page with none: 6b.
    expect(pageDropTarget(bagSlots(1), 3, at)).toBe(17);
    for (const s of bagSlots(2)) inv.set(s, { goid: 512, count: 1 });
    expect(pageDropTarget(bagSlots(2), 3, at)).toBe(NO_SLOT);
  });

  it('sends 68 <source> <dest> <amount u32> 00 (the NativeQa bag-stacks-atomic bytes)', () => {
    expect(hex(splitRecord(3, 4, 4))).toBe('68 03 04 04 00 00 00 00');
    expect(hex(splitRecord(3, NO_SLOT, 2))).toBe('68 03 6b 02 00 00 00 00');
  });
});
