import { describe, expect, it } from 'vitest';
import * as C from '../src/net/combat';
import { hex, unhex } from '../src/net/protocol';
import { parseViewList } from '../src/net/views';

// Byte strings below are protocol layouts quoted in mxo-hd's sources and docs (retail examples) or produced by the
// disposable test server; no game data.

describe('client combat records', () => {
  it('encodes target, close combat, tactic, withdraw, stance and selections', () => {
    expect(hex(C.encodeTarget(0x0f, 0x51))).toBe('81510f005100');
    expect(hex(C.encodeCloseCombat(C.handleOf(0x2f, 0x22)))).toBe('402f002200016b');
    expect(hex(C.encodeCloseCombat(0x00f20006, { forcedInterlock: 0, weaponSlot: 0x04 }))).toBe('400600f2000004');
    expect(hex(C.encodeRangedAttack(0x00f20006))).toBe('410600f200');
    expect(hex(C.encodeTactic(C.Tactic.Power))).toBe('42010000000000');
    expect(hex(C.encodeTactic(C.Tactic.Speed, { type: C.TacticType.Energized }))).toBe('42000000000100');
    expect(hex(C.encodeLeaveCombat())).toBe('4401');
    expect(hex(C.encodeCombatStance(true))).toBe('3d01');
    expect(hex(C.encodeCombatSelection({ ability: 0x85 }))).toBe('3e6b8500000000' + '00');
    expect(hex(C.encodeFreeAttackSelection({ slot: 0x04 }))).toBe('3f040010000000');
    expect(C.splitHandle(0x0022002f)).toEqual({ view: 0x2f, spawn: 0x22 });
  });

  it('encodes the full 43-byte ability use like the native request', () => {
    const native = '80b94d0002000100000000000000000000000000000000000000000000000000000000006b6b0000000000';
    const rec = C.encodeAbilityUse({ ability: 0x4d, target: C.handleOf(2, 1) });
    expect(rec.length).toBe(43);
    expect(hex(rec)).toBe(native);
    expect(C.decodeAbilityUse(unhex(native))).toMatchObject({ ability: 77, target: 0x10002, targetInventorySlot: 0x6b, toolSlot: 0x6b, fromPill: 0 });
    expect(C.decodeAbilityUse(unhex('80b9c6000f00'))).toBeNull();
  });
});

