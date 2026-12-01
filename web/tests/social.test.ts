/**
 * Stage 8 lane C decoders and encoders (src/net/economy.ts, src/net/social.ts, the room line in src/net/game.ts),
 * against synthetic records built the way mxo-hd 93bd36ca4's packet builders build them.
 */
import { describe, expect, it } from 'vitest';
import { W } from './synth';
import * as E from '../src/net/economy';
import * as S from '../src/net/social';
import * as G from '../src/net/game';

const sized = (w: W, s: string) => w.u16(s.length + 1).str(s).u8(0);
/** PacketContent.AddStringWithFixedSized(s, n): n + 1 bytes. */
const fixedN1 = (w: W, s: string, n: number) => { w.str(s); for (let i = s.length; i <= n; i++) w.u8(0); return w; };
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join(' ');
const f64 = (w: W, v: number) => { const d = new DataView(new ArrayBuffer(8)); d.setFloat64(0, v, true); return w.raw(new Uint8Array(d.buffer)); };
const i64 = (w: W, v: number) => { const d = new DataView(new ArrayBuffer(8)); d.setBigInt64(0, BigInt(v), true); return w.raw(new Uint8Array(d.buffer)); };

describe('money', () => {
  it('reads 80 e7 deltas (retail FM-13SK sell: +5000, reason 7)', () => {
    const rec = new Uint8Array([0x80, 0xe7, 0x88, 0x13, 0, 0, 0, 0, 0, 0, 0x07, 0, 0, 0]);
    expect(E.parseInfoDelta(rec)).toEqual({ delta: 5000, reason: 7 });
    expect(E.parseInfoDelta(i64(new W().u8(0x80).u8(0xe7), -30000).u32(8).bytes())).toEqual({ delta: -30000, reason: 8 });
    expect(E.parseInfoDelta(new Uint8Array([0x80, 0xe7, 1]))).toBeNull();
  });
});

describe('vendors', () => {
  it('reads the 81 0d window with its stock list at the offset', () => {
    const w = new W().u8(0x81).u8(0x0d).raw([0x7c, 0xad, 0xd9, 0x43]);
    f64(w, 23555); f64(w, 495); f64(w, 11995);
    w.u16(0x20).u16(3).u32(2565).u32(7332).u32(0x80001400);
    expect(E.parseVendorOpen(w.bytes())).toEqual({ pos: [23555, 495, 11995], items: [2565, 7332, 0x80001400] });
    // a truncated list is refused, not read past the end
    expect(E.parseVendorOpen(w.bytes().subarray(0, 40))).toBeNull();
  });

  it('writes buy, buy back, sell, appraise, close and recycle as the handlers parse them', () => {
    expect(hex(E.vendorBuyRecord(0x09c1))).toBe('81 0e c1 09 00 00 00');
    expect(hex(E.vendorBuybackRecord())).toBe('81 0e 00 00 00 00 01');
    expect(hex(E.vendorSellRecord(11))).toBe('81 11 00 0b');
    expect(hex(E.vendorSellRecord(11, true))).toBe('81 11 01 0b');
    expect(hex(E.vendorCloseRecord())).toBe('81 10 00 00 00 00 01');
    expect(hex(E.recycleRecord(300))).toBe('5d 2c 01 01 01');
  });

  it('reads 81 0f / 81 12 / 81 10 (retail byte strings from VendorPackets)', () => {
    // "81 0f c1 09 00 00 00 00 00 10 30 75 00 00 00": a 30,000 weapon
    expect(E.parseVendorBuyAck(new Uint8Array([0x81, 0x0f, 0xc1, 0x09, 0, 0, 0, 0, 0, 0x10, 0x30, 0x75, 0, 0, 0])))
      .toEqual({ goid: 0x9c1, descriptor: 0x10000000, price: 30000, buyback: false });
    // "81 12 00 34 a8 00 00 00 00 00 34 88 13 00 00": FM-13SK sold for 5000
    expect(E.parseVendorSellAck(new Uint8Array([0x81, 0x12, 0x00, 0x34, 0xa8, 0, 0, 0, 0, 0, 0x34, 0x88, 0x13, 0, 0])))
      .toEqual({ appraise: false, goid: 0xa834, descriptor: 0x34000000, price: 5000 });
    expect(E.parseVendorSellAck(new W().u8(0x81).u8(0x12).u8(1).u32(11666).raw([0, 0, 0, 0x10]).u32(680).bytes())!.appraise).toBe(true);
    expect(E.parseVendorRefusal(new Uint8Array([0x81, 0x10, 0, 0, 0, 0, 0]))).toEqual({ stringId: 0, close: false });
  });

  it('counts stacks from item descriptors', () => {
    expect(E.descriptorCount(0x10000000)).toBe(1);
    expect(E.descriptorCount(0x101c0000)).toBe(8); // (8 - 1) * 4 = 0x1c
  });
});

