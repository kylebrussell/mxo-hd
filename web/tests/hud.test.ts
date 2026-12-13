import { describe, expect, it } from 'vitest';
import { W } from './synth';
import { createCore } from '../src/ui/core';
import type { ProxyClient } from '../src/net/client';
import {
  decodeBackground, decodeAbilities, decodeInventory, decodeHardlines, decodeRecipes, decodeMotd, decodeMargin, marginRecords,
  abilityDescriptor, abilityId, abilityLevel,
} from '../src/net/margin';
import * as G from '../src/net/game';
import { SELF_VIEW_ATTRS, PLAYER_VIEW_ATTRS, NPC_VIEW_ATTRS, findAttributeUpdates, findViewDeletes, readAttributeGroups, attrUint, attrText, hexAttrUint, hexAttrText } from '../src/net/attrs';
import { parseGobHeader, parseGobIndex, parseInfoFields, parseGobRecord, abilityKey } from '../src/ui/install/gob';
import { parseSta } from '../src/ui/install/sta';
import { parseAtlas, worldToPage, pageContains } from '../src/ui/install/atlas';
import { decodeBc } from '../src/ui/install/pixels';
import { hex } from '../src/net/protocol';

// Every fixture is synthetic: built here from the layouts documented in the decoders (mxo-hd's packet builders).
const sized = (w: W, s: string) => w.u16(s.length + 1).str(s).u8(0);
const fixed = (w: W, s: string, n: number) => { w.str(s); for (let i = s.length; i < n; i++) w.u8(0); return w; };
const bytes = (...a: number[]) => new Uint8Array(a);

describe('movement on the ability bar', () => {
  it('routes both Hyper Jump variants to movement without casting on a target', () => {
    let jumps = 0;
    const client = { creations: [], rpcs: [], on() {}, rpc() { throw Error('unexpected cast'); } } as unknown as ProxyClient;
    const core = createCore(client, { position: () => null, yaw: () => 0, hyperJump: () => { jumps++; } });
    core.send.cast(11);
    core.send.cast(566);
    expect(jumps).toBe(2);
    expect(core.state.chat).toHaveLength(0);
    core.destroy();
  });
});

