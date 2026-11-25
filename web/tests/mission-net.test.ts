import { describe, expect, it } from 'vitest';
import { W } from './synth';
import * as M from '../src/net/mission';

// Every fixture is synthetic, written the way mxo-hd's builders write them (MissionPackets.cs, InventoryPackets.cs,
// ProgressionPackets.cs, PacketsUtils.createTeleportPacket). No captures are used.
const sized = (w: W, s: string) => w.u16(s.length + 1).str(s).u8(0);
const f64 = (w: W, v: number) => { const d = new DataView(new ArrayBuffer(8)); d.setFloat64(0, v, true); return w.raw(new Uint8Array(d.buffer)); };
const hexOf = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');

describe('client mission records', () => {
  it('writes the list, info, accept and abort requests', () => {
    expect(hexOf(M.missionListRequest(0x28, 1))).toBe('80 94 28 00 01');
    expect(hexOf(M.missionInfoRequest(0x29, 1, 2))).toBe('80 98 29 00 01 00 01 02 00');
    expect(hexOf(M.missionAcceptRequest(0x2a))).toBe('80 9b 2a 00 01');
    expect(hexOf(M.missionAbortRequest())).toBe('80 a6');
  });
  it('writes the object uses (talk, get, give, open) and the static door use', () => {
    expect(hexOf(M.useRecord(0x31, 0x0105, M.USE.talk))).toBe('80 c7 31 00 05 01 09 00');
    expect(hexOf(M.useRecord(0x31, 5, M.USE.get))).toBe('80 c7 31 00 05 00 0d 00');
    expect(hexOf(M.useRecord(0x31, 5, M.USE.give))).toBe('80 c7 31 00 05 00 0e 00');
    expect(hexOf(M.staticUse(0x19500130))).toBe('80 c8 30 01 50 19 03 00');
    expect(hexOf(M.giveItemToNpc(0x60, 0x31, 5))).toBe('66 60 31 00 05 00');
    expect(hexOf(M.modalAnswer(0x1234, true))).toBe('81 90 34 12 00 00 01');
  });
});

describe('mission offers', () => {
  it('reads the list header, entries and end (Tyndall)', () => {
    const head = new W().u8(0x80).u8(0x95).u32(0).u16(7).u16(2).u8(0).u8(1).u32(2000).u32(0xb4000031).u32(0x28000cc0).bytes();
    expect(M.parseListHeader(head)).toEqual({ status: 0, txn: 7, count: 2, preview: 0, org: 1, contact: 2000, nameId: 0xb4000031, portrait: 0x28000cc0 });
    const entry = sized(new W().u8(0x80).u8(0x96).u16(7).u16(1).u16(0x0f).u8(1).u32(2000).u8(0).u8(0), 'Courier').bytes();
    expect(M.parseListEntry(entry)).toEqual({ txn: 7, index: 1, org: 1, contact: 2000, chained: 0, plot: false, title: 'Courier' });
    const story = sized(new W().u8(0x80).u8(0x96).u16(7).u16(0).u16(0x0f).u8(1).u32(2000).u8(0).u8(1), 'Welcome to the Matrix').bytes();
    expect(M.parseListEntry(story)!.plot).toBe(true);
    expect(M.parseListEnd(new Uint8Array([0x80, 0x97, 7, 0]))).toBe(7);
    expect(M.parseListHeader(new Uint8Array([0x80, 0x95, 0]))).toBeNull();
  });

  it('reads the info of an org contact mission (fixed block, then the description)', () => {
    const w = new W().u8(0x80).u8(0x99).u32(0).u16(9).u16(0x2f).u16(1).u16(0).u8(2).f32(15800).f32(15800);
    for (let i = 0; i < 9; i++) w.u8(0);
    w.u32(2000).u32(0xb4000031).u32(0x28000cc0);
    w.raw([0x42, 0, 0, 1, 0, 0, 2, 0, 0x0d, 0, 0x13, 0, 2, 0, 2, 3, 2, 0, 0xff, 0xff, 0xfd, 0xff]);
    sized(w, 'Carry a data disk between two Zion couriers.');
    const i = M.parseMissionInfo(w.bytes())!;
    expect(i).toMatchObject({ txn: 9, org: 1, difficulty: 2, contact: 2000, nameId: 0xb4000031, portrait: 0x28000cc0, title: null, description: 'Carry a data disk between two Zion couriers.' });
    expect(i.firstDistance).toBeCloseTo(15800);
  });

  it('reads the info of a neighbourhood contact mission (org 0: the title, 01 00 0a 00, the description)', () => {
    const title = 'Unhealthy Competition';
    const w = new W().u8(0x80).u8(0x99).u32(0).u16(0).u16(0x2f).u16(0).u16(0).u8(1).f32(100).f32(200);
    for (let i = 0; i < 9; i++) w.u8(0);
    w.u32(47).u32(0xb400004b).u32(0x0a001188).u16(0x2f + 2 + title.length + 1 + 4).u8(0);
    sized(w, title).raw([1, 0, 0x0a, 0]);
    sized(w, 'Rough up a rival.');
    expect(M.parseMissionInfo(w.bytes())).toMatchObject({ org: 0, contact: 47, title, description: 'Rough up a rival.' });
  });
});