describe('secure trade', () => {
  it('writes 81 82 and 81 85 in TradeRequests order', () => {
    const target = E.handleOf(31, 2);
    expect(target).toBe(0x0002001f);
    expect(hex(E.tradeRequestRecord(target))).toBe('81 82 1f 00 02 00 00 00 00 00 00 6b 00');
    expect(hex(E.tradeRequestRecord(target, 250, 4, 1))).toBe('81 82 1f 00 02 00 01 fa 00 00 00 04 01');
    expect(hex(E.tradeActionRecord(E.TRADE_ACTION.add, { info: 100 }))).toBe('81 85 00 01 64 00 00 00 6b 00');
    expect(hex(E.tradeActionRecord(E.TRADE_ACTION.add, { slot: 4 }))).toBe('81 85 00 00 00 00 00 00 04 00');
    expect(hex(E.tradeActionRecord(E.TRADE_ACTION.accept))).toBe('81 85 04 00 00 00 00 00 6b 00');
  });

  it('reads 81 83 / 81 84 / 81 86 / 81 87 as TradePackets builds them', () => {
    const r = new W().u8(0x81).u8(0x83).u16(0x0f).u32(0).u8(1).u32(250).u8(4).u8(1);
    sized(r, 'WebScout');
    expect(E.parseTradeRequestResult(r.bytes())).toEqual({ status: 0, info: 250, slot: 4, quantity: 1, partner: 'WebScout' });
    const far = new W().u8(0x81).u8(0x83).u16(0x0f).u32(0x18000002).u8(0).u32(0).u8(0x6b).u8(0);
    sized(far, '');
    expect(E.TRADE_REQUEST[E.parseTradeRequestResult(far.bytes())!.status]).toBe('too far away');
    const o = new W().u8(0x81).u8(0x84).u16(0x12).u8(1).u32(100).u32(7332).u32(0x0c000000).u8(1);
    sized(o, 'WebRunner');
    expect(E.parseTradeOffered(o.bytes())).toEqual({ info: 100, goid: 7332, descriptor: 0x0c000000, quantity: 1, partner: 'WebRunner' });
    const c = new W().u8(0x81).u8(0x86).u8(1).u8(0).u8(0).u32(0).u8(0x6b).u32(2565).u32(0x0c000000).u8(1);
    expect(E.parseTradeChanged(c.bytes())).toEqual({ add: true, yours: false, info: 0, slot: 0x6b, goid: 2565, descriptor: 0x0c000000, quantity: 1 });
    const s = i64(new W().u8(0x81).u8(0x87).u32(E.TRADE_STATUS.complete).u32(1).u32(0), -100);
    expect(E.parseTradeStatus(s.bytes())).toEqual({ status: E.TRADE_STATUS.complete, given: 1, received: 0, infoChange: -100 });
  });
});

