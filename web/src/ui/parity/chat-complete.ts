/**
 * [parity] PARITY-GAPS #29: Tab in the chat input completes a slash command, as client.dll's chat view does it.
 *
 * - The input's character handler (0x62069a30) sends Tab (9) to 0x62067b00; every other character clears the
 *   view's "completing" flag (+0xa4) after it is handled.
 * - The first Tab (flag clear) asks the command table (0x629ee290, 0x6225b1c0) for every command whose word starts
 *   with the input's text, lowercased (towlower 0x62421c50; the match is `find(text) == 0`, so an empty input matches
 *   them all), sets the flag and takes the first. The table is the map at +0xf0 that 0x62254020 fills from its 116
 *   string ids, keyed by the lowercased word, so the matches come in the map's order (wide-string compare).
 * - Each further Tab takes the next match, wrapping to the first; with Shift held (GetKeyState(VK_SHIFT) < 0) the
 *   previous one, wrapping to the last (0x62067b76..0x62067bdc).
 * - The input's text becomes that word (0x62067c0c, set through the view's +0x148), with no space after it and no
 *   channel parse. No match leaves the text as it was.
 */

/** client.dll 0x62254020's table: the 116 command string ids, in its order. */
export const COMMAND_IDS: readonly number[] = [
  0x60000114, 0x6000010f, 0x600000f8, 0x600000f2, 0x02000114, 0x600000d7, 0x600000d4, 0x600000d5, 0x600000d3,
  0x600000d2, 0x600000cd, 0x600000ce, 0x600000d0, 0x600000d1, 0x600000c7, 0x600000bc, 0x600000bd, 0x600000cb,
  0x600000ca, 0x600000cc, 0x600000c8, 0x600000b9, 0x600000b8, 0x600000b7, 0x2e000061, 0x2e000063, 0x600000b4,
  0x60000095, 0x6000008f, 0x2e000003, 0x2e000004, 0x2e000005, 0x2e000006, 0x2e000007, 0x0200013b, 0x2e000008,
  0x2e000009, 0x2e00000a, 0x2e00000b, 0x02000073, 0x2e00000c, 0x2e00000d, 0x2e00000e, 0x3a000077, 0x2e00000f,
  0x26000019, 0x3a00000a, 0x3a00000b, 0x3a000073, 0x3a000074, 0x3a000075, 0x3a000076, 0x2e000010, 0x2e000011,
  0x3e000006, 0x60000061, 0x60000060, 0x6000005f, 0x6000005e, 0x60000062, 0x2e000013, 0x2e000014, 0x2e000015,
  0x2e000016, 0x2e000019, 0x2e000017, 0x2e00002d, 0x52000105, 0x02000055, 0x3a000040, 0x3e00002a, 0x80000008,
  0x80000009, 0x8000000a, 0x8000000b, 0x3a000052, 0x2e000028, 0x0200013e, 0xb2000010, 0xb2000024, 0xb2000028,
  0xb200002d, 0xb200003a, 0xb200003b, 0xb2000039, 0xb2000043, 0xb2000045, 0x600000c4, 0x80000040, 0x1e000007,
  0x5a000017, 0x5e0000cb, 0x2e000092, 0x2e000097, 0x2e000093, 0x2e000099, 0xb2000062, 0xb2000063, 0x44000004,
  0x02000133, 0x1e000010, 0x7a000295, 0x02000147, 0xda000000, 0x0200015b, 0x5e0000e0, 0x5e0000e7, 0x02000176,
  0x3e000031, 0x7a0002d8, 0xc60027ab, 0xc60027b5, 0xc60027ba, 0xc60027bb, 0xc60027c5, 0xc60027c6,
];

type Str = (id: number) => string | undefined;

/** The command words as the table keys them: each string lowercased (the install's own spelling, e.g. "/radio"). */
export function commandWords(str: Str): string[] {
  const set = new Set<string>();
  for (const id of COMMAND_IDS) { const s = str(id); if (s && s.startsWith('/')) set.add(s.toLowerCase()); }
  // std::map<std::wstring> order: UTF-16 code units, not locale order
  return [...set].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The matches 0x6225b1c0 lists for the input's text. */
export const completionsFor = (text: string, words: readonly string[]) => {
  const t = text.toLowerCase();
  return words.filter((w) => w.startsWith(t));
};

/** One chat input's Tab state (the view's +0xa4 flag and the shared list / index, 0x629e23a4..0x629e23b0). */
export class TabCompleter {
  private list: string[] = [];
  private index = 0;
  private active = false;
  constructor(private words: () => readonly string[]) {}
  /** Any other character typed or deleted: the next Tab starts a new list. */
  reset() { this.active = false; }
  /** A Tab on `text`: the new text, or null when nothing matches. */
  tab(text: string, shift: boolean): string | null {
    if (!this.active) {
      this.list = completionsFor(text, this.words());
      this.active = true;
      this.index = 0;
    } else if (shift) {
      this.index = this.index - 1 < 0 ? this.list.length - 1 : this.index - 1;
    } else {
      this.index = this.index + 1 >= this.list.length ? 0 : this.index + 1;
    }
    return this.list.length ? this.list[this.index] ?? null : null;
  }
}
