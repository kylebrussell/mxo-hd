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