describe('crafting', () => {
  it('activates the compiler with the tool slot at body+35 and the flag at body+36', () => {
    const r = E.toolActivateRecord(E.COMPILE.ability, 7, true);
    expect(r.length).toBe(43);
    expect([r[0], r[1], r[2] | (r[3] << 8), r[2 + 35], r[2 + 36]]).toEqual([0x80, 0xb9, 969, 7, 1]);
    expect(E.toolActivateRecord(969, 7, false)[2 + 36]).toBe(0);
  });

  it('writes 81 2e as ParseCompile reads it: source goid << 7, offset 9, one row per distinct fragment', () => {
    const r = E.compileRecord(2399, 3, [2435, 2438, 7458, 2472, 2454]);
    const v = new DataView(r.buffer);
    expect(v.getUint32(2, true)).toBe(2399 << 7);
    expect(v.getUint16(6, true)).toBe(9);
    expect(r[8]).toBe(3);
    expect(v.getUint16(9, true)).toBe(5);
    expect(r.length).toBe(11 + 5 * 8);
    expect([v.getUint32(11, true), v.getUint32(15, true)]).toEqual([1, 2435]);
    // a repeated fragment is one row with amount 2 (Matches compares the grouped counts)
    const twice = E.compileRecord(2147495936, 1, [2463, 2463, 2448]);
    const t = new DataView(twice.buffer);
    expect(t.getUint16(9, true)).toBe(2);
    expect([t.getUint32(11, true), t.getUint32(15, true)]).toEqual([2, 2463]);
  });

  it('reads 81 2f results, 80 bc modifiers and 81 30 learned recipes', () => {
    const res = new W().u8(0x81).u8(0x2f).u8(1).u8(12).u32(2399).f32(0).bytes();
    expect(E.parseCompileResult(res)).toEqual({ result: 1, slot: 12, item: 2399, xp: 0 });
    const mod = new W().u8(0x80).u8(0xbc).u16(0x1d).u16(41).u8(0).u32(969).u16(968).u32(0).u8(0).f32(0).bytes();
    expect(E.parseModifier(mod)).toEqual({ kind: 0x1d, record: 41, ability: 969, stat: 968, value: 0, off: false, seconds: 0 });
    expect(E.parseRecipeLearned(new W().u8(0x81).u8(0x30).u32(2399).u8(1).u32(810566473).bytes())).toEqual({ goid: 2399, complexity: 1, category: 810566473 });
    expect(hex(E.inventoryAbilityRecord(276, 5, 9, true))).toBe('81 31 14 01 00 00 05 09 01');
  });

  it('prices a compile at 12 % of the vendor price', () => {
    expect(E.compileCost(75)).toBe(9);
    expect(E.compileCost(undefined)).toBe(120);
    expect(E.compileCost(1000, 50)).toBe(60);
  });
});

