/**
 * The target window's rank chevrons (Target.uia chevron01_weakling, chevron02_tough, chevron03_boss), as client.dll
 * shows them. Its level-and-rank setter (0x62101110, called by the target display at 0x622364c0) switches on the rank
 * byte and sets the visible flag (vtable +0x94; +0x98 clears it) of the chevron widgets bound at +0x290 / +0x294 /
 * +0x298 (0x62101e92..0x62101f41):
 *   1 -> all three, 2 -> chevron01 and chevron02, 3 -> chevron01 only, anything else -> none.
 * The byte is the NPC's NPCRank, where 1 is boss, 2 tough and 3 weakling (docs/PROGRESSION-PARITY.md: every captured
 * NPC creation carries it, e.g. A.S.P. Majors and Special Agents 1, Chopper Jumpers 2, Chopper Runners 3). So a boss
 * shows three chevrons and a weakling one.
 */
export const CHEVRONS = ['chevron01_weakling', 'chevron02_tough', 'chevron03_boss'] as const;

/** The NPCRank names (1 boss, 2 tough, 3 weakling). */
export const RANK_NAMES: Record<number, string> = { 1: 'boss', 2: 'tough', 3: 'weakling' };

/** Which chevrons show for an NPCRank (in CHEVRONS order). */
export function chevronsShown(rank: number | null | undefined): boolean[] {
  const n = rank === 1 || rank === 2 || rank === 3 ? 4 - rank : 0;
  return CHEVRONS.map((_, i) => i < n);
}
