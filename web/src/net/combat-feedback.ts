/**
 * Stock `client.dll` chat feedback formatters for ability refusals (`80 ba`), Information changes (`80 e7`),
 * and Experience gains (`80 e6`). Every string id and jump-table entry comes directly from 7.6005 `client.dll`:
 *   - `80 ba` ability refusal: dispatcher `0x621e52dc` (`error - 2`), 36-entry jump table `0x621e5698` (errors 2..37)
 *   - `80 e6` experience gain: handler `0x621e58f0`, 32-entry jump table `0x621e5b04`, format `0x8000002b`
 *   - `80 e7` info delta:      handler `0x621e5b90`, 32-entry jump table `0x621e5e1c`, format `0x8000002c`
 */

export type StringLookup = (id: number) => string | undefined;

// ---------------------------------------------------------------- 80 e7 Information delta & 80 e6 Experience gain

const REWARD_STRING = {
  gained: 0x80000029,
  lost: 0x8000002a,
  expFormat: 0x8000002b,
  infoFormat: 0x8000002c,
  unknown: 0x80000019,
} as const;

const REWARD_FALLBACKS: Record<number, string> = {
  0x80000029: 'gained',
  0x8000002a: 'lost',
  0x8000002b: 'You gained %U experience %s.',
  0x8000002c: 'You %s %U information %s.',
  0x80000019: 'from an unknown source',
  0x8000001a: 'from fighting',
  0x8000001b: 'from completing a mission',
  0x80000032: 'from completing a mission goal',
  0x8000001c: 'from searching a container',
  0x8000001d: 'from buying an item',
  0x8000001e: 'from selling an item',
  0x8000001f: 'from selling an item',
  0x80000020: 'from buying an item',
  0x2e000085: 'to your faction bank',
  0x2e000086: 'from your faction bank',
  0x2e000083: 'to your crew bank',
  0x2e000084: 'from your crew bank',
  0x80000023: 'from a trade session',
  0x80000024: 'from hacking a construct',
  0x80000025: 'from recycling an item',
  0x80000026: 'from an admin',
  0x80000027: 'from leveling up a skill',
  0x80000028: 'from compiling an item',
  0x80000013: 'from tagging an access node',
  0x5e0000a3: 'from tapping data nodes',
  0x5e00009d: 'from writing a code',
  0x5e0000a4: 'from decompiling an item',
  0x26000016: 'from searching a body',
  0xc60020a8: 'from an item',
  0x760002c8: 'from trading with a collector',
  0x80000084: 'from tagging a hardline',
  0xc6002462: 'from an email',
  0xdc000076: 'from picking a lock',
  0xdc000077: 'from hacking a computer',
  0xdc000079: 'from disabling a security system',
};

/** `80 e7` reason -> stringtable_client suffix id (`client.dll 0x621e5e1c`). `null` means silent (prints nothing). */
export const INFO_DELTA_REASONS: readonly (number | null)[] = [
  0x80000019, // 0x00 unknown
  0x8000001a, // 0x01 fighting
  0x8000001b, // 0x02 completing a mission
  0x80000032, // 0x03 completing a mission goal
  0x8000001c, // 0x04 searching a container
  0x8000001d, // 0x05 buying an item
  0x8000001e, // 0x06 selling an item
  0x8000001f, // 0x07 selling an item (vendor sell)
  0x80000020, // 0x08 buying an item (vendor buy)
  0x2e000085, // 0x09 to your faction bank
  0x2e000086, // 0x0a from your faction bank
  0x2e000083, // 0x0b to your crew bank
  0x2e000084, // 0x0c from your crew bank
  0x80000023, // 0x0d trade session
  0x80000024, // 0x0e hacking a construct
  0x80000025, // 0x0f recycling an item
  0x80000026, // 0x10 admin
  0x80000027, // 0x11 leveling up a skill
  0x80000028, // 0x12 compiling an item
  0x80000013, // 0x13 tagging an access node
  0x5e0000a3, // 0x14 tapping data nodes
  0x5e00009d, // 0x15 writing a code
  null,       // 0x16 silent (client.dll 0x621e5e11)
  0x26000016, // 0x17 searching a body (corpse Take All)
  0xc60020a8, // 0x18 from an item
  0x760002c8, // 0x19 trading with a collector
  null,       // 0x1a silent (client.dll 0x621e5e11)
  0x80000084, // 0x1b tagging a hardline
  0xc6002462, // 0x1c from an email
  0xdc000076, // 0x1d picking a lock
  0xdc000077, // 0x1e hacking a computer
  0xdc000079, // 0x1f disabling a security system
];