describe('groups', () => {
  it('writes the invite, answer, roles and creation records with their offsets', () => {
    const inv = S.groupInviteRecord(S.GROUP.crew, 'mxoemu3', 'Reservoir Dogs');
    // the server reads both strings through their offsets
    expect(G.readSized(inv, inv[2] | (inv[3] << 8))!.text).toBe('mxoemu3');
    expect(G.readSized(inv, inv[4] | (inv[5] << 8))!.text).toBe('Reservoir Dogs');
    expect(hex(S.groupAnswerRecord(3, 'Bob', true))).toBe('6f 03 08 00 00 00 00 00 04 00 42 6f 62 00');
    expect(hex(S.groupKickRecord(3, 4102))).toBe('72 03 06 10 00 00');
    expect(hex(S.groupLeaderRecord(2, 4102))).toBe('75 02 06 10 00 00');
    expect(hex(S.groupDisbandRecord(1))).toBe('77 01');
    expect(hex(S.groupLeaveRecord(2))).toBe('71 02');
    expect(hex(S.firstMateRecord(4102))).toBe('80 87 06 10 00 00');
    const cc = S.crewCreateRecord('WebScout', 'Zion Crew', 1);
    expect(cc[6]).toBe(1);
    expect(G.readSized(cc, cc[2] | (cc[3] << 8))!.text).toBe('WebScout');
    expect(G.readSized(cc, cc[4] | (cc[5] << 8))!.text).toBe('Zion Crew');
    const fc = S.factionCreateRecord('The Free', 'WebScout');
    expect(G.readSized(fc, fc[3] | (fc[4] << 8))!.text).toBe('The Free');
    expect(G.readSized(fc, fc[1] | (fc[2] << 8))!.text).toBe('WebScout');
    expect(hex(S.bankRecord(2, 500, true))).toBe('78 02 f4 01 00 00 01');
    expect(hex(S.factionRankRecord(77, true))).toBe('80 80 4d 00 00 00 01');
    expect(hex(S.lootModeRecord(S.LOOT_MODE.random))).toBe('80 90 03');
  });

  it('reads the replies as SocialPackets builds them', () => {
    const j = new W().u8(0x70).u8(2).u32(4102).u16(9).u8(0);
    sized(j, 'WebScout');
    expect(S.parseMemberJoined(j.bytes())).toEqual({ type: 2, charId: 4102, handle: 'WebScout' });
    expect(S.parseMemberLeft(new W().u8(0x72).u8(2).u32(4102).bytes())).toEqual({ type: 2, charId: 4102 });
    expect(S.parseNewLeader(new W().u8(0x75).u8(3).u32(4102).bytes())).toEqual({ type: 3, charId: 4102 });
    expect(S.parseDisbanded(new Uint8Array([0x77, 2]))).toEqual({ type: 2 });
    const a = new W().u8(0x6f).u8(3).u16(8).u32(0x0d000039);
    sized(a, 'WebRunner');
    expect(S.parseGroupAnswer(a.bytes())).toEqual({ type: 3, result: 0x0d000039, handle: 'WebRunner' });
    expect(S.GROUP_RESULT[0x0d000039]).toMatch(/leader/);
    const ci = new W().u8(0x80).u8(0x88).u16(7).u16(7 + 2 + 9 + 1).u8(1);
    sized(ci, 'WebRunner'); sized(ci, 'Zion Crew');
    expect(S.parseCrewInvite(ci.bytes())).toEqual({ inviter: 'WebRunner', crew: 'Zion Crew', org: 1 });
    const fi = new W().u8(0x6e).u8(1).u16(6).u16(6 + 2 + 9 + 1);
    sized(fi, 'WebRunner'); sized(fi, 'The Free');
    expect(S.parseFactionInvite(fi.bytes())).toEqual({ inviter: 'WebRunner', faction: 'The Free' });
    const cr = new W().u8(0x80).u8(0x85).u32(77).u16(0x0d).u8(1).u32(0);
    sized(cr, 'Zion Crew');
    expect(S.parseCrewCreated(cr.bytes())).toEqual({ crewId: 77, org: 1, status: 0, name: 'Zion Crew' });
    expect(S.parseBank(new W().u8(0x79).u8(2).u32(500).u32(4101).u8(1).bytes())).toEqual({ type: 2, amount: 500, actor: 4101, deposit: true });
    expect(S.parseFirstMate(new W().u8(0x80).u8(0x87).u32(4102).bytes())).toBe(4102);
  });

  it('reads the full 80 86 crew record (members 38 bytes: AddStringWithFixedSized(31) writes 32)', () => {
    const w = new W().u8(0x80).u8(0x86).u32(4101).u32(77).u8(1).u16(33).u32(4101).u32(4102).u32(1500).u16(33 + 9 + 3).raw([0x14, 0x02, 0, 0]).u16(0);
    sized(w, 'Zion Crew');
    w.u16(2);
    w.u8(0).u32(4101); fixedN1(w, 'WebRunner', 31); w.u8(1);
    w.u8(0).u32(4102); fixedN1(w, 'WebScout', 31); w.u8(0);
    w.u16(0);
    expect(S.parseCrewInfo(w.bytes())).toEqual({
      crewId: 77, org: 1, captain: 4101, firstMate: 4102, money: 1500, name: 'Zion Crew',
      members: [{ charId: 4101, handle: 'WebRunner', online: true }, { charId: 4102, handle: 'WebScout', online: false }],
    });
    // and the Stage 5 decoder agrees
    expect(G.parseCrew(w.bytes())!.members.map((m) => m.handle)).toEqual(['WebRunner', 'WebScout']);
  });

  it('reads both 7c faction modes and the no-faction record', () => {
    expect(S.parseFaction(new W().u8(0x7c).u32(4101).u32(0).raw([1, 0, 0, 0, 0, 0]).bytes())).toEqual({ mode: 0, factionId: 0 });
    const m1 = new W().u8(0x7c).u32(4101).u32(9).raw([1, 0, 0, 1, 0x0f, 0]).u16(52).u8(1);
    fixedN1(m1, 'The Free', 42); m1.u32(4101).u32(2500);
    expect(m1.length).toBe(69);
    expect(S.parseFaction(m1.bytes())).toEqual({ mode: 1, factionId: 9, alignment: 1, name: 'The Free', master: 4101, money: 2500 });
    const m2 = new W().u8(0x7c).u32(4101).u32(9).raw([2, 0, 1, 2, 0x0f, 0]).u16(81);
    m2.u32(77); fixedN1(m2, 'Zion Crew', 38); m2.u32(4101); fixedN1(m2, 'WebRunner', 31); m2.u8(1).u8(1);
    expect(S.parseFaction(m2.bytes())).toEqual({ mode: 2, factionId: 9, crews: [{ crewId: 77, name: 'Zion Crew', master: 4101, masterHandle: 'WebRunner', online: true, rank: 1 }] });
  });
});

