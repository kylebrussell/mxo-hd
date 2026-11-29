/**
 * Server 81 67: an ability's combat-log line (mxo-hd AbilityMessages.Build, read-only reference):
 *
 *   81 67 <name1At u16> <name2At u16> <string id u32> <to caster u8> <ability u32> <ability object u32> <valuesAt u16>
 *         00 <type u8> <len1 u16> <caster name, NUL> <len2 u16> <target name, NUL> <count u16> <count x i32>
 *
 * The offsets count from the record's first byte (the opcode). Free-cast viral attacks (Logic Barrage and the other
 * Hacker casts) roll attack against the target's defence first (FreeCastViralContest): the line is 0x240000f1 when the
 * attack hits and 0x240000f2 when the target deflects it, with the rolls as values [attack, 0, defence, 0]. A
 * deflected cast does no damage, and the NPC then fights back (AbilityTargets.Land: MobAggro.Retaliate).
 */
export const ABILITY_LINE = { viralHit: 0x240000f1, viralDeflect: 0x240000f2 } as const;

export interface AbilityMessage {
  stringId: number;
  toCaster: boolean;
  ability: number;
  abilityObject: number;
  type: number;
  caster: string;
  target: string;
  values: number[];
}

export function parseAbilityMessage(b: Uint8Array): AbilityMessage | null {
  if (b.length < 27 || b[0] !== 0x81 || b[1] !== 0x67) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const name = (at: number) => {
    if (at + 2 > b.length) return null;
    const n = v.getUint16(at, true);
    if (n < 1 || at + 2 + n > b.length) return null;
    return String.fromCharCode(...b.subarray(at + 2, at + 2 + n - 1));
  };
  const name1At = v.getUint16(2, true), name2At = v.getUint16(4, true), valuesAt = v.getUint16(19, true);
  const caster = name(name1At), target = name(name2At);
  if (caster === null || target === null || valuesAt + 2 > b.length) return null;
  const count = v.getUint16(valuesAt, true);
  if (valuesAt + 2 + count * 4 > b.length) return null;
  const values: number[] = [];
  for (let i = 0; i < count; i++) values.push(v.getInt32(valuesAt + 2 + i * 4, true));
  return {
    stringId: v.getUint32(6, true), toCaster: b[10] === 1, ability: v.getUint32(11, true), abilityObject: v.getUint32(15, true),
    type: b[22], caster, target, values,
  };
}

/** A viral contest's outcome for `ability`, from an 81 67 record: 'hit', 'deflect', or null (another line). */
export function viralOutcome(b: Uint8Array, ability?: number): 'hit' | 'deflect' | null {
  const m = parseAbilityMessage(b);
  if (!m || (ability !== undefined && m.ability !== ability)) return null;
  return m.stringId === ABILITY_LINE.viralHit ? 'hit' : m.stringId === ABILITY_LINE.viralDeflect ? 'deflect' : null;
}

/**
 * The at-rest ranged specials' contest (mxo-hd PR 1205, PoisonKnifeContest: Poison Knife 146, Hindering Shot 130, Deadly
 * Shot 454): the same attack-against-defence roll. A player target gets an 81 67 line, 0x7a0002d6 on a hit and 0x7a000218
 * on a deflect. The caster only gets a system chat notice (the source string ids aren't identified yet):
 * "<ability> hit <target>. (a vs b)" or "<target> deflected <ability>. (a vs b)". A deflected shot is still fired: the
 * PlayThrow record comes, but there's no damage, state or modifiers, and the inner strength is still spent.
 */
export const RANGED_LINE = { hit: 0x7a0002d6, deflect: 0x7a000218 } as const;
export const RANGED_CONTEST_ABILITIES: Record<string, number> = { 'Poison Knife': 146, 'Hindering Shot': 130, 'Deadly Shot': 454 };

export interface RangedContestNotice { outcome: 'hit' | 'deflect'; ability: number; name: string; target: string; attack: number; defense: number }

const NAMES = Object.keys(RANGED_CONTEST_ABILITIES).join('|');
const NOTICE = new RegExp(String.raw`^(?:(?<dtarget>.+) deflected (?<dname>${NAMES})|(?<hname>${NAMES}) hit (?<htarget>.+))\. \((?<a>-?\d+) vs (?<d>-?\d+)\)$`);

/** The caster's contest notice, or null for any other line. */
export function rangedContestNotice(text: string): RangedContestNotice | null {
  const m = NOTICE.exec(text.trim());
  if (!m?.groups) return null;
  const g = m.groups, deflect = g.dname !== undefined, name = deflect ? g.dname : g.hname;
  return { outcome: deflect ? 'deflect' : 'hit', ability: RANGED_CONTEST_ABILITIES[name], name, target: deflect ? g.dtarget : g.htarget, attack: Number(g.a), defense: Number(g.d) };
}

/** A ranged contest's outcome for `ability` from the recipient's 81 67 line: 'hit', 'deflect', or null (another line). */
export function rangedOutcome(b: Uint8Array, ability?: number): 'hit' | 'deflect' | null {
  const m = parseAbilityMessage(b);
  if (!m || (ability !== undefined && m.ability !== ability)) return null;
  return m.stringId === RANGED_LINE.hit ? 'hit' : m.stringId === RANGED_LINE.deflect ? 'deflect' : null;
}
