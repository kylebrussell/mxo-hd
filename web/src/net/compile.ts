/**
 * The Compile window's own protocol, as client.dll's Compile view (view 0x2b; Compile.uia, `Crafting_Code_Tree`) uses
 * it: `60` to compile a code from the code archive, `61` for the result. The Writer (view 0x2a) is the one that sends
 * 81 2e and reads 81 2f (./economy.ts); the web's Compile window used to borrow those.
 *
 * Compile button (0x620836b0): the selected tree row names an archive slot below 0x208; its value comes from the
 * client's archive (0x629eabc4 + slot * 8). An ability entry (top bit set, 0x04000000 clear) is not a code; any other
 * value's GOID is `(value >> 7) & 0x7ffff`. If the character's information is below the code's cost (0x62080630) the
 * window shows result 4 itself and sends nothing. Otherwise it sends
 *   60 <GOID u32> <archive slot u16> 00 <Compiler tool bag slot u8> 01
 * (0x6208375a..0x6208377c: slot at +5, 0 at +7, the tool slot [view + 0xc1] at +8, 1 at +9), starts its progress
 * timer for the seconds 0x6207f650 works out from the code's Complexity and GOCategoryID (0x620800e0) and disables
 * Crafting_BG (flag 2, 0x620837ff) until the answer.
 *
 * 61 <ResultCode u8> (dispatch case 0x61 -> 0x621ca250 -> view 0x2b's 0x62083820) re-enables the window, stops the
 * timer and shows the result (0x62082bb0: WC_ResultWindow on, WC_Result_Announce and WC_Result_Text by jump table
 * 0x62082e30), the text's %s being the code's item name.
 *
 * The server answers it (hds ClientActionsHandler.StoredCompile / OrdinaryItemCompile): an ordinary item code is a
 * timed compile with a skill roll, a stored code (Code Bits and the like) completes at once.
 */
const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
const u32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];

/** The archive's slots (the client's array holds 0x208). */
export const ARCHIVE_SLOTS = 0x208;

/** Client 60: compile the code in archive `slot` with the Compiler in bag slot `toolSlot`. */
export function storedCompileRecord(goid: number, slot: number, toolSlot: number): Uint8Array {
  return new Uint8Array([0x60, ...u32(goid >>> 0), ...u16(slot), 0x00, toolSlot & 0xff, 0x01]);
}

/** Server 61 <ResultCode u8>. */
export function parseCompileDone(rec: Uint8Array): number | null {
  return rec.length >= 2 && rec[0] === 0x61 ? rec[1] : null;
}

/** An archive entry that is a code (not an ability): its GOID and charges. */
export interface ArchiveCode { slot: number; goid: number; charges: number; stored: boolean }

/**
 * Reads an archive value as the Compile button does. Two packings carry codes: stored codes (hds CodeStorage.Pack:
 * `0x84000000 | goid << 7 | count - 1`) and written item codes (hds OrdinaryItemCode.Packed: `goid << 7 | charges`).
 * Abilities (`0x80000000 | id << 10`, AbilityMemory) are not codes.
 */
export function archiveCode(slot: number, value: number): ArchiveCode | null {
  const v = value >>> 0;
  if ((v & 0x80000000) !== 0 && (v & 0x04000000) === 0) return null;
  const stored = ((v & 0xfc000000) >>> 0) === 0x84000000;
  const goid = (v >>> 7) & 0x7ffff;
  const charges = stored ? (v & 0x7f) + 1 : v & 0x7f;
  if (!goid || charges < 1 || slot >= ARCHIVE_SLOTS) return null;
  return { slot, goid, charges, stored };
}

/**
 * The Compile view's result table (0x62082e30), by ResultCode: the announcement and the text (with the item name for
 * %s). 2 shows nothing and resets the window (0x620806f0).
 */
export const COMPILE_RESULTS: Record<number, { announce: number; text: number } | null> = {
  0: { announce: 0x5e0000af, text: 0x5e0000ae }, // SUCCESS; "%s has been placed into your Inventory."
  1: { announce: 0xaa00007c, text: 0x5e0000b2 }, // FAILED; "You have failed to Compile %s"
  2: null,
  3: { announce: 0xaa00007c, text: 0x5e0000b7 }, // FAILED; "You failed to Compile because your inventory is full."
  4: { announce: 0xaa00007c, text: 0x5e0000d5 }, // FAILED; "Not enough info to compile %s."
  5: { announce: 0xaa00007c, text: 0x80000088 }, // FAILED; "You already have one of that Singleton item."
};
/** The client-side refusal before sending: not enough information (result 4). */
export const NOT_ENOUGH_INFO = 4;

/**
 * The compile timer (hds OrdinaryItemCode.Seconds, a port of 0x6207f650): `(2 * complexity - skill + 2)`, reduced by
 * the general and consumable compile reductions (percent), clamped to 3..50 seconds. The web does not know the
 * character's skill values, so callers pass what they have (0 by default) and the bar is an estimate the 61 ends.
 */
export function compileSeconds(complexity: number, skill = 0, reduction = 0, consumableReduction = 0): number {
  const first = Math.fround((2 * complexity - (skill << 16 >> 16) + 2) * (100 - (reduction << 16 >> 16)) * 0.01);
  const second = Math.fround(first * (100 - (consumableReduction << 16 >> 16)) * 0.01);
  return Math.min(50, Math.max(3, second));
}

/** How long past the compile estimate the window still waits for 61. */
export const COMPILE_PENDING_GRACE_MS = 15000;

/** True when `now` is past `at` by more than the estimate plus {@link COMPILE_PENDING_GRACE_MS}. The limit itself is still in time. */
export function compilePendingExpired(at: number, seconds: number, now: number): boolean {
  return now - at > seconds * 1000 + COMPILE_PENDING_GRACE_MS;
}

/** Fills a result string's %s (the client's own strings use one). */
export const fillName = (text: string, name: string) => text.replace('%s', name);

/**
 * Client 81 2e from the Writer (Code Analyser) for an item code (hds CraftingRequests.ParseCompile, writer rows; native
 * 0x6208b451 / 0x6208b558): `81 2e <source u32> <array offset u16 = 9> <tool slot u8> <count u16>` then one row per
 * ingredient, `<source u16: 0x8000 bag | 0x4000 archive> <slot u16> <GOID u32>`. The source is `goid << 7`.
 */
export function writerRecord(goid: number, toolSlot: number, ingredients: { slot: number; goid: number; archive?: boolean }[]): Uint8Array {
  const rows = ingredients.flatMap((i) => [...u16(i.archive ? 0x4000 : 0x8000), ...u16(i.slot), ...u32(i.goid >>> 0)]);
  return new Uint8Array([0x81, 0x2e, ...u32(((goid & 0x7ffff) << 7) >>> 0), ...u16(9), toolSlot & 0xff, ...u16(ingredients.length), ...rows]);
}