describe('ignore list, /who, rooms', () => {
  it('writes and reads the ignore records', () => {
    expect(hex(S.ignoreRecord('Bob'))).toBe('80 e0 04 00 04 00 42 6f 62 00');
    expect(S.ignoreRecord('Bob', false)[1]).toBe(0xe2);
    const r = new W().u8(0x80).u8(0xe1).u16(8).u32(S.IGNORE_STATUS.ok);
    sized(r, 'SOE+MXO+Recursion+WebScout');
    expect(S.parseIgnore(r.bytes())).toEqual({ add: true, status: S.IGNORE_STATUS.ok, handle: 'WebScout' });
  });

  it('writes /who requests and reads retail /who answers (ChatCommandPackets.BuildWhoResponse)', () => {
    expect(hex(S.whoRecord())).toBe('81 52 04 00 01 00 00');
    expect(hex(S.whoRecord('mave'))).toBe('81 52 04 00 05 00 6d 61 76 65 00');
    expect(S.parseWho(new Uint8Array([0x81, 0x53, 0x05, 0x00, 0x00, 0x00, 0x00]))).toEqual({ players: [], tooMany: false });
    const w = new W().u8(0x81).u8(0x53).u16(5).u8(0).u16(2);
    // Entry 0 at 7: handle at 29 (+22), faction at 41 (+34); Entry 1 at 18: handle at 44 (+26), faction at 55 (+37)
    w.u8(0).u16(22).u16(34).u32(426).u8(10).u8(0);
    w.u8(0).u16(26).u16(37).u32(383).u8(12).u8(1);
    sized(w, 'WebRunner'); sized(w, '');
    sized(w, 'WebScout'); sized(w, 'Opus Neo');
    expect(S.parseWho(w.bytes())).toEqual({
      tooMany: false,
      players: [
        { handle: 'WebRunner', faction: '', discipline: 426, level: 10, onTeam: false },
        { handle: 'WebScout', faction: 'Opus Neo', discipline: 383, level: 12, onTeam: true },
      ],
    });
  });

  it('writes room requests and room lines; reads room lines from 2e', () => {
    const c = S.roomRecord(S.ROOM_OP.create, 'lobby', 'topic', '');
    expect(c[1]).toBe(0xc0);
    expect(G.readSized(c, c[2] | (c[3] << 8))!.text).toBe('lobby');
    expect(G.readSized(c, c[4] | (c[5] << 8))!.text).toBe('topic');
    expect(G.readSized(c, c[6] | (c[7] << 8))!.text).toBe('');
    const line = S.roomChatRecord('lobby', 'hi');
    expect(line[1]).toBe(0x18);
    expect(G.readSized(line, line[3] | (line[4] << 8))!.text).toBe('hi');
    expect(G.readSized(line, line[5] | (line[6] << 8))!.text).toBe('lobby');
    // server: 2e 18 00 <charId> 24 00 <roomOff> <textOff> 00×23 <sized handle> <sized room> <sized text>
    const handle = 'WebScout', room = 'SOE+MXO+Recursion+lobby';
    const roomOff = 0x24 + 2 + handle.length + 1, textOff = roomOff + 2 + room.length + 1;
    const s = new W().u8(0x2e).u8(0x18).u8(0).u32(4102).u16(0x24).u16(roomOff).u16(textOff).raw(new Array(23).fill(0));
    sized(s, handle); sized(s, room); sized(s, 'hello room');
    expect(G.parseChatLine(s.bytes())).toMatchObject({ kind: 'player', channel: 'room', room: 'lobby', from: 'WebScout', text: 'hello room' });
    const ok = new W().u8(0x81).u8(0xc1).u16(8).u32(S.ROOM_OK);
    sized(ok, 'SOE+MXO+Recursion+lobby');
    expect(S.parseRoomReply(ok.bytes())).toEqual({ op: 0xc1, status: S.ROOM_OK, strings: ['SOE+MXO+Recursion+lobby'] });
  });

  it('still reads ordinary area lines with the u16 offsets', () => {
    const s = new W().u8(0x2e).u8(0x10).u8(0).u32(4101).u16(0x24).u16(0).u16(0x24 + 2 + 10).raw(new Array(23).fill(0));
    sized(s, 'WebRunner'); sized(s, 'hello');
    expect(G.parseChatLine(s.bytes())).toMatchObject({ kind: 'player', channel: 'area', from: 'WebRunner', text: 'hello' });
    expect(G.parseChatLine(s.bytes())!.room).toBeUndefined();
  });
});