describe('margin character data', () => {
  function background(returning: boolean) {
    const w = new W();
    if (returning) for (let i = 0; i < 8; i++) w.u32(100 + i);
    w.u32(301);
    fixed(w, 'Web', 32); fixed(w, 'Client', 32); fixed(w, 'A test background.', 1024);
    w.u32(12345).u32(1000).u8(1).u32(200).u32(0x6b062e9a);
    [5, -3, 0, 7, 0, 0, -100].forEach((r) => w.i16(r));
    w.u8(0x07).u8(1);
    w.raw(new Array(16).fill(0xb4));
    w.u8(2).u8(0x51).u8(0).u8(0).u8(0).u16(4).u8(0x54).u8(0).u8(0).u8(0).u16(11);
    return w.bytes();
  }

  it('decodes the background block of a returning character (with appearance)', () => {
    const b = decodeBackground(background(true))!;
    expect(b.returning).toBe(true);
    expect(b.appearance).toEqual([100, 101, 102, 103, 104, 105, 106, 107]);
    expect(b.trait).toBe(301);
    expect([b.firstName, b.lastName, b.background]).toEqual(['Web', 'Client', 'A test background.']);
    expect([b.exp, b.cash, b.cq]).toEqual([12345, 1000, 200]);
    expect(b.reputation).toEqual({ cypherites: 5, machines: -3, merovingian: 0, niobe: 7, epn: 0, zion: 0, gm: -100 });
    expect(b.storyContactMask).toBe(7);
    expect(b.inWorld).toBe(true);
    expect([...b.spent]).toEqual([[0x51, 4], [0x54, 11]]);
  });

  it('decodes a new character background (no appearance block)', () => {
    const b = decodeBackground(background(false))!;
    expect(b.returning).toBe(false);
    expect(b.appearance).toBeNull();
    expect(b.trait).toBe(301);
    expect(b.firstName).toBe('Web');
    expect(decodeBackground(new Uint8Array(100))).toBeNull();
  });

  it('decodes ability rows (slot u16, descriptor u32)', () => {
    const d = abilityDescriptor(215, 5);
    expect(d).toBe(0x80035c05);
    expect([abilityId(d), abilityLevel(d)]).toEqual([215, 5]);
    expect(abilityId(0x1234)).toBe(0); // not a descriptor
    const w = new W().u16(0).u32(abilityDescriptor(2, 50)).u16(13).u32(abilityDescriptor(11, 50)).u8(0xff);
    expect(decodeAbilities(w.bytes())).toEqual([
      { slot: 0, descriptor: 0x80000832, id: 2, level: 50 },
      { slot: 13, descriptor: abilityDescriptor(11, 50), id: 11, level: 50 },
    ]);
  });

  it('decodes inventory rows, stacks and ability codes', () => {
    const w = new W()
      .u8(1).u32(7332).u8(0).u8(0).u8((3 - 1) * 4).u8(0x0c)
      .u8(2).u32(46).u32(abilityDescriptor(215, 1));
    const inv = decodeInventory(w.bytes());
    expect(inv[0]).toEqual({ slot: 1, goid: 7332, count: 3, purity: 12 });
    expect(inv[1].ability).toMatchObject({ id: 215, level: 1 });
  });

  it('decodes hardlines, recipes and the message of the day', () => {
    expect(decodeHardlines(new W().u8(1).u32(0x30).u8(3).u32(0x15).bytes())).toEqual([{ district: 1, hardline: 0x30 }, { district: 3, hardline: 0x15 }]);
    expect(decodeRecipes(new W().u32(4).u32(0x1a7).u32(0x1ac).bytes())).toEqual([0x1a7, 0x1ac]);
    expect(decodeMotd(new W().u32(1700000000).str('Welcome').bytes())).toEqual({ time: 1700000000, text: 'Welcome' });
  });

  it('decodes the proxy message as a whole', () => {
    const recs = marginRecords([
      { type: 6, name: 'loadedAbilities', hex: hex(new W().u16(4).u32(abilityDescriptor(197, 0)).bytes()) },
      { type: 15, name: 'end', hex: '' },
    ]);
    const m = decodeMargin(recs);
    expect(m.loaded).toHaveLength(1);
    expect(m.inventory).toEqual([]);
    expect(m.background).toBeNull();
    expect(m.types).toEqual([6, 15]);
  });
});

