/**
 * The ability bar's slot numbers, as client.dll's toolbar view cuts them. At setup (viewtoolbar.cpp, the
 * 0x621064b0..0x62106573 loop over both rows and ten slots) it builds a rect
 *   x = 0xf9 + 0x12 * slot, y = row ? 0x32 : 0x50   (neg / sbb / and 0xffffffe2 / add 0x50), w = 0x11, h = 8
 * asks Image_ToolBar (view + 0x80) for that piece of its own texture (vtable +0x38) and gives it to the slot's
 * Image_Number (vtable +0xd4). In the toolbar texture (the layout's 0x7a000e32) that is the grey "1".."10" row
 * (y 80) for the first row and the grey "Ctl1".."Ctl10" row (y 50) for the second: the layout's own Image_Number
 * images point at the yellow rows (y 69 and 39), which the client never shows there.
 */
export interface Rect { x: number; y: number; w: number; h: number }

export function toolbarNumberRect(row: 0 | 1, slot: number): Rect {
  return { x: 0xf9 + 0x12 * slot, y: row ? 0x32 : 0x50, w: 0x11, h: 8 };
}
