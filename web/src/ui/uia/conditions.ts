/**
 * The condition icons of the player's and the target's windows (Player.uia BuffHud_CondFlag_List, Target.uia
 * Target_CondFlag_List): one icon per ConditionStateFlags bit that's set, from the install's state icons
 * (resource/interface/icons/states/*.txa).
 *
 * The bits are the client's own: client.dll registers its ST_* constants with these values (strings at file offset
 * 0x8f2324.., each pushed with its value; docs/STEALTH.md, docs/COMBAT-SYSTEM-ROADMAP.md match the ones seen on the
 * wire). Each bit is paired with the state icon of the same name. Bits with no icon of their own are left out: the PvP
 * flag (the player window's Player_PVP_Flag and the compass plaque show it), stealth, crash and the event slots.
 * The rids are this client's (7.6005 rezmap.lta); one the install lacks is skipped.
 */
export interface ConditionIcon {
  /** The ConditionStateFlags bit. */
  bit: number;
  /** A stable name (data-cond in the DOM, the e2e). */
  key: string;
  /** The tooltip. */
  label: string;
  /** The state icon's resource id. */
  rid: number;
}

/** Most limiting first: what stops you acting, then what weakens you, then states. */
export const CONDITION_ICONS: readonly ConditionIcon[] = [
  { bit: 0x00000020, key: 'stunned', label: 'Stunned', rid: 0x28000e75 },
  { bit: 0x00400000, key: 'mezzed', label: 'Mezzed', rid: 0x28000e7a },
  { bit: 0x00800000, key: 'rooted', label: 'Rooted', rid: 0x28000e74 },
  { bit: 0x00000200, key: 'blind', label: 'Blind', rid: 0x28000e70 },
  { bit: 0x00000100, key: 'confused', label: 'Confused', rid: 0x28000e71 },
  { bit: 0x00001000, key: 'powerless', label: 'Powerless', rid: 0x28000e79 },
  { bit: 0x00010000, key: 'disarmed', label: 'Disarmed', rid: 0x28000ef1 },
  { bit: 0x00000400, key: 'impairedConnection', label: 'Impaired Connection', rid: 0x28000e73 },
  { bit: 0x00000002, key: 'dazed', label: 'Dazed', rid: 0x28000ea6 },
  { bit: 0x00000004, key: 'offBalance', label: 'Off Balance', rid: 0x28000ea4 },
  { bit: 0x00000008, key: 'staggered', label: 'Staggered', rid: 0x28000ea5 },
  { bit: 0x00000080, key: 'enraged', label: 'Enraged', rid: 0x28000e72 },
  { bit: 0x00040000, key: 'concealed', label: 'Concealed', rid: 0x280011ed },
  { bit: 0x00080000, key: 'evading', label: 'Evading Combat', rid: 0xc00000d2 },
  { bit: 0x00100000, key: 'inCombat', label: 'In Combat', rid: 0x7a000036 },
  { bit: 0x00200000, key: 'sitting', label: 'Sitting', rid: 0x280011a9 },
];

/** The icons for these flags, in display order (none for null / undefined). */
export function conditionsOf(flags: number | null | undefined): ConditionIcon[] {
  if (!flags) return [];
  return CONDITION_ICONS.filter((c) => (flags & c.bit) !== 0);
}