describe('server combat RPCs', () => {
  it('decodes the close-combat echo, forced combat and target lock', () => {
    expect(C.decodeCombatRpc(unhex('402f002200006b'))).toEqual({ op: 'closeCombatEcho', target: 0x0022002f, forcedInterlock: 0, weaponSlot: 0x6b });
    expect(C.decodeCombatRpc(unhex('4e01'))).toEqual({ op: 'forcedCombat', value: 1 });
    expect(C.decodeCombatRpc(unhex('462f00220001'))).toEqual({ op: 'targetLock', target: 0x0022002f, locked: true });
    expect(C.decodeCombatRpc(unhex('462f00220000'))).toMatchObject({ locked: false });
    expect(() => C.decodeCombatRpc(unhex('462f002200'))).toThrow(C.CombatDecodeError);
    expect(C.decodeCombatRpc(unhex('06'))).toBeNull();
  });

  it('decodes RPC 47 (round state) as the test server sent it, and round-trips', () => {
    // From the live fight: kind 6 (next move changed) after Cheap Shot: the next move carries ability 0xc6.
    const rec = unhex('470000010104530000000080180024002c002d001a0006000000010000010101050300c600008027001c002e001e00');
    const d = C.decodeCombatRpc(rec);
    if (!d || d.op !== 'roundState') throw new Error('not 47');
    expect(d.kind).toBe(C.RoundKind.NextMoveChanged);
    expect(d.move).toMatchObject({ tactic: C.Tactic.Power, seq: 4, attackRoll: 0x53, ability: 0, defenseRoll: 0x18 });
    expect(d.next).toMatchObject({ flag: 1, tactic: C.Tactic.Power, seq: 5, attackRoll: 3, ability: 198 });
    expect(hex(C.encodeRoundState(d.kind, d.move, d.next))).toBe(hex(rec));
    const start = C.encodeRoundState(C.RoundKind.Start, C.move({ tactic: C.Tactic.Speed, flag: 3, seq: 1 }), null);
    expect(C.decodeCombatRpc(start)).toMatchObject({ kind: 4, next: null, move: { flag: 3, ability: null } });
  });

  it('decodes RPC 45 (round result) with damage, absorption and result flags', () => {
    const v: C.RoundResultRpc = {
      round: 7, nextRound: 8, won: 1, pad0: 0,
      player: C.move({ tactic: C.Tactic.Power, seq: 10, attackRoll: 85, defenseRoll: 48 }),
      opponentPad: 0, opponent: C.move({ tactic: C.Tactic.Power, seq: 16, attackRoll: 94, defenseRoll: 82 }),
      pad1: unhex('0000000001'), target: 0x0009000b, target2: 0x0009000b, pad2: 0,
      result: C.RoundResult.ONE_HIT | C.RoundResult.FINISHING_MOVE, combatResult: -3,
      damageToPlayer: 0, playerAbsorbed: 0, damageToTarget: 31, targetAbsorbed: -14, simMs: 123456, tail: new Uint8Array(8),
    };
    const rec = C.encodeRoundResult(v);
    expect(rec.length).toBe(89);
    const d = C.decodeCombatRpc(rec);
    expect(d).toMatchObject({ op: 'roundResult', round: 7, won: 1, result: 0x41, damageToTarget: 31, targetAbsorbed: -14, combatResult: -3, simMs: 123456 });
    expect(hex(C.encodeRoundResult(d as C.RoundResultRpc))).toBe(hex(rec));
  });

  it('decodes cast bar, refusal, modifier, timers, combat log and loot window', () => {
    const cast = new Uint8Array([0x80, 0xac, 0xc6, 0x00, ...new Uint8Array(10), ...new Uint8Array(new Float32Array([2.5]).buffer)]);
    expect(C.decodeCombatRpc(cast)).toMatchObject({ op: 'castBar', ability: 198, seconds: 2.5 });
    expect(C.decodeCombatRpc(unhex('80ba' + '29010000' + '6b' + '0d000000' + '05000000' + '04000000')))
      .toEqual({ op: 'abilityRefused', ability: 297, toolSlot: 0x6b, error: C.RefusalCode.WRONG_STYLE, innerStrengthDeficit: 5, statesNotMet: 4 });
    expect(C.decodeCombatRpc(unhex('80bc15002b0100f90300005204f6ffffff0000000000')))
      .toMatchObject({ op: 'modifier', kind: 0x15, record: 299, ability: 1017, stat: 1106, value: -10, off: false, seconds: 0 });
    expect(C.decodeCombatRpc(unhex('80bd01c60004' + '0000a041' + '01'))).toEqual({ op: 'timer', timerType: 1, id: 198, sub: 4, seconds: 20, start: true });
    expect(C.decodeCombatRpc(unhex('80bd05ee030000000000' + '01'))).toMatchObject({ timerType: 5, id: 1006, start: true });
    // Retail tutorial: the player hits "Alex" for 19 with the Redpill Special (CombatPackets.BuildCombatLog).
    const log = C.decodeCombatRpc(unhex('8168 2400 1d00 03000000 1300 f9ff 4700 2d00 00000000 01 050a0000 0000 0500 416c657800 0700 6d786f656d7500'));
    expect(log).toMatchObject({ op: 'combatLog', result: 3, damage: 19, modifier: -7, attackRoll: 0x47, defenseRoll: 0x2d, attackerIsYou: true,
      weaponGoid: 0xa05, attackerTactic: C.Tactic.Speed, defenderName: 'Alex', attackerName: 'mxoemu' });
    expect(C.decodeCombatRpc(unhex('81190000000010002e090000000000000000'))).toMatchObject({ op: 'lootWindow', info: 2350 });
  });
});

