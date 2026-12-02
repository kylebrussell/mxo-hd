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

/**
 * Core stock `stringtable_client` ids carried by `81 67` (`hds AbilityMessages.cs` & `DuelPackets.cs`).
 * Used for semantic classification (channel colour, combat floaters) and as English fallbacks when no install
 * string table is loaded.
 */
export const ABILITY_STRING = {
  viralHit: 0x240000f1,
  viralDeflect: 0x240000f2,
  infectsCaster: 0xc6000019,
  infectsTarget: 0xc600001a,
  damageCaster: 0x7c0000fa,
  damageTarget: 0x7c0000f9,
  damageSelf: 0x7c0000fb,
  healSelf: 0x7c00000c,
  healCaster: 0x7c00001c,
  healTarget: 0x7c00001d,
  stunCaster: 0xc400001a,
  stunTarget: 0xc400001b,
  immunityCaster: 0xc60020c7,
  immunityTarget: 0xc60020c8,
  powerlessCaster: 0x7a00004e,
  powerlessTarget: 0x7a00004d,
  pacifyCaster: 0xc600000c,
  pacifyTarget: 0xc600000d,
  blindCaster: 0xc600000a,
  blindTarget: 0x7c0001c0,
  confuseCaster: 0xc6000199,
  enrageCaster: 0xc60013cf,
  enrageTarget: 0xc60013d0,
  rootCaster: 0x7c00014d,
  rootTarget: 0x7c000152,
  stateEnded: 0x7a00003c,
  bufferFullCaster: 0x5e00008c,
  bufferFullTarget: 0x7a00027a,
  bufferFullSelf: 0x7a00027d,
  buffRefreshedSelf: 0x7a00014f,
  buffRefreshedTarget: 0x7a000150,
  rangedHit: 0x7a0002d6,
  rangedDeflect: 0x7a000218,
  outOfCombatOnly: 0xc6002776,
  killNotice: 0x60000086,
} as const;

const ABILITY_FALLBACKS: Record<number, string> = {
  [ABILITY_STRING.viralHit]: '%2s hit %3s with a %1z attack.',
  [ABILITY_STRING.viralDeflect]: "%3s deflected %2s's %1z attack.",
  [ABILITY_STRING.infectsCaster]: 'Your %1z infects %3s!',
  [ABILITY_STRING.infectsTarget]: "%2s's %1z infects you!",
  [ABILITY_STRING.damageCaster]: 'Your %1z does %4I damage to %3s.',
  [ABILITY_STRING.damageTarget]: "%2s's %1z does %4I damage to you.",
  [ABILITY_STRING.damageSelf]: 'Your %1z does %4d damage to you!',
  [ABILITY_STRING.healSelf]: 'Your %1z has restored %4I health to yourself.',
  [ABILITY_STRING.healCaster]: 'You restore %4I health to %3s!',
  [ABILITY_STRING.healTarget]: '%2s restores you for %4I health!',
  [ABILITY_STRING.stunCaster]: 'Your %1z stuns %3s!',
  [ABILITY_STRING.stunTarget]: "%2s's %1z stuns you!",
  [ABILITY_STRING.immunityCaster]: '%3s will be immune to stun and pacify for %4I seconds.',
  [ABILITY_STRING.immunityTarget]: 'You will be immune to stun and pacify for %4I seconds.',
  [ABILITY_STRING.powerlessCaster]: 'Your %1z has rendered %3s powerless!',
  [ABILITY_STRING.powerlessTarget]: "%2s's %1z has rendered you powerless!",
  [ABILITY_STRING.pacifyCaster]: 'Your %1z pacifies %3s!',
  [ABILITY_STRING.pacifyTarget]: "%2s's %1z pacifies you!",
  [ABILITY_STRING.blindCaster]: 'Your %1z blinds %3s!',
  [ABILITY_STRING.blindTarget]: "%2s's %1z blinds you!",
  [ABILITY_STRING.confuseCaster]: 'Your %1z confuses %3s!',
  [ABILITY_STRING.enrageCaster]: 'Your %1z enrages %3s.',
  [ABILITY_STRING.enrageTarget]: "%2s's %1z enrages you!",
  [ABILITY_STRING.rootCaster]: 'Your %1z has locked %3s in place.',
  [ABILITY_STRING.rootTarget]: "%2s's %1z has locked you in place!",
  [ABILITY_STRING.stateEnded]: 'You are no longer %4z.',
  [ABILITY_STRING.bufferFullCaster]: "%3s's buffer is full and cannot accept any more programs.",
  [ABILITY_STRING.bufferFullTarget]: "Your buffer is full and cannot accept %2s's program.",
  [ABILITY_STRING.bufferFullSelf]: 'Your buffer is full and cannot accept any more programs.',
  [ABILITY_STRING.buffRefreshedSelf]: 'You have refreshed your already running %1z ability.',
  [ABILITY_STRING.buffRefreshedTarget]: '%2s has refreshed your already running %1z ability.',
  [ABILITY_STRING.rangedHit]: "%2s's %1z affects you.",
  [ABILITY_STRING.rangedDeflect]: "%2s's %1z misses you.",
  [ABILITY_STRING.outOfCombatOnly]: '%1z may not be used while you are affected by the combat state.',
  [ABILITY_STRING.killNotice]: '%3s was just killed by %2s.',
};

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
  if (b.length < 23 || b[0] !== 0x81 || b[1] !== 0x67) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const name = (at: number) => {
    if (at === 0) return '';
    if (at < 23 || at + 2 > b.length) return null;
    const n = v.getUint16(at, true);
    if (n < 1 || at + 2 + n > b.length) return null;
    return String.fromCharCode(...b.subarray(at + 2, at + 2 + n - 1));
  };
  const name1At = v.getUint16(2, true), name2At = v.getUint16(4, true), valuesAt = v.getUint16(19, true);
  const caster = name(name1At), target = name(name2At);
  if (caster === null || target === null) return null;
  const values: number[] = [];
  // Retail kill notices (DuelPackets.BuildKillLine, 0x60000086) leave valuesAt = 0 when no values array is present.
  if (valuesAt !== 0) {
    if (valuesAt < 23 || valuesAt + 2 > b.length) return null;
    const count = v.getUint16(valuesAt, true);
    if (valuesAt + 2 + count * 4 > b.length) return null;
    for (let i = 0; i < count; i++) values.push(v.getInt32(valuesAt + 2 + i * 4, true));
  }
  return {
    stringId: v.getUint32(6, true), toCaster: b[10] === 1, ability: v.getUint32(11, true), abilityObject: v.getUint32(15, true),
    type: b[22], caster, target, values,
  };
}