/** `80 e6` reason -> stringtable_client suffix id (`client.dll 0x621e5b04`). `null` means silent (prints nothing). */
export const EXP_GAIN_REASONS: readonly (number | null)[] = [
  0x80000019, // 0x00 unknown
  0x8000001a, // 0x01 fighting
  0x8000001b, // 0x02 completing a mission
  0x80000032, // 0x03 completing a mission goal
  0x8000001c, // 0x04 searching a container
  0x8000001d, // 0x05 buying an item
  0x8000001e, // 0x06 selling an item
  0x8000001f, // 0x07 selling an item
  0x80000020, // 0x08 buying an item
  0x2e000085, // 0x09 to your faction bank
  0x2e000086, // 0x0a from your faction bank
  0x2e000083, // 0x0b to your crew bank
  0x2e000084, // 0x0c from your crew bank
  0x80000023, // 0x0d trade session
  0x80000024, // 0x0e hacking a construct
  0x80000025, // 0x0f recycling an item
  0x80000026, // 0x10 admin
  0x80000027, // 0x11 leveling up a skill
  0x80000028, // 0x12 compiling an item
  0x80000013, // 0x13 tagging an access node
  0x5e0000a3, // 0x14 tapping data nodes
  0x5e00009d, // 0x15 writing a code
  0x5e0000a4, // 0x16 decompiling an item
  null,       // 0x17 silent (client.dll 0x621e5afa)
  0xc60020a8, // 0x18 from an item
  null,       // 0x19 silent (client.dll 0x621e5afa)
  null,       // 0x1a silent (client.dll 0x621e5afa)
  0x80000084, // 0x1b tagging a hardline
  null,       // 0x1c silent (client.dll 0x621e5afa)
  0xdc000076, // 0x1d picking a lock
  0xdc000077, // 0x1e hacking a computer
  0xdc000079, // 0x1f disabling a security system
];

const lookup = (id: number, str?: StringLookup, table: Record<number, string> = REWARD_FALLBACKS) =>
  str?.(id) ?? table[id] ?? '';

/**
 * Formats an `80 e7` Information change in the stock client's words (`client.dll 0x621e5b90`):
 * `"You gained 15,860 information from searching a body."` Returns `null` when `delta === 0` or the reason is silent.
 */
export function formatInfoDelta(delta: number, reason: number, str?: StringLookup): string | null {
  if (!delta) return null;
  const suffixId = reason >= 0 && reason < INFO_DELTA_REASONS.length ? INFO_DELTA_REASONS[reason] : REWARD_STRING.unknown;
  if (suffixId === null) return null;
  const tpl = lookup(REWARD_STRING.infoFormat, str);
  const verb = lookup(delta > 0 ? REWARD_STRING.gained : REWARD_STRING.lost, str);
  const amount = Math.abs(delta).toLocaleString('en-US');
  const suffix = lookup(suffixId, str);
  let sIdx = 0;
  return tpl.replace(/%([sUId])/g, (m, k: string) => {
    if (k === 'U') return amount;
    if (k === 'I' || k === 'd') return String(Math.abs(delta));
    if (k === 's') return sIdx++ === 0 ? verb : suffix;
    return m;
  });
}

/**
 * Formats an `80 e6` Experience gain in the stock client's words (`client.dll 0x621e58f0`):
 * `"You gained 391 experience from fighting."` Returns `null` when `gain <= 0` or the reason is silent.
 */
export function formatExpGain(gain: number, reason: number, str?: StringLookup): string | null {
  if (gain <= 0) return null;
  const suffixId = reason >= 0 && reason < EXP_GAIN_REASONS.length ? EXP_GAIN_REASONS[reason] : REWARD_STRING.unknown;
  if (suffixId === null) return null;
  const tpl = lookup(REWARD_STRING.expFormat, str);
  const amount = gain.toLocaleString('en-US');
  const suffix = lookup(suffixId, str);
  return tpl.replace(/%([sUId])/g, (m, k: string) => {
    if (k === 'U') return amount;
    if (k === 'I' || k === 'd') return String(gain);
    if (k === 's') return suffix;
    return m;
  });
}

// ---------------------------------------------------------------- 80 ba Ability refusal

/**
 * `80 ba` error id -> `stringtable_client` id (`client.dll 0x621e52dc`, jump table `0x621e5698`, `error = case + 2`).
 * Errors 10 (`NoClientMessage`) and 19 are explicitly silent in the stock client.
 */