describe('emotes', () => {
  it('writes 30 with the command string id little-endian, and the paired answer', () => {
    expect(hex(S.emoteRecord(0x3a00000d))).toBe('30 0d 00 00 3a 00 00 00 00');
    expect(hex(S.emoteRecord(0x58000dfd, E.handleOf(31, 2)))).toBe('30 fd 0d 00 58 1f 00 02 00');
    expect(S.emoteAnswerRecord(0x58000dfd, 0x2001f, true).slice(0, 2)).toEqual(new Uint8Array([0x32, 1]));
    expect(S.parseEmoteRequest(new W().u8(0x31).u32(0x58000dfd).u32(0x2001f).bytes())).toEqual({ emoteId: 0x58000dfd, from: 0x2001f });
    expect(S.parseEmoteAnswer(new W().u8(0x32).u8(3).u32(0x58000dfd).u32(0x2001f).f32(0).u8(1).bytes())).toEqual({ result: 3, emoteId: 0x58000dfd, partner: 0x2001f });
    expect(hex(S.stanceRecord(S.STANCE.sit))).toBe('34 0a');
  });
});

import { parseCookbook } from '../src/formats/cookbook';
describe('Cookbook.cbb', () => {
  it('parses recipes to the last byte', () => {
    const w = new W().u32(1).u32(2);
    w.u32(0).u32(1).str('ICP0').u32(0x28000b6f).u32(0x5e000029).u32(5).u32(2399).u32(2435).u32(2438).u32(7458).u32(2472).u32(2454);
    w.u32(0).u32(2).str('FFC0').u32(0).u32(0).u32(2).u32(7458).u32(7336).u32(7336);
    const book = parseCookbook(w.bytes());
    expect(book.get(2399)).toEqual({ result: 2399, level: 1, type: 'ICP0', ingredients: [2435, 2438, 7458, 2472, 2454] });
    expect(book.get(7458)!.ingredients).toEqual([7336, 7336]);
    expect(() => parseCookbook(new Uint8Array([...w.bytes(), 0]))).toThrow(/trailing/);
    expect(() => parseCookbook(w.bytes().subarray(0, 30))).toThrow(/past the end/);
  });
});