/**
 * Extracts the ability id named by an `81 67` record (or null when it names a non-ability object or nothing).
 * Type 0x07 (damage/heal lines) sets `ability = 0x1000` and encodes `abilityObject = 0x80000000 | (id << 10)`.
 * Type 0x08 / 0x00 carries the ability id directly in `ability`.
 */
export function abilityIdOf(msg: AbilityMessage): number | null {
  if ((msg.type === 0x07 || msg.ability === 0x1000) && (msg.abilityObject & 0x80000000) !== 0) {
    const id = (msg.abilityObject >>> 10) & 0x3fff;
    return id > 0 ? id : null;
  }
  if (msg.ability > 0 && msg.ability !== 0x1000 && msg.ability < 0x1000) return msg.ability;
  return null;
}

/** Extracts an ability id from a packed GOID (`0x80000000 | id << 10`), or null for ordinary item GOIDs. */
export function abilityIdFromGoid(goid: number): number | null {
  const u = goid >>> 0;
  if ((u & 0x80000000) === 0) return null;
  const id = (u >>> 10) & 0x3fff;
  return id > 0 ? id : null;
}

export interface AbilityMessageResolver {
  str(id: number): string | undefined;
  abilityName?(id: number): string;
  objectName?(goid: number): string;
}

export type AbilityMessageChannel = 'combat_hit' | 'combat_got' | 'combat_miss' | 'combat' | 'ability';

export interface AbilityMessageFloater {
  kind: 'outgoing' | 'incoming' | 'miss';
  text: string;
  targetName: string;
  isSelf: boolean;
  amount?: number;
}

export interface FormattedAbilityMessage {
  text: string;
  channel: AbilityMessageChannel;
  floater?: AbilityMessageFloater;
}

const DEFLECT_IDS = new Set<number>([ABILITY_STRING.viralDeflect, ABILITY_STRING.rangedDeflect]);
const DAMAGE_CASTER_IDS = new Set<number>([ABILITY_STRING.damageCaster]);
const DAMAGE_TARGET_IDS = new Set<number>([ABILITY_STRING.damageTarget, ABILITY_STRING.damageSelf]);
const OFFENSIVE_CASTER_IDS = new Set<number>([
  ABILITY_STRING.viralHit, ABILITY_STRING.infectsCaster, ABILITY_STRING.stunCaster,
  ABILITY_STRING.powerlessCaster, ABILITY_STRING.pacifyCaster, ABILITY_STRING.blindCaster,
  ABILITY_STRING.confuseCaster, ABILITY_STRING.enrageCaster, ABILITY_STRING.rootCaster,
]);
const OFFENSIVE_TARGET_IDS = new Set<number>([
  ABILITY_STRING.infectsTarget, ABILITY_STRING.stunTarget, ABILITY_STRING.powerlessTarget,
  ABILITY_STRING.pacifyTarget, ABILITY_STRING.blindTarget, ABILITY_STRING.enrageTarget,
  ABILITY_STRING.rootTarget, ABILITY_STRING.rangedHit,
]);

