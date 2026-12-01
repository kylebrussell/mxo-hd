/**
 * Duels and PvP notices from the server (mxo-hd hds/world/ServerPackets/DuelPackets.cs, docs/PVP.md "Duels"). The
 * client's own records are in ./social.ts (50 challenge, 52 answer). Every line here is the stock client's own string
 * (stringtable_client, ID_DUEL_*), picked as client.dll's tables pick them (reason and from-target).
 *
 *   51 <challenger handle>                                           a challenge: Yes/No for 15 s, then it declines
 *   53 <reason u8> <from-target u8> <opponent> <name off u16> <wait f32> [sized name]   a challenge failed
 *   54 <target> <name off u16> [sized name]                          "You have challenged %s to a duel!"
 *   55 <opponent>                                                    "You are now in a duel to the death with %s."
 *   56 <reason u8> <from-target u8> <opponent> <name off u16> [sized name]   the duel ended
 *   57 <reason u8> <loser> <winner> <loser name off u16> <winner name off u16> <names>   the result, for everyone near
 *   81 9d <first> <second> 0c 00 <length u16> <record>                a record about two objects (57, or the 81 67 kill line)
 *
 * A handle is `<view u16> <spawn u8> 00`; strings are a u16 offset from the record's start to `<length u16> text 0`.
 */

export type DuelEvent =
  | { kind: 'challenged'; challenger: number }
  | { kind: 'failed'; reason: number; fromTarget: boolean; opponent: number; name: string | null; wait: number }
  | { kind: 'sent'; target: number; name: string | null }
  | { kind: 'begin'; opponent: number }
  | { kind: 'stop'; reason: number; fromTarget: boolean; opponent: number; name: string | null }
  | { kind: 'broadcast'; reason: number; loser: string; winner: string }
  | { kind: 'kill'; killer: string; victim: string };

/** The duel challenge dialog's time to answer (ChallengeMaxConsiderTime): then the client declines on its own. */
export const DUEL_CONSIDER_MS = 15000;

const dv = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
function sized(b: Uint8Array, off: number): string | null {
  if (!off || off + 2 > b.length) return null;
  const n = b[off] | (b[off + 1] << 8);
  if (n < 1 || off + 2 + n > b.length) return null;
  let s = '';
  for (let i = 0; i < n - 1; i++) s += String.fromCharCode(b[off + 2 + i]);
  return s;
}

/** One duel record (or 81 9d around one), or null. */
export function parseDuel(b: Uint8Array): DuelEvent | null {
  if (!b.length) return null;
  const v = dv(b);
  switch (b[0]) {
    case 0x51: return b.length >= 5 ? { kind: 'challenged', challenger: v.getUint32(1, true) } : null;
    case 0x53: return b.length >= 13 ? { kind: 'failed', reason: b[1], fromTarget: !!b[2], opponent: v.getUint32(3, true), name: sized(b, v.getUint16(7, true)), wait: v.getFloat32(9, true) } : null;
    case 0x54: return b.length >= 7 ? { kind: 'sent', target: v.getUint32(1, true), name: sized(b, v.getUint16(5, true)) } : null;
    case 0x55: return b.length >= 5 ? { kind: 'begin', opponent: v.getUint32(1, true) } : null;
    case 0x56: return b.length >= 9 ? { kind: 'stop', reason: b[1], fromTarget: !!b[2], opponent: v.getUint32(3, true), name: sized(b, v.getUint16(7, true)) } : null;
    case 0x57: return b.length >= 14 ? { kind: 'broadcast', reason: b[1], loser: sized(b, v.getUint16(10, true)) ?? '', winner: sized(b, v.getUint16(12, true)) ?? '' } : null;
  }
  if (b[0] === 0x81 && b[1] === 0x9d && b.length >= 14) {
    const len = v.getUint16(12, true);
    const inner = b.subarray(14, 14 + len);
    if (inner.length !== len) return null;
    if (inner[0] === 0x57) return parseDuel(inner);
    // The kill notice: an 81 67 line `<name1 off u16> <name2 off u16> <string u32> …` with ID_DEATH_SPAM and the names.
    if (inner.length >= 10 && inner[0] === 0x81 && inner[1] === 0x67) {
      const iv = dv(inner);
      if (iv.getUint32(6, true) === KILL_STRING) {
        const killer = sized(inner, iv.getUint16(2, true)), victim = sized(inner, iv.getUint16(4, true));
        if (killer !== null && victim !== null) return { kind: 'kill', killer, victim };
      }
    }
  }
  return null;
}