describe('combat view', () => {
  const entry = (over: Partial<C.RoundEntry> = {}): C.RoundEntry => ({
    firstSlot: 1, secondSlot: 2, firstApproachMs: 300, secondApproachMs: 300, firstOffset: [-70, 0, 0], secondOffset: [70, 0, 0],
    firstFacing: 0, secondFacing: 0, sequence: 1, startMs: 201, secondDelayMs: 0, firstDurationMs: 3299, secondDurationMs: 3299, flags: 3,
    firstTransition: { id: 21012, rid: C.COMBAT_MASTER_RID }, secondTransition: { id: 21013, rid: C.COMBAT_MASTER_RID },
    animation: { id: 9062, rid: C.COMBAT_MASTER_RID }, firstRecovery: { id: 0, rid: 0 }, secondRecovery: { id: 0, rid: 0 },
    resultData: new Uint8Array(36).fill(7), ...over,
  });

  it('round-trips a 121-byte entry with the layout of CombatRoundEntry', () => {
    const b = C.encodeRoundEntry(entry());
    expect(b.length).toBe(C.ROUND_ENTRY_SIZE);
    expect(b[44]).toBe(3);
    expect(new DataView(b.buffer).getUint32(61, true)).toBe(9062);
    expect(new DataView(b.buffer).getUint32(65, true)).toBe(C.COMBAT_MASTER_RID);
    expect(C.decodeRoundEntry(b)).toEqual(entry());
  });

  const centre: [number, number, number] = [24350, 495, -1498];
  const record = (over: Partial<C.RoundRecord> = {}): C.RoundRecord => ({ centre, counter: 2, changeMask: 0, removedSlots: [], fighters: [], entries: [entry({ sequence: 2 })], ...over });

  it('reads combat view updates through views.ts with the parts reader', () => {
    const final = C.encodeRoundRecord(record({ counter: 7, changeMask: 0x80000000, removedSlots: [1, 2], entries: [] }));
    expect(hex(final.subarray(24))).toBe('07000000' + '00000080' + '03000000' + '00');
    const pos = new Uint8Array(new Float64Array(centre).buffer);
    // <view 12> 01 <round> | <view 12> 01 <final> | <view 12> 02 01 <position> | delete view 12
    const list = new Uint8Array([0x0c, 0x00, 0x01, ...C.encodeRoundRecord(record()), 0x0c, 0x00, 0x01, ...final, 0x0c, 0x00, 0x02, 0x01, ...pos,
      0x01, 0x00, 0x01, 0x01, 0x00, 0x0c, 0x00]);
    const p = parseViewList(list, { goidOf: (v) => (v === 12 ? C.GOID_IL_COMBAT_HANDLER : undefined), parts: { [C.GOID_IL_COMBAT_HANDLER]: C.combatParts } });
    expect(p.errors).toEqual([]);
    const ev = p.events.flatMap((e) => C.combatEventsFromView(e, list));
    expect(ev[0]).toMatchObject({ type: 'combatView', view: 12, record: { counter: 2, entries: [{ sequence: 2, animation: { id: 9062 } }] } });
    expect(ev[1]).toMatchObject({ type: 'combatView', record: { removedSlots: [1, 2], entries: [] } });
    expect(ev[2]).toMatchObject({ type: 'combatView', position: centre });
    expect(ev[3]).toEqual({ type: 'deleted', view: 12 });
  });

  it('decodes the combat init (master-view sized message) with 46 and 167 byte offsets', () => {
    for (const entries of [[], [entry()]]) {
      const body = new Uint8Array([0x0c, 0x00, 0x01, ...C.encodeRoundRecord({ centre, counter: 1, changeMask: 3, removedSlots: [],
        fighters: [{ slot: 1, handle: 0x00010002 }, { slot: 2, handle: 0x0009000b }], entries })]);
      const len = body.length + 2;
      expect(len).toBe(entries.length ? 167 : 46);
      const list = new Uint8Array([0x01, 0x00, 0x02, len & 0xff, len >> 8, ...body]);
      const p = parseViewList(list, { goidOf: () => undefined });
      expect(p.errors).toEqual([]);
      const ev = C.combatEventsFromView(p.events[0], list);
      expect(ev[0]).toMatchObject({ type: 'combatInit', combatView: 12, record: { fighters: [{ slot: 1, handle: 0x10002 }, { slot: 2, handle: 0x9000b }] } });
      expect((ev[0] as Extract<C.CombatViewEvent, { type: 'combatInit' }>).record.entries.length).toBe(entries.length);
    }
  });

  it('turns NPC hits, deaths and own-view combat state into combat events', () => {
    const goidOf = (v: number) => (v === 0x0f ? 599 : undefined);
    // Mob.BuildHitUpdate with an effect, then retail's NPC death (MobPackets.BuildNpcDeathUpdate's attribute part).
    const hit = unhex('0f00 04 808080c0 7503 c0 b7010028 01 01');
    const death = unhex('0f00 05 01 c2 0200 8080 e0 01 0000 8080 03 fd070000 00000000');
    const list = new Uint8Array([...hit, ...death]);
    const p = parseViewList(list, { goidOf });
    expect(p.errors).toEqual([]);
    const ev = p.events.flatMap((e) => C.combatEventsFromView(e, list));
    expect(ev).toEqual(expect.arrayContaining([
      { type: 'health', view: 15, health: 0x375, max: undefined },
      { type: 'effect', view: 15, effectId: 0x280001b7, counter: 1 },
      { type: 'dead', view: 15, dead: true },
      { type: 'npcState', view: 15, state: 0x7fd },
      { type: 'conditions', view: 15, flags: 0 },
    ]));
    // Own view: enter combat (stance 0x0c, NoiseLevel, in-combat flag), CombatantMode ready, health.
    const own = unhex('0200 03 01 0c00 80 84 00 80808080 01 00001000' + '0200 02 808080808080 02 21' + '0200 02 808080 40 f201');
    const q = parseViewList(own, { goidOf: () => undefined });
    expect(q.errors).toEqual([]);
    const oe = q.events.flatMap((e) => C.combatEventsFromView(e, own));
    expect(oe).toEqual(expect.arrayContaining([
      { type: 'stance', view: 2, stance: 0x0c }, { type: 'conditions', view: 2, flags: C.Condition.IN_COMBAT },
      { type: 'combatantMode', view: 2, mode: C.CombatantMode.Ready }, { type: 'health', view: 2, health: 498, max: undefined },
    ]));
  });

  it('reads a gunshot animation block (hit / miss) as an action', () => {
    const f = (v: number) => Array.from(new Uint8Array(new Float32Array([v]).buffer));
    // CombatPackets.BuildRangedShot (later shot): 02 00 03 28 <ctr> 01 0c 38 <81 00 | 00 10> <target> <pos> <ms> 80 04 <noise>
    const shot = (hitBytes: number[]) => new Uint8Array([0x02, 0x00, 0x03, 0x28, 0x05, 0x01, 0x0c, 0x38, ...hitBytes, 0x06, 0x00, 0xf2, 0x00,
      ...f(100), ...f(495), ...f(-200), 0x10, 0x27, 0, 0, 0x80, 0x04, 0x4b]);
    for (const [bytes, hit] of [[[0x81, 0x00], true], [[0x00, 0x10], false]] as [number[], boolean][]) {
      const list = shot(bytes);
      const p = parseViewList(list, { goidOf: () => undefined });
      expect(p.errors).toEqual([]);
      const ev = p.events.flatMap((e) => C.combatEventsFromView(e, list));
      expect(ev).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'action', view: 2, kind: 1, stance: 0x0c, action: 0x38, hit, target: 0x00f20006, time: 10000 }),
        { type: 'noise', view: 2, level: 0x4b },
      ]));
    }
  });
});