import { runCommand, type CommandHost } from '../src/ui/s8social/commands';
import { clipForEmote, emoteOfAction, commandWord } from '../src/ui/s8social/emotes';
describe('slash commands and emotes', () => {
  const strings: Record<number, string> = { 0x2e000004: '/tell', 0x600000c8: '/cc', 0x3a00000d: '/clap', 0x0200013b: '/ignore', 0x02000160: '/roomcreate', 0x58000dfd: '/hug' };
  const host = () => {
    const sent: string[] = [], said: [string, number][] = [], sys: string[] = [], emotes: [number, boolean][] = [];
    const h: CommandHost = {
      rpc: (b) => sent.push(hex(b)), chat: (t, c) => said.push([t, c]), tell: (who, t) => said.push([`${who}:${t}`, 0x11]), sys: (t) => sys.push(t),
      str: (id) => strings[id], target: () => null, targetByName: () => false, selfName: () => 'WebRunner', position: () => null, lastTeller: () => null,
      emote: (id, p) => emotes.push([id, p]), open: () => {}, trade: () => {}, afk: { on: false },
    };
    return { h, sent, said, sys, emotes };
  };
  it('maps the client\'s command words to the server records', () => {
    const t = host();
    expect(runCommand('/tell WebScout hi there', t.h)).toBe(true);
    expect(runCommand('/cc crew line', t.h)).toBe(true);
    expect(runCommand('/ignore Bob', t.h)).toBe(true);
    expect(runCommand('/roomcreate lobby', t.h)).toBe(true);
    expect(runCommand('/clap', t.h)).toBe(true);
    expect(runCommand('/hug', t.h)).toBe(true);
    expect(runCommand('hello', t.h)).toBe(false);
    expect(t.said).toEqual([['WebScout:hi there', 0x11], ['crew line', 0x12]]);
    expect(t.sent[0]).toBe('80 e0 04 00 04 00 42 6f 62 00');
    expect(t.sent[1].startsWith('81 c0')).toBe(true);
    expect(t.emotes).toEqual([[0x3a00000d, false], [0x58000dfd, true]]);
    expect(runCommand('/nosuchthing', t.h)).toBe(true);
    expect(t.sys.pop()).toMatch(/Unrecognized/);
  });
  it('sends free-text emotes as 28 type 0x20 and un-ignores only through the buddy list', () => {
    const t = host();
    expect(runCommand('/em waves happily', t.h)).toBe(true);
    expect(runCommand('/emote nods', t.h)).toBe(true);
    expect(t.said).toEqual([['waves happily', 0x20], ['nods', 0x20]]);
    expect(hex(G.chatTo(G.CHANNEL.emote, 'waves'))).toBe('28 20 00 08 00 00 00 00 06 00 77 61 76 65 73 00'); // mxo-hd's own test bytes
    // the stock client registers no /ignorex: un-ignore is Buddy List > Ignore > Un-Ignore (80 e2)
    expect(runCommand('/ignorex Bob', t.h)).toBe(true);
    expect(t.sys.pop()).toMatch(/Unrecognized/);
    expect(hex(S.ignoreRecord('Bob', false))).toBe('80 e2 04 00 04 00 42 6f 62 00');
    // /ignore with no name ignores the targeted player, else the stock hint
    expect(runCommand('/ignore', t.h)).toBe(true);
    expect(t.sys.pop()).toMatch(/specify a name or have a player targeted/);
    const u = host();
    u.h.target = () => ({ view: 5, spawn: 1, name: 'Bob', kind: 'player' });
    runCommand('/ignore', u.h);
    expect(u.sent).toEqual(['80 e0 04 00 04 00 42 6f 62 00']);
  });
  it('reads relayed emote lines and writes them as "Name text"', () => {
    const rec = new W().u8(0x2e).u8(0x20).u8(0).u32(7).u16(15).u16(0).u16(0);
    const at = rec.length; rec.u16(10).str('WebRunner').u8(0);
    const msg = rec.length; rec.u16(14).str('waves happily').u8(0);
    const b = rec.bytes(); new DataView(b.buffer).setUint16(11, msg, true); new DataView(b.buffer).setUint16(7, at, true);
    const l = G.parseChatLine(b)!;
    expect(l).toMatchObject({ kind: 'player', type: 0x20, channel: 'emote', from: 'WebRunner', text: 'waves happily' });
    expect(G.chatPrefix(l) + l.text).toBe('WebRunner waves happily');
    expect(G.chatPrefix({ kind: 'player', channel: 'area', from: 'Bob' })).toBe('[area] Bob: ');
    expect(G.chatPrefix({ kind: 'system', channel: 'system', from: null })).toBe('');
  });
  it('maps actions back to emotes and emotes to clips', () => {
    expect(emoteOfAction(4)).toEqual({ id: 0x3a00000d });
    expect(emoteOfAction(202)).toEqual({ id: 0x58000dfd, paired: 'accept' });
    expect(commandWord('/mood cold (L 16)')).toBe('mood cold');
    const names = new Map(['stand_emote_clap', 'Stand_Emote_Beckon_Cautious', 'Stand_Emote_Beckon_Shy'].map((n) => [n.toLowerCase(), n]));
    expect(clipForEmote('clap', names)).toBe('stand_emote_clap');
    expect(clipForEmote('beckon', names)).toBe('Stand_Emote_Beckon_Shy');
    expect(clipForEmote('nothing', names)).toBeUndefined();
  });
});