/** ID_DEATH_SPAM "%3s was just killed by %2s." (the kill notice inside 81 9d). */
export const KILL_STRING = 0x60000086;
export const DUEL_STRINGS = {
  challengeCaption: 0x3a00008f, challengeText: 0x3a000090, begin: 0x3a000091, sent: 0x3a0000b4,
  broadcastDefeated: 0x3a00009a, broadcastSurrendered: 0x3a00009b,
} as const;

/** 53 reason → [string when from-target is 0, string when 1] (client table 0x6223682c, the ID_DUEL_FAILED_* names). */
export const DUEL_FAILED: Record<number, [number, number]> = {
  0: [0x3a000085, 0x3a000086], // UNKNOWN / DECLINED
  1: [0x3a000087, 0x3a000087], // UNAVAILABLE
  2: [0x3a000088, 0x3a000088], // TOO_SEPERATED
  3: [0x3a000089, 0x3a000089], // NONPLAYER
  4: [0x3a00008a, 0x3a00008b], // ONTEAM / TARGET_ONTEAM
  5: [0x0200013d, 0x0200013d], // ONTEAM_AUTOREJECT (told to the target)
  6: [0x3a0000a4, 0x3a0000a5], // INCOMBAT / TARGET_INCOMBAT
  7: [0x3a00008c, 0x3a00008d], // ALREADY_DUELING / TARGET_ALREADY_DUELING
  8: [0x3a0000ae, 0x3a0000af], // CHALLENGING_OTHER / TARGET_CHALLENGING_OTHER
  9: [0x3a00008e, 0x3a0000ad], // CONSIDERING_OTHER / TARGET_CONSIDERING_OTHER
  10: [0x3a0000b0, 0x3a0000b0], // CHALLENGING_SAME
  11: [0x3a0000b1, 0x3a0000b1], // ALREADY_DUELING_SAME
  12: [0x3a0000b3, 0x3a0000b3], // MUSTWAIT "%2I seconds … %1s"
  13: [0x3a000099, 0x3a000099], // DISABLED
};
/** 56 reason → [the receiver's own doing (from-target 0), the opponent's (1)] (the ID_DUEL_STOP_* names). */
export const DUEL_STOP: Record<number, [number, number]> = {
  0: [0x3a000092, 0x3a000092], // UNKNOWN
  1: [0x3a00009c, 0x3a00009d], // DEFEATED "%s has defeated you!" / TARGET_DEFEATED "You have defeated %s!"
  2: [0x3a00009e, 0x3a00009f], // SURRENDERED / TARGET_SURRENDERED
  3: [0x3a000093, 0x3a000094], // DEATH / TARGET_DEATH
  4: [0x3a000095, 0x3a000096], // UNAVAILABLE / TARGET_UNAVAILABLE
  5: [0x3a000097, 0x3a000097], // TOO_SEPERATED
};

