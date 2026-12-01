import { describe, expect, it } from 'vitest';
import { clientPrintf, duelChallengeText, duelLine, parseDuel, KILL_STRING, DUEL_FALLBACK } from '../src/net/duel';
import { duelAnswerRecord, duelRecord } from '../src/net/social';

// ---------------------------------------------------------------- mxo-hd DuelPackets builders, byte for byte
const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
const u32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
const sized = (s: string) => [...u16(s.length + 1), ...[...s].map((c) => c.charCodeAt(0)), 0];
const f32 = (v: number) => [...new Uint8Array(new Float32Array([v]).buffer)];
const handle = (view: number, spawn: number) => (view | (spawn << 16)) >>> 0;
const challenged = (h: number) => new Uint8Array([0x51, ...u32(h)]);
const failed = (reason: number, fromTarget: boolean, h: number, name?: string, wait = 0) => new Uint8Array([0x53, reason, fromTarget ? 1 : 0, ...u32(h), ...u16(name ? 0x0d : 0), ...f32(wait), ...(name ? sized(name) : [])]);
const sent = (h: number, name?: string) => new Uint8Array([0x54, ...u32(h), ...u16(name ? 7 : 0), ...(name ? sized(name) : [])]);
const begin = (h: number) => new Uint8Array([0x55, ...u32(h)]);
const stop = (reason: number, fromTarget: boolean, h: number, name?: string) => new Uint8Array([0x56, reason, fromTarget ? 1 : 0, ...u32(h), ...u16(name ? 9 : 0), ...(name ? sized(name) : [])]);
const broadcast = (reason: number, loser: string, winner: string) => new Uint8Array([0x57, reason, ...u32(0), ...u32(0), ...u16(0x0e), ...u16(0x0e + loser.length + 3), ...sized(loser), ...sized(winner)]);
const aboutTwo = (a: number, b: number, rec: Uint8Array) => new Uint8Array([0x81, 0x9d, ...u32(a), ...u32(b), 0x0c, 0x00, ...u16(rec.length), ...rec]);
/** DuelPackets.BuildKillLine: an 81 67 line with string 0x60000086 and the two names. */
function killLine(killer: string, victim: string) {
  const k = sized(killer);
  return new Uint8Array([0x81, 0x67, ...u16(0x17), ...u16(0x17 + k.length), ...u32(KILL_STRING), 0x00, ...u32(0x1000), ...u32(0), ...u16(0), 0x00, 0x08, ...k, ...sized(victim)]);
}

const names: Record<number, string> = { [handle(0x35, 0x68)]: 'WebScout', [handle(2, 7)]: 'WebRunner' };
const name = (h: number) => names[h];
const str = (id: number) => DUEL_FALLBACK[id];

describe('duel records (DuelPackets)', () => {
  it('parses each record, with and without a carried name', () => {
    expect(parseDuel(challenged(handle(0x35, 0x68)))).toEqual({ kind: 'challenged', challenger: handle(0x35, 0x68) });
    // retail: 53 04 01 35 00 68 00 00 00 00 00 00 00
    expect(parseDuel(new Uint8Array([0x53, 0x04, 0x01, 0x35, 0x00, 0x68, 0x00, 0x00, 0x00, 0, 0, 0, 0]))).toMatchObject({ kind: 'failed', reason: 4, fromTarget: true, opponent: handle(0x35, 0x68), name: null });
    expect(parseDuel(failed(12, false, handle(0x39, 0x2c), 'Far', 45))).toMatchObject({ reason: 12, name: 'Far', wait: 45 });
    expect(parseDuel(sent(handle(0x35, 0x68)))).toEqual({ kind: 'sent', target: handle(0x35, 0x68), name: null });
    expect(parseDuel(begin(7))).toEqual({ kind: 'begin', opponent: 7 });
    // retail, the winner's: 56 01 01 0d 00 07 00 00 00
    expect(parseDuel(new Uint8Array([0x56, 0x01, 0x01, 0x0d, 0x00, 0x07, 0x00, 0x00, 0x00]))).toEqual({ kind: 'stop', reason: 1, fromTarget: true, opponent: handle(0x0d, 7), name: null });
    expect(parseDuel(broadcast(1, 'NlOBEE', 'SteveB'))).toEqual({ kind: 'broadcast', reason: 1, loser: 'NlOBEE', winner: 'SteveB' });
    expect(parseDuel(new Uint8Array([0x55, 1, 2]))).toBeNull();
  });

  it('unwraps 81 9d: the duel result and the PvP kill notice', () => {
    expect(parseDuel(aboutTwo(0, 0, broadcast(2, 'A', 'B')))).toEqual({ kind: 'broadcast', reason: 2, loser: 'A', winner: 'B' });
    // retail (died_in_pvp): the kill line around 81 67 with 0x60000086
    expect(parseDuel(aboutTwo(1, 2, killLine('f1rewa11', 'AfterWhoruNeo')))).toEqual({ kind: 'kill', killer: 'f1rewa11', victim: 'AfterWhoruNeo' });
    expect(parseDuel(aboutTwo(1, 2, new Uint8Array([0x99, 0x00])))).toBeNull();
  });

  it('the client records: challenge, stop, answers', () => {
    expect([...duelRecord(handle(0x35, 0x68))]).toEqual([0x50, 0x35, 0x00, 0x68, 0x00]);
    expect([...duelRecord(0)]).toEqual([0x50, 0, 0, 0, 0]);
    expect([...duelAnswerRecord(handle(0x35, 0x68), true)]).toEqual([0x52, 0x35, 0x00, 0x68, 0x00, 0x01, 0x00]);
    expect([...duelAnswerRecord(handle(0x35, 0x68), false)]).toEqual([0x52, 0x35, 0x00, 0x68, 0x00, 0x00, 0x00]);
    expect([...duelAnswerRecord(5, false, 2)]).toEqual([0x52, 5, 0, 0, 0, 0, 2]);
  });
});