export const REFUSAL_STRING_IDS: Record<number, number | null> = {
  2: 0x76000254,  // You must be standing to use this ability.
  3: 0x76000259,  // Attempt to use an unknown ability?
  4: 0x76000265,  // This ability has been disabled due to virus.
  5: 0x76000255,  // You must wait %1I more seconds to use %2o again.
  6: 0x7a0002cf,  // You cannot activate %o while using this tactic.
  7: 0x80000081,  // You do not have this ability loaded.
  8: 0x7a00017d,  // You cannot perform this ability because your queue is full.
  9: 0x7a000214,  // You cannot see your target.
  10: null,       // NoClientMessage: silent (script supplies the message)
  11: 0x600000f1, // You cannot use this ability while moving.
  12: 0x7a00029c, // You cannot use this ability while within your target's sight.
  13: 0x7a0002ba, // You are not in the correct combat style to use this ability.
  14: 0x76000264, // This ability requires the Program Launcher to be equipped.
  15: 0x7a000147, // %1o needs %2z in order to be performed.
  16: 0xc60027cf, // This item must be equipped to be activated.
  17: 0x24000063, // Could not perform %o.  You need %I more Inner Strength.
  18: 0x7a000147, // %1o needs %2z in order to be performed.
  19: null,       // silent in stock client.dll
  20: 0x7600025a, // %1o is usable in combat only.
  21: 0x7600025b, // %1o cannot be used during combat.
  22: 0x7a0001d8, // Your target needs to be (%s) in order for you to use %2o on them.
  23: 0x7a00024b, // You must be (%s) in order for you to use %2o.
  24: 0x76000256, // Target is not valid.
  25: 0x76000260, // Invalid inventory slot.
  26: 0x76000261, // Ground target is not valid.
  27: 0x76000262, // Can't reach the selected target.
  28: 0x7600025c, // Target is not a friend.
  29: 0x7a000149, // Target is not a dead friend.
  30: 0x7a000148, // Target is not a dead enemy.
  31: 0x7600025d, // Target is not an enemy.
  32: 0x7600025e, // Target is not a group member.
  33: 0x7600025f, // Target is not an object.
  34: 0x7a00014b, // Target is not in range of this ability.
  35: 0x7a0001e4, // Target is not a friendly simulacra.
  36: 0x7a0001e1, // Target is not an enemy simulacra.
  37: 0x7a00028a, // You cannot use this ability while disarmed.
};

const REFUSAL_FALLBACKS: Record<number, string> = {
  0x76000254: 'You must be standing to use this ability.',
  0x76000259: 'Attempt to use an unknown ability?',
  0x76000265: 'This ability has been disabled due to virus.',
  0x76000255: 'You must wait %1I more seconds to use %2o again.',
  0x7a0002cf: 'You cannot activate %o while using this tactic.',
  0x80000081: 'You do not have this ability loaded.',
  0x7a00017d: 'You cannot perform this ability because your queue is full.',
  0x7a000214: 'You cannot see your target.',
  0x600000f1: 'You cannot use this ability while moving.',
  0x7a00029c: "You cannot use this ability while within your target's sight.",
  0x7a0002ba: 'You are not in the correct combat style to use this ability.',
  0x76000264: 'This ability requires the Program Launcher to be equipped.',
  0x7a000147: '%1o needs %2z in order to be performed.',
  0xc60027cf: 'This item must be equipped to be activated.',
  0x24000063: 'Could not perform %o.  You need %I more Inner Strength.',
  0x7600025a: '%1o is usable in combat only.',
  0x7600025b: '%1o cannot be used during combat.',
  0x7a0001d8: 'Your target needs to be (%s) in order for you to use %2o on them.',
  0x7a00024b: 'You must be (%s) in order for you to use %2o.',
  0x76000256: 'Target is not valid.',
  0x76000260: 'Invalid inventory slot.',
  0x76000261: 'Ground target is not valid.',
  0x76000262: "Can't reach the selected target.",
  0x7600025c: 'Target is not a friend.',
  0x7a000149: 'Target is not a dead friend.',
  0x7a000148: 'Target is not a dead enemy.',
  0x7600025d: 'Target is not an enemy.',
  0x7600025e: 'Target is not a group member.',
  0x7600025f: 'Target is not an object.',
  0x7a00014b: 'Target is not in range of this ability.',
  0x7a0001e4: 'Target is not a friendly simulacra.',
  0x7a0001e1: 'Target is not an enemy simulacra.',
  0x7a00028a: 'You cannot use this ability while disarmed.',
};

export interface AbilityRefusalInput {
  abilityName: string;
  error: number;
  isDeficit?: number;
  /** Remaining cooldown seconds for ReuseWait (error 5), if known from `80 bd`. */
  cooldownSeconds?: number;
  /** Optional required state label for errors 22/23 or required item label for errors 15/18. */
  requirement?: string;
}

/**
 * Formats an `80 ba` ability refusal in the stock client's words (`client.dll 0x621e52dc`).
 * Returns `null` for silent codes (`10` = `NoClientMessage`, `19`).
 */
export function formatAbilityRefusal(input: AbilityRefusalInput, str?: StringLookup): string | null {
  if (!(input.error in REFUSAL_STRING_IDS)) {
    return `${input.abilityName}: refused (error ${input.error}).`;
  }
  const sid = REFUSAL_STRING_IDS[input.error];
  if (sid === null) return null;
  const tpl = lookup(sid, str, REFUSAL_FALLBACKS);
  const num = input.error === 5
    ? Math.max(1, Math.ceil(input.cooldownSeconds ?? input.isDeficit ?? 1))
    : Math.max(0, input.isDeficit ?? 0);
  const req = input.requirement ?? (input.error === 15 || input.error === 18 ? 'the required item' : 'in the required state');
  return tpl.replace(/%(\d+)?([a-zA-Z])/g, (whole, _n: string | undefined, kind: string) => {
    if (kind === 'o') return input.abilityName;
    if (kind === 'I' || kind === 'i' || kind === 'd' || kind === 'u') return String(num);
    if (kind === 's' || kind === 'z') return req;
    return whole;
  });
}