describe('game RPCs', () => {
  it('reads player chat (area, tell with an address) and system lines', () => {
    const area = new W().u8(0x2e).u16(0x10).u32(4101).u32(36).u32(36 + 2 + 9 + 1).raw(new Array(21).fill(0));
    sized(area, 'WebRunner'); sized(area, 'hello');
    expect(G.parseChatLine(area.bytes())).toMatchObject({ kind: 'player', channel: 'area', charId: 4101, from: 'WebRunner', text: 'hello' });
    const addr = 'SOE+MXO+Recursion+WebScout';
    const tell = new W().u8(0x2e).u16(0x11).u32(0).u32(36).u32(36 + 2 + addr.length + 1).raw(new Array(21).fill(0));
    sized(tell, addr); sized(tell, 'psst');
    expect(G.parseChatLine(tell.bytes())).toMatchObject({ channel: 'tell', from: 'WebScout', text: 'psst' });
    const sys = new W().u8(0x2e).u8(0xc7).u32(0).u8(0).u32(0).u32(36).raw(new Array(21).fill(0));
    sized(sys, 'Sector 1/915');
    expect(G.parseChatLine(sys.bytes())).toMatchObject({ kind: 'system', channel: 'broadcast', text: 'Sector 1/915', from: null });
  });

  it('reads a system line that carries a client string id and a parameter', () => {
    // sendSaveCharDataMessage: 2e 07 + 11 zero bytes + id 0x2e000064 + 00 24 + zeros to 36 + sized handle
    const w = new W().u8(0x2e).u8(0x07).raw(new Array(11).fill(0)).u32(0x2e000064).u8(0).u8(0x24);
    while (w.length < 36) w.u8(0);
    sized(w, 'WebRunner');
    expect(G.parseChatLine(w.bytes())).toMatchObject({ kind: 'system', stringId: 0x2e000064, text: 'WebRunner' });
  });

  it('builds chat, tell, target and where-am-I records', () => {
    expect(hex(G.chatTo(0x15, 'hi'))).toBe('281500080000000003006869' + '00');
    const t = G.tellTo('WebScout', 'yo', 7, 'Recursion');
    expect(t[0]).toBe(0x29);
    expect(t[1] | (t[2] << 8)).toBe(7);
    expect(G.readSized(t, 7)!.text).toBe('SOE+MXO+Recursion+WebScout');
    const msgOff = t[3] | (t[4] << 8);
    expect(G.readSized(t, msgOff)!.text).toBe('yo');
    expect(t[6]).toBe(7);
    expect(hex(G.targetRecord(0x0f, 0x51))).toBe('81510f005100');
    const where = new W().u8(0x81).u8(0x54).f32(17020).f32(495).f32(2693).u8(7).u8(1).u8(0).bytes();
    expect(G.parseWhereAmI(where)).toEqual([17020, 495, 2693]);
    expect(G.parseTellResult(bytes(0x2c, 3, 0x41, 0, 0, 0x0e))).toEqual({ counter: 3, delivered: false, status: 0x0e000041 });
    // mxo-hd PR 1193: the recipient ignores you (LTOBJSRV_SOECHAT_IGNORING); the line is our wording (stock unrecorded)
    const ign = G.parseTellResult(bytes(0x2c, 9, 0x54, 0, 0, 0x0e))!;
    expect(ign).toEqual({ counter: 9, delivered: false, status: G.TELL_STATUS.ignoring });
    expect(G.tellFailureText('Neo')).toBe('Neo does not exist or is not online.');
    expect(G.tellDelivered(G.TELL_STATUS.delivered)).toBe(true);
    expect(G.tellDelivered(G.TELL_STATUS.ignoring)).toBe(false);
    expect(G.tellDelivered(G.TELL_STATUS.noSuchHandle)).toBe(false);
    expect(G.parseTellResult(bytes(0x2c, 1, 0x84, 0, 0, 0x8e))).toMatchObject({ delivered: true, status: G.TELL_STATUS.delivered });
  });

  it('reads exp, information and attributes / ability loads', () => {
    expect(G.parseExp(new W().u8(0x80).u8(0xe5).u32(5000).u32(1).bytes())).toEqual({ exp: 5000, reason: 1 });
    expect(G.parseInfo(new W().u8(0x80).u8(0xe4).u32(1000).u32(0).bytes())).toEqual({ info: 1000, reason: 0 });
    expect(G.parseAbilityLoad(new W().u8(0x80).u8(0xb2).u16(0x4e).u16(24).u16(G.HIDDEN_SLOT).u16(0x274).u16(0x32).u16(0x189).bytes()))
      .toEqual([{ id: 0x4e, level: 24, slot: 0x208 }, { id: 0x274, level: 0x32, slot: 0x189 }]);
    expect(G.parseAbilityUnload(bytes(0x80, 0xb3, 0x89, 0x01))).toEqual([0x189]);
  });

  it('builds ability load and cast records', () => {
    // retail unload: 80 ae 00000000 0a00 0000 0100 00 8901 74020000 3200
    expect(hex(G.abilityLoadRecord([{ slot: 0x189, id: 0x274, level: 0x32 }], true))).toBe('80ae000000000a0000000100008901740200003200');
    const cast = G.abilityCastRecord(0x7e, 5, 3);
    expect(cast.length).toBe(43);
    expect(hex(cast.subarray(0, 8))).toBe('80b97e0005000300');
  });

  it('reads cast bars, cooldowns and refusals', () => {
    expect(G.parseCastBar(new W().u8(0x80).u8(0xac).u16(58).raw(new Array(10).fill(0)).f32(2).bytes())).toEqual({ id: 58, seconds: 2 });
    expect(G.parseCooldown(new W().u8(0x80).u8(0xbd).u8(1).u16(58).u8(0).f32(4).u8(1).bytes())).toEqual({ id: 58, type: 0, seconds: 4, start: true });
    expect(G.parseRefusal(new W().u8(0x80).u8(0xba).u32(188).u8(0x6b).u32(6).u32(0).u32(0).bytes())).toEqual({ ability: 188, error: 6, isDeficit: 0 });
  });

  it('reads inventory changes', () => {
    expect(G.parseItemAdd(bytes(0x5e, 0x00, 0x00, 0xc1, 0x09, 0, 0, 0, 0, 0, 0x10, 0x01))).toEqual({ slot: 0, goid: 0x9c1, count: 1 });
    expect(G.parseItemAdd(new W().u8(0x5e).u16(2).u32(46).u32(abilityDescriptor(215, 1)).u8(1).bytes())).toMatchObject({ slot: 2, goid: 46, descriptor: abilityDescriptor(215, 1) });
    expect(G.parseItemRemove(bytes(0x5f, 3, 0, 1))).toBe(3);
    expect(G.parseItemMove(bytes(0x65, 4, 0, 8, 0, 0))).toEqual({ from: 4, to: 8 });
    expect(G.parseStackCount(new W().u8(0x69).u8(1).u32(1).u32(4).bytes())).toEqual({ slot: 1, count: 2 });
    expect(hex(G.useItemRecord(3))).toBe('80c60300');
    expect(hex(G.itemMoveRecord(4, 8))).toBe('6504000800');
  });

  it('reads mission lists, info and progress', () => {
    expect(hex(G.missionRequestRecord(5, 1))).toBe('8094050001');
    expect(hex(G.missionInfoRecord(6, 0, 2))).toBe('809806000000010200');
    expect(hex(G.missionAcceptRecord(6))).toBe('809b060001');
    // test vector from mxo-hd's scenarios: 8095 00000000 0500 0100 00 03 d2070000 380000b4 e60d0028
    const list = new Uint8Array([0x80, 0x95, 0, 0, 0, 0, 5, 0, 1, 0, 0, 3, 0xd2, 0x07, 0, 0, 0x38, 0, 0, 0xb4, 0xe6, 0x0d, 0, 0x28]);
    expect(G.parseMissionList(list)).toEqual({ txn: 5, count: 1, org: 3, contact: 2002, nameId: 0xb4000038 });
    const name = new W().u8(0x80).u8(0x96).u16(5).u16(1).u8(0x0f).u8(0).u8(1).u32(2000).u8(0).u8(0);
    sized(name, 'Courier');
    expect(G.parseMissionName(name.bytes())).toEqual({ txn: 5, index: 1, org: 1, contact: 2000, title: 'Courier' });
    expect(G.parseMissionListEnd(bytes(0x80, 0x97, 5, 0))).toBe(5);
    const info = new W().u8(0x80).u8(0x99).u32(0).u16(5).u8(0x2f).u8(0).u16(1).u8(0).u8(0).u8(1).f32(1).f32(2).raw(new Array(9).fill(0)).u32(2000).u32(0).u32(0)
      .raw([0x42, 0, 0, 1]);
    sized(info, 'Carry a data disk.');
    expect(G.parseMissionInfo(info.bytes())).toEqual({ txn: 5, difficulty: 1, description: 'Carry a data disk.' });
    const obj = new W().u8(0x80).u8(0xa0).u8(1).u8(6).u8(0).u8(0);
    sized(obj, 'Talk to Leto');
    expect(G.parseObjective(obj.bytes())).toEqual({ id: 1, state: 0, text: 'Talk to Leto' });
    const loc = new W().u8(0x80).u8(0x9e).u8(0).raw(new Uint8Array(new Float64Array([27200, 545, 13900]).buffer)).bytes();
    expect(G.parseMissionLocation(loc)).toEqual({ index: 0, pos: [27200, 545, 13900] });
  });

  it('reads team and crew records', () => {
    expect(hex(G.teamInviteRecord('Warboy'))).toBe('808c07000000040700576172626f7900');
    expect(hex(G.inviteAnswerRecord('WebRunner'))).toBe('6f030800000000000a0057656252756e6e657200');
    const create = new W().u8(0x80).u8(0x8d).u32(0x02000001).u16(0x0e).u16(4).u32(0);
    sized(create, "WebRunner's Mission Team");
    expect(G.parseTeamCreate(create.bytes())).toEqual({ teamId: 0x02000001, name: "WebRunner's Mission Team" });
    const invite = new W().u8(0x80).u8(0x8f).u16(0x0c).u16(0).raw(new Array(6).fill(0));
    sized(invite, 'WebRunner'); sized(invite, 'Team');
    expect(G.parseTeamInvite(invite.bytes())).toEqual({ inviter: 'WebRunner', team: 'Team' });
    const joined = new W().u8(0x80).u8(0x8e).u32(4102).u32(0x02000001).u16(0x13).u32(4101).u8(4).u16(0);
    sized(joined, 'Team');
    joined.u16(2).u8(0).u32(4101); fixed(joined, 'WebRunner', 33); joined.u8(0).u32(4102); fixed(joined, 'WebScout', 33);
    expect(G.parseTeamJoined(joined.bytes())).toEqual({ teamId: 0x02000001, leader: 4101, name: 'Team', members: [{ charId: 4101, handle: 'WebRunner' }, { charId: 4102, handle: 'WebScout' }] });
    const join = new W().u8(0x70).u8(3).u32(4102).u16(9).u8(1);
    sized(join, 'WebScout');
    expect(G.parseGroupJoin(join.bytes())).toEqual({ type: 3, charId: 4102, handle: 'WebScout' });
    expect(G.parseGroupLeave(new W().u8(0x72).u8(3).u32(4102).bytes())).toEqual({ type: 3, charId: 4102 });
    // a player without a crew (SocialPackets): 80 86 <charId> then zeros
    expect(G.parseCrew(new W().u8(0x80).u8(0x86).u32(4101).raw(new Array(30).fill(0)).bytes())).toEqual({ crewId: 0, name: '', members: [] });
    const crew = new W().u8(0x80).u8(0x86).u32(4101).u32(77).u8(1).u8(0x21).u8(0).u32(4101).u32(0).u32(500).u16(0).u32(0x214).u16(0);
    sized(crew, 'Zion Crew');
    crew.u16(1).u8(0).u32(4101); fixed(crew, 'WebRunner', 32); crew.u8(1); // AddStringWithFixedSized(31) writes 32 bytes
    expect(G.parseCrew(crew.bytes())).toEqual({ crewId: 77, name: 'Zion Crew', members: [{ charId: 4101, handle: 'WebRunner', online: true }] });
  });

  it('names opcodes', () => {
    expect(G.opcodeOf(bytes(0x2e, 0))).toBe(0x2e);
    expect(G.opcodeOf(bytes(0x80, 0x95))).toBe(0x8095);
    expect(G.opcodeOf(bytes(0x81, 0x51))).toBe(0x8151);
  });
});