import { SocialModel } from '../src/ui/s8social/model';

describe('crew founding on the founder (80 85, then 70 02)', () => {
  // The server answers the crew creation window like retail: 80 85 status 0 to the founder (client.dll 0x621a9520 makes
  // them captain of a one-member crew), then 70 02 for the recruit; no 80 86 (hds NotifyCrewFoundingToFounder, #1414).
  const model = () => new SocialModel({ rpcs: [], on: () => () => {} } as any, () => ({ charId: 4101, name: 'WebRunner' }));
  const created = (status: number) => { const w = new W().u8(0x80).u8(0x85).u32(77).u16(0x0d).u8(1).u32(status); sized(w, 'Zion Crew'); return w.bytes(); };
  const joined = new W().u8(0x70).u8(2).u32(4102).u16(9).u8(0);
  sized(joined, 'WebScout');

  it('makes the founder captain of the new crew, and adds the recruit from 70 02', () => {
    const m = model();
    expect(m.onRpc(created(0), 0)).toBe(true);
    expect(m.crew).toMatchObject({ crewId: 77, org: 1, captain: 4101, name: 'Zion Crew', members: [{ charId: 4101, handle: 'WebRunner', online: true }] });
    expect(m.onRpc(joined.bytes(), 1)).toBe(true);
    expect(m.crew!.members.map((x) => x.handle)).toEqual(['WebRunner', 'WebScout']);
  });

  it('keeps no crew when the creation failed', () => {
    const m = model();
    m.onRpc(created(0x0d00001e), 0);
    expect(m.crew).toBeNull();
    m.onRpc(joined.bytes(), 1);
    expect(m.crew).toBeNull();
  });
});