/** Classifies an `81 67` record into its stock System-pane colour channel. */
export function classifyAbilityMessage(msg: AbilityMessage): AbilityMessageChannel {
  const id = msg.stringId >>> 0;
  if (DEFLECT_IDS.has(id)) return 'combat_miss';
  if (DAMAGE_CASTER_IDS.has(id) || OFFENSIVE_CASTER_IDS.has(id)) return 'combat_hit';
  if (DAMAGE_TARGET_IDS.has(id) || OFFENSIVE_TARGET_IDS.has(id)) return 'combat_got';
  if (id === ABILITY_STRING.killNotice) return 'combat';
  return 'ability';
}

/**
 * Formats an `81 67` record in the stock client's words (`client.dll 0x621e4b50`):
 *   - `%1z` / `%1o`: the ability or object name
 *   - `%2s`: caster name (`name1`)
 *   - `%3s`: target name (`name2`)
 *   - `%<n>I` / `%<n>i` / `%<n>d` / `%<n>u` / `%<n>U` (`n >= 4`): `values[n - 4]`
 *   - `%<n>z` (`n >= 4`): `stringtable_client` entry `values[n - 4] >>> 0` (e.g. `StateEnded` `"You are no longer %4z."`)
 *   - `%<n>o` (`n >= 4`): ability or game object named by GOID `values[n - 4] >>> 0` (e.g. Counter Upgrade)
 */
export function formatAbilityMessage(msg: AbilityMessage, resolve: AbilityMessageResolver): FormattedAbilityMessage | null {
  const id = msg.stringId >>> 0;
  const template = resolve.str(id) ?? ABILITY_FALLBACKS[id];
  if (!template) return null;

  const abId = abilityIdOf(msg);
  const name1 = abId !== null
    ? (resolve.abilityName?.(abId) ?? `ability ${abId}`)
    : (msg.abilityObject ? (resolve.objectName?.(msg.abilityObject) ?? `object ${msg.abilityObject}`) : '');

  const resolveObj = (raw: number) => {
    const aid = abilityIdFromGoid(raw);
    if (aid !== null) return resolve.abilityName?.(aid) ?? `ability ${aid}`;
    return resolve.objectName?.(raw >>> 0) ?? `object ${raw >>> 0}`;
  };

  let seqVal = 0;
  const text = template.replace(/%(\d+)?([a-zA-Z])/g, (whole, numStr: string | undefined, kind: string) => {
    if (numStr !== undefined) {
      const n = Number(numStr);
      if (n === 1) return name1;
      if (n === 2) return msg.caster;
      if (n === 3) return msg.target;
      if (n >= 4) {
        const idx = n - 4;
        const val = idx < msg.values.length ? msg.values[idx] : 0;
        if (kind === 'z') return resolve.str(val >>> 0) ?? '';
        if (kind === 'o') return resolveObj(val);
        if (kind === 'U') return (val >>> 0).toLocaleString('en-US');
        if (kind === 'u') return String(val >>> 0);
        if (kind === 'I' || kind === 'i' || kind === 'd') return String(val);
        if (kind === 's') return String(val);
      }
      return whole;
    }
    // Unnumbered fallbacks (rare strings)
    if (kind === 'z' || kind === 'o') return name1;
    if (kind === 's') return msg.target || msg.caster;
    if (kind === 'I' || kind === 'i' || kind === 'd' || kind === 'u' || kind === 'U') {
      const val = seqVal < msg.values.length ? msg.values[seqVal++] : 0;
      return kind === 'U' ? (val >>> 0).toLocaleString('en-US') : String(val);
    }
    return whole;
  }).trim();

  if (!text) return null;

  let floater: AbilityMessageFloater | undefined;
  if (id === ABILITY_STRING.damageCaster && (msg.values[0] ?? 0) > 0) {
    floater = { kind: 'outgoing', text: String(msg.values[0]), targetName: msg.target, isSelf: false, amount: msg.values[0] };
  } else if ((id === ABILITY_STRING.damageTarget || id === ABILITY_STRING.damageSelf) && (msg.values[0] ?? 0) > 0) {
    floater = { kind: 'incoming', text: String(msg.values[0]), targetName: msg.target, isSelf: true, amount: msg.values[0] };
  } else if (id === ABILITY_STRING.viralDeflect) {
    floater = { kind: 'miss', text: 'deflect', targetName: msg.target, isSelf: false };
  } else if (id === ABILITY_STRING.rangedDeflect) {
    floater = { kind: 'miss', text: 'miss', targetName: msg.target, isSelf: true };
  }

  return { text, channel: classifyAbilityMessage(msg), floater };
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