describe('view attribute updates', () => {
  it('has the table sizes of the object definitions', () => {
    expect(SELF_VIEW_ATTRS).toHaveLength(48);
    expect(PLAYER_VIEW_ATTRS).toHaveLength(36);
    expect(NPC_VIEW_ATTRS).toHaveLength(47);
    expect(SELF_VIEW_ATTRS[27]).toEqual({ name: 'Health', width: 2 });
    expect(PLAYER_VIEW_ATTRS[18]).toEqual({ name: 'Health', width: 2 });
    expect(NPC_VIEW_ATTRS[27]).toEqual({ name: 'Health', width: 2 });
    expect(NPC_VIEW_ATTRS[16]).toEqual({ name: 'MaxHealth', width: 2 });
  });

  it('decodes own-view health, IS and a level-up', () => {
    // PlayerPackets: health 02 00 02 80 80 80 40 <hp>; IS ... 10 <is>
    const s = bytes(0x77, 0x02, 0x00, 0x02, 0x80, 0x80, 0x80, 0x40, 0x9e, 0x00, 0x00, 0x00);
    const u = findAttributeUpdates(s, 2, 0x02, SELF_VIEW_ATTRS);
    expect(u).toHaveLength(1);
    expect(attrUint(u[0].values.get('Health'))).toBe(158);
    // level-up: 80 80 83 <maxHP> <lvl> d4 <ISmax> <IS> <HP> 30 <effect u32> <ctr>
    const lv = new W().u8(2).u8(0).u8(2).u8(0x80).u8(0x80).u8(0x83).u16(600).u8(11).u8(0xd4).u16(220).u16(220).u16(600).u8(0x30).u32(0x28000001).u8(1).bytes();
    const v = findAttributeUpdates(lv, 2, 0x02, SELF_VIEW_ATTRS)[0].values;
    expect([attrUint(v.get('MaxHealth')), attrUint(v.get('Level')), attrUint(v.get('InnerStrengthMax')), attrUint(v.get('InnerStrengthAvailable')), attrUint(v.get('Health'))]).toEqual([600, 11, 220, 220, 600]);
    expect(attrUint(v.get('EffectID'))).toBe(0x28000001);
  });

  it('decodes NPC hits and another player\'s health', () => {
    // Mob.BuildHitUpdate with an effect: <view> 04 80 80 80 c0 <hp> c0 <effect u32> 01 <ctr>
    const npc = new W().u16(17).u8(4).u8(0x80).u8(0x80).u8(0x80).u8(0xc0).u16(4039).u8(0xc0).u32(0x28000002).u8(1).u8(9).bytes();
    const u = findAttributeUpdates(npc, 17, 0x04, NPC_VIEW_ATTRS)[0];
    expect(attrUint(u.values.get('Health'))).toBe(4039);
    expect(attrUint(u.values.get('EffectCounter'))).toBe(9);
    // retail: another player's health 02 80 80 10 0e 06 (Health 18)
    const pl = bytes(0x1f, 0x00, 0x02, 0x80, 0x80, 0x10, 0x0e, 0x06);
    expect(attrUint(findAttributeUpdates(pl, 31, 0x02, PLAYER_VIEW_ATTRS)[0].values.get('Health'))).toBe(0x060e);
    // a set bit beyond the table is not an update
    expect(readAttributeGroups(bytes(0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01, 0, 0, 0, 0), 0, PLAYER_VIEW_ATTRS)).toBeNull();
  });

  it('finds view deletes and reads attribute values', () => {
    expect(findViewDeletes(bytes(0x01, 0x00, 0x01, 0x02, 0x00, 0x11, 0x00, 0x12, 0x00, 0x00, 0x00))).toEqual([0x11, 0x12]);
    expect(attrText(bytes(0x41, 0x67, 0, 0x55))).toBe('Ag');
    expect(hexAttrUint('f401')).toBe(500);
    expect(hexAttrText('57656200000000')).toBe('Web');
  });
});