describe('the active mission', () => {
  /** MissionPackets.BuildMissionSetName (with a contact). */
  function setName(title: string, templates: number[]) {
    const emptyOffset = 0x2b + 2 + title.length + 1;
    const w = new W().u8(0x80).u8(0x9c).u32(0).u16(0x31).u16(0x2b).u16(1).u16(3)
      .u8(2).u32(2000).u32(0xb4000031).u32(0x28000cc0).u32(0x26000014).u32(0x28000a70).raw([1, 0, 0])
      .u16(emptyOffset + 3).u16(emptyOffset).u8(0);
    sized(w, title); sized(w, '');
    w.u16(templates.length);
    for (const t of templates) w.u32(t);
    return w.bytes();
  }
  it('reads the accept (80 9c): title, instance, contact and template', () => {
    expect(M.parseMissionAccept(setName('Courier', [20001]))).toEqual({ txn: 0x31, org: 1, instance: 3, contact: 2000, nameId: 0xb4000031, portrait: 0x28000cc0, title: 'Courier', templates: [20001] });
  });

  it('reads the waypoint and its door static (80 9e)', () => {
    const w = new W().u8(0x80).u8(0x9e).u8(0);
    f64(w, 59600); f64(w, 2545); f64(w, 31300);
    w.raw([1, 0, 0, 0, 0x30, 0x01, 0x50, 0x19]);
    expect(M.parseWaypoint(w.bytes())).toEqual({ index: 0, pos: [59600, 2545, 31300], door: 0x19500130 });
  });

  it('reads objectives open and done (80 a0)', () => {
    const open = sized(new W().u8(0x80).u8(0xa0).u8(1).u16(6).u8(0), 'Talk to Leto').bytes();
    const done = sized(new W().u8(0x80).u8(0xa0).u8(2).u16(6).u8(1), 'Get the data disk from Leto').bytes();
    expect(M.parseObjective(open)).toEqual({ goal: 1, state: M.OBJECTIVE.open, text: 'Talk to Leto' });
    expect(M.parseObjective(done)).toEqual({ goal: 2, state: M.OBJECTIVE.done, text: 'Get the data disk from Leto' });
  });

  it('reads the briefing (80 a3): sector, area points and text', () => {
    const w = new W().u8(0x80).u8(0xa3).raw([0x30, 0x00, 0x01, 0x00, 0x95, 0x01, 0x05, 0, 0, 0, 0x01, 0, 0, 0, 0x3c, 0x00]);
    [59700, 145, 33600, 59800, 145, 33100].forEach((v) => w.f32(v));
    w.raw([0, 0, 0, 0, 0, 0]);
    sized(w, 'Welcome to the Matrix, WebRunner!');
    const b = M.parseBriefing(w.bytes())!;
    expect(b.sector).toBe(405);
    expect(b.areaA).toEqual([59700, 145, 33600]);
    expect(b.areaB).toEqual([59800, 145, 33100]);
    expect(b.text).toBe('Welcome to the Matrix, WebRunner!');
  });

  /** MissionPackets.BuildDialog. */
  function dialog(image: number, nameId: number, stringId: number, flag: number, speaker: string, text: string) {
    const w = new W().u8(0x80).u8(0xa1).u32(image).u32(nameId).u16(0x14).u32(stringId).u16(0x14 + 2 + speaker.length + 1).u8(1).u8(flag);
    sized(w, speaker); sized(w, text);
    return w.bytes();
  }
  it('reads dialogue (80 a1): an NPC line, and the operator line given as a client string', () => {
    expect(M.parseDialogue(dialog(0x2800121f, 0, 0, 0, 'Leto', 'Here is the disk.'))).toEqual({ portrait: 0x2800121f, nameId: 0, textId: 0, display: 1, clientString: false, speaker: 'Leto', text: 'Here is the disk.' });
    expect(M.parseDialogue(dialog(0x28000a70, 0x26000014, M.MISSION_STRINGS.goalsCompleteLeave, 1, '', ''))).toMatchObject({ nameId: 0x26000014, textId: 0x2600000c, clientString: true, speaker: '', text: '' });
  });

  it('reads the mission end (80 a2): complete with rewards, and the abort', () => {
    const w = new W().u8(0x80).u8(0xa2).u8(0).u16(1).u16(0).u32(557).u32(21000).u32(3000).raw([0, 0, 0, 0, 0, 0]).u8(7);
    expect(M.parseMissionEnd(w.bytes())).toEqual({ status: 0, kills: 1, teamKills: 0, seconds: 557, info: 21000, exp: 3000, contactMask: 7 });
    const abort = Uint8Array.from('80a20800000000b4658db5000000000000000000000000000000'.match(/../g)!.map((x) => parseInt(x, 16)));
    expect(M.parseMissionEnd(abort)!.status).toBe(M.END_STATUS.aborted);
  });

  it('reads the mission item (5e with the key | 0x80), and not an ordinary item', () => {
    const item = new W().u8(0x5e).u16(0x60).u32(6831).u8(0).u16(3).u8(0x82).u16(1).bytes();
    expect(M.parseMissionItem(item)).toEqual({ slot: 0x60, goid: 6831, element: 0, instance: 3, key: 2 });
    const plain = Uint8Array.from([0x5e, 0, 0, 0xc1, 0x09, 0, 0, 0, 0, 0, 0x10, 1]);
    expect(M.parseMissionItem(plain)).toBeNull();
  });

  it('finds the own-view mission key (accept and clear) in a view list', () => {
    expect(M.findMissionKey(Uint8Array.from([0x02, 0x00, 0x02, 0x80, 0x40, 0x00, 0x03, 0x00, 0x02]))).toEqual({ instance: 3, cleared: false });
    expect(M.findMissionKey(Uint8Array.from([0x02, 0x00, 0x02, 0x80, 0x40, 0x00, 0x00, 0x00, 0x00]))).toEqual({ instance: 0, cleared: true });
    expect(M.findMissionKey(Uint8Array.from([0x02, 0x00, 0x02, 0x80, 0x80, 0x80, 0x10]))).toBeNull();
  });

  it('finds the own-view teleport (02 00 01 1c) in a view list', () => {
    const w = new W().u16(2).u8(0x01).u8(0x1c).u8(5).u16(0x395).u16(28).u16(0xffff).u8(0x40).f32(23828).f32(2495).f32(13984).u32(123456);
    expect(M.findTeleport(w.bytes())).toEqual({ id: 5, sector: 0x395, region: 28, polygon: 0xffff, yaw: 0x40, pos: [23828, 2495, 13984], time: 123456 });
    // Behind another entry in the same list.
    const list = new Uint8Array([0x31, 0x00, 0x01, ...w.bytes()]);
    expect(M.findTeleport(list)!.pos).toEqual([23828, 2495, 13984]);
    expect(M.findTeleport(new Uint8Array([0x02, 0x00, 0x01, 0x1c]))).toBeNull();
  });

  it('finds the own-view level up', () => {
    const w = new W().u16(2).raw([0x02, 0x80, 0x80, 0x83]).u16(560).u8(11).u8(0xd4).u16(230).u16(230).u16(560).u8(0x30).u32(0x12345).u8(2);
    expect(M.findLevelUp(w.bytes())).toEqual({ level: 11, maxHealth: 560, health: 560, maxIS: 230, is: 230 });
  });

  it('reads the container loot window (81 19), the modal prompt (81 8f) and the mission teleport (81 99)', () => {
    const loot = new W().u8(0x81).u8(0x19).u32(0x76000287).u16(0x10).u32(0).u8(5).u16(0x1d7).u8(2).u16(1).u32(0x02d70105).u32(6831).bytes();
    expect(M.parseLoot(loot)).toEqual({ titleId: 0x76000287, info: 0, element: 5, instance: 0x1d7, key: 2, items: [{ data: 0x02d70105, goid: 6831 }] });
    const modal = sized(new W().u8(0x81).u8(0x8f).u32(0).u32(0x88000015).u16(0x1c).u32(3).u32(0xc2000005).u32(0xc2000001).u32(0), '').bytes();
    expect(M.parseModal(modal)).toEqual({ portrait: 0, stringId: 0x88000015, message: 3, left: 0xc2000005, right: 0xc2000001, text: '' });
    const tp = new W().u8(0x81).u8(0x99);
    f64(tp, 1); f64(tp, 2); f64(tp, 3);
    tp.f32(0).f32(0).f32(0).f32(1);
    expect(M.parseMissionTeleport(tp.bytes())).toEqual({ pos: [1, 2, 3], quat: [0, 0, 0, 1] });
  });
});