describe('the stock duel lines', () => {
  const line = (b: Uint8Array) => duelLine(parseDuel(b)!, name, str);
  it('printf: in order and positional', () => {
    expect(clientPrintf('%2s has defeated %1s in a dueling challenge!', 'Loser', 'Winner')).toBe('Winner has defeated Loser in a dueling challenge!');
    expect(clientPrintf('You must wait %2I seconds before challenging %1s again.', 'Bob', 45)).toBe('You must wait 45 seconds before challenging Bob again.');
    expect(clientPrintf('%s (Level %I, Discipline: %s) challenges you.\\nOK?', 'A', 12, 'Hacker')).toBe('A (Level 12, Discipline: Hacker) challenges you.\nOK?');
  });
  it('failures pick the text by reason and from-target', () => {
    const scout = handle(0x35, 0x68);
    expect(line(failed(0, true, scout))).toBe('WebScout declined your challenge.');
    expect(line(failed(0, false, scout))).toBe('You cannot duel with WebScout at the moment.');
    expect(line(failed(2, false, scout))).toBe('WebScout is too far away for a duel.');
    expect(line(failed(4, false, scout))).toBe('You cannot duel while on a mission team.');
    expect(line(failed(4, true, scout))).toBe('WebScout cannot accept a challenge while on a mission team.');
    expect(line(failed(6, true, scout))).toBe('WebScout is busy in combat, they cannot duel.');
    expect(line(failed(12, false, 9, 'Nemo', 44.2))).toBe('You must wait 45 seconds before challenging Nemo again.');
    expect(line(failed(99, false, 9))).toBe('You cannot duel with Someone at the moment.');
  });
  it('sent, begin, stop, broadcast and the kill notice', () => {
    const scout = handle(0x35, 0x68);
    expect(line(sent(scout))).toBe('You have challenged WebScout to a duel!');
    expect(line(begin(scout))).toBe('You are now in a duel to the death with WebScout.');
    expect(line(stop(1, true, scout))).toBe('You have defeated WebScout!  The duel is now over.');
    expect(line(stop(1, false, scout))).toBe('WebScout has defeated you!  The duel is now over.');
    expect(line(stop(2, false, scout))).toBe('You have surrendered to WebScout.  The duel is now over.');
    expect(line(stop(2, true, 1, 'Gone'))).toBe('Gone has surrendered to you.  The duel is now over.');
    expect(line(stop(5, false, scout))).toBe('You are too far apart to continue your duel.');
    expect(line(broadcast(1, 'NlOBEE', 'SteveB'))).toBe('SteveB has defeated NlOBEE in a dueling challenge!');
    expect(line(broadcast(2, 'NlOBEE', 'SteveB'))).toBe('NlOBEE has surrendered to SteveB in a dueling challenge.');
    expect(line(aboutTwo(1, 2, killLine('Killer', 'Victim')))).toBe('Victim was just killed by Killer.');
    expect(duelLine({ kind: 'challenged', challenger: 1 }, name, str)).toBeNull();
  });
  it('the challenge dialog text', () => {
    expect(duelChallengeText(str, 'WebScout', 10, 'Hacker')).toBe('WebScout (Level 10, Discipline: Hacker) challenges you to a duel.\nDo you accept?');
    expect(duelChallengeText(() => undefined, 'X', undefined, undefined)).toBe('X (Level ?, Discipline: Unknown) challenges you to a duel.\nDo you accept?');
  });
});