describe('install readers (synthetic)', () => {
  it('reads a GOB: header, index, Info field offsets and a record', () => {
    const head = new W().raw(new Array(16).fill(0)).u32(7).u32(0x100).u32(0x200).u32(0x300).u32(0x400).u32(2).bytes();
    expect(parseGobHeader(head)).toMatchObject({ version: 7, attrsAt: 0x100, count: 2 });
    const idx = parseGobIndex(new W().u32(abilityKey(215)).u32(0x40).u32(80).u32(4).u32(0x90).u32(60).bytes(), 2);
    expect(idx.get(0x80035c00)).toEqual({ offset: 0x40, size: 80 });
    // two tables: the second has Info/InfoID at 8 and Info/IconID at 12
    const row = (w: W, name: string, type: number, off: number) => w.u32(name.length).str(name).u32(type).u32(off).u32(0);
    const tw = new W().u32(2).u16(1);
    row(tw, 'Other/Thing', 3, 0);
    tw.u16(4);
    row(tw, 'Info/InfoID', 20, 8); row(tw, 'Info/IconID', 19, 12); row(tw, 'Info/MoreInfoID', 20, 4); row(tw, 'Tool/Range', 7, 16);
    const tables = parseInfoFields(tw.bytes());
    expect(tables).toEqual([{ info: -1, icon: -1, more: -1 }, { info: 8, icon: 12, more: 4, range: 16 }]);
    const rec = new W().u32(9).str('TestAbili').u32(1).u32(0).u32(2).u32(0).raw(new Array(10).fill(0))
      .u32(18).u16(0).u16(1).u16(0).u16(0).u32(18)
      .u32(0).u32(0x7c0000e5).u32(0x7c0000e5).u32(0x02000061).i16(16).bytes();
    expect(parseGobRecord(abilityKey(215), rec, tables)).toEqual({ key: abilityKey(215), name: 'TestAbili', table: 1, infoId: 0x7c0000e5, iconId: 0x02000061, moreInfoId: 0x7c0000e5, range: 16 });
  });

  it('reads a string table', () => {
    const w = new W().u32(0xae63c506);
    const put = (id: number, s: string) => { w.u32(id).u32((s.length + 1) * 2); for (const c of s) w.u16(c.charCodeAt(0)); w.u16(0); };
    put(0x010003dd, 'Area'); put(0x7c0000e5, 'Locate Data Node');
    const m = parseSta(w.bytes());
    expect(m.get(0x010003dd)).toBe('Area');
    expect(m.get(0x7c0000e5)).toBe('Locate Data Node');
  });

  it('reads atlas pages and maps world positions', () => {
    const xml = `<ATLAS><ATLAS_PAGE MapID="0xAA000001" Parent="0xAA000000" Header="0xAA000144" ImageID="0x54000170" LowerLeft="-1000 -2000" UpperRight="1000 2000" Threat="3" Metr="12" >
      <ATLAS_EVENT Point1="1 2" /></ATLAS_PAGE></ATLAS>`;
    const [p] = parseAtlas(xml);
    expect(p).toMatchObject({ mapId: 0xaa000001, parent: 0xaa000000, imageId: 0x54000170, lowerLeft: [-1000, -2000], upperRight: [1000, 2000], metr: 12 });
    expect(worldToPage(p, 0, 0)).toEqual([0.5, 0.5]);
    expect(worldToPage(p, -1000, 2000)).toEqual([0, 0]); // north-west corner is the top left
    expect(pageContains(p, 999, -1999)).toBe(true);
    expect(pageContains(p, 1001, 0)).toBe(false);
  });

  it('decodes BC1 and BC3 blocks', () => {
    // BC1: colour0 white, colour1 black, indices all 0 except pixel 1 = 1
    const out = new Uint8ClampedArray(4 * 4 * 4);
    decodeBc(bytes(0xff, 0xff, 0x00, 0x00, 0x04, 0, 0, 0), 4, 4, 'bc1', out);
    expect([...out.subarray(0, 8)]).toEqual([255, 255, 255, 255, 0, 0, 0, 255]);
    // BC3: alpha 255/0 with index 1 (= a1 = 0) on pixel 0; colour block black
    const out3 = new Uint8ClampedArray(64);
    decodeBc(bytes(255, 0, 0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0), 4, 4, 'bc3', out3);
    expect(out3[3]).toBe(0);
    expect(out3[7]).toBe(255);
  });
});