/** The install's English text, for when it isn't open (tests, the CSS HUD without an install). */
export const DUEL_FALLBACK: Record<number, string> = {
  0x3a000085: 'You cannot duel with %s at the moment.', 0x3a000086: '%s declined your challenge.',
  0x3a000087: '%s is not available to accept the change.', 0x3a000088: '%s is too far away for a duel.',
  0x3a000089: '%s is not a player, you cannot duel them.', 0x3a00008a: 'You cannot duel while on a mission team.',
  0x3a00008b: '%s cannot accept a challenge while on a mission team.', 0x0200013d: '%s challenged you to a duel, but you cannot duel while on a mission team.',
  0x3a0000a4: 'You cannot begin a duel while in combat.', 0x3a0000a5: '%s is busy in combat, they cannot duel.',
  0x3a00008c: 'You cannot challenge %s.  You are already dueling someone else!', 0x3a00008d: 'You cannot challenge %s.  They are already dueling someone else!',
  0x3a0000ae: 'You must wait for a reply from your previous duel before challenging %s.', 0x3a0000af: '%s is challenging someone else to a duel.',
  0x3a00008e: 'You must reply to your current duel challenge before challenging %s.', 0x3a0000ad: '%s is considering a duel challenge from someone else.',
  0x3a0000b0: 'You have already challenged %s to a duel.', 0x3a0000b1: 'You are currently in a duel %s.',
  0x3a0000b3: 'You must wait %2I seconds before challenging %1s again.', 0x3a000099: 'Dueling has been disabled in sector of the Matrix.',
  0x3a000092: 'Duel has been stopped for an unknown reason.', 0x3a00009c: '%s has defeated you!  The duel is now over.',
  0x3a00009d: 'You have defeated %s!  The duel is now over.', 0x3a00009e: 'You have surrendered to %s.  The duel is now over.',
  0x3a00009f: '%s has surrendered to you.  The duel is now over.', 0x3a000093: 'The duel has been stopped because you have been killed by an external entity.',
  0x3a000094: 'The duel has been stopped because your target has been killed by an external entity.',
  0x3a000095: 'Your duel has been stopped because your RSI could not be found in the matrix.',
  0x3a000096: "The duel has been stopped because your target's RSI could not be found in the matrix.",
  0x3a000097: 'You are too far apart to continue your duel.',
  0x3a00008f: 'Dueling Challenge', 0x3a000090: '%s (Level %I, Discipline: %s) challenges you to a duel.\nDo you accept?',
  0x3a000091: 'You are now in a duel to the death with %s.', 0x3a0000b4: 'You have challenged %s to a duel!',
  0x3a00009a: '%2s has defeated %1s in a dueling challenge!', 0x3a00009b: '%1s has surrendered to %2s in a dueling challenge.',
  0x60000086: '%3s was just killed by %2s.',
};

/**
 * The client's printf: %s %I %i %U %u %d %z in order, or positional (%1s, %2I …). `\n` in the string table is a
 * line break.
 */
export function clientPrintf(t: string, ...args: (string | number)[]): string {
  let i = 0;
  return t.replace(/\\n/g, '\n').replace(/%(\d)?([sSIiUuDdz])/g, (_m, pos: string | undefined) => String(args[pos ? Number(pos) - 1 : i++] ?? ''));
}

/**
 * The chat line for a duel event (null for the challenge itself, which is a dialog). `name(handle)` names a handle the
 * receiver has a view of; the record's own name is used when it carries one.
 */
export function duelLine(e: DuelEvent, name: (handle: number) => string | undefined, str: (id: number) => string | undefined): string | null {
  const s = (id: number) => str(id) ?? DUEL_FALLBACK[id] ?? `[client string 0x${id.toString(16)}]`;
  const who = (h: number, n: string | null) => n || name(h) || 'Someone';
  switch (e.kind) {
    case 'challenged': return null;
    case 'failed': {
      const ids = DUEL_FAILED[e.reason] ?? DUEL_FAILED[0];
      const n = who(e.opponent, e.name);
      return e.reason === 12 ? clientPrintf(s(ids[0]), n, Math.ceil(e.wait)) : clientPrintf(s(ids[e.fromTarget ? 1 : 0]), n);
    }
    case 'sent': return clientPrintf(s(DUEL_STRINGS.sent), who(e.target, e.name));
    case 'begin': return clientPrintf(s(DUEL_STRINGS.begin), who(e.opponent, null));
    case 'stop': { const ids = DUEL_STOP[e.reason] ?? DUEL_STOP[0]; return clientPrintf(s(ids[e.fromTarget ? 1 : 0]), who(e.opponent, e.name)); }
    case 'broadcast': return clientPrintf(s(e.reason === 2 ? DUEL_STRINGS.broadcastSurrendered : DUEL_STRINGS.broadcastDefeated), e.loser, e.winner);
    case 'kill': return clientPrintf(s(KILL_STRING), '', e.killer, e.victim);
  }
}

/** The challenge dialog's text: the challenger's name, level and discipline. */
export function duelChallengeText(str: (id: number) => string | undefined, name: string, level: number | undefined, discipline: string | undefined): string {
  return clientPrintf(str(DUEL_STRINGS.challengeText) ?? DUEL_FALLBACK[DUEL_STRINGS.challengeText], name, level ?? '?', discipline || 'Unknown');
}
