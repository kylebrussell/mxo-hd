/**
 * Web social windows parity tests:
 *  - Packet parsers (7d, 7e, 74, 7b, 80 f5) and stock refusal text mapping (6f 01/02/03, 80 85, 80 81, 74)
 *  - SocialModel lifecycle (70 02, 72 02, 72 02 0, 77 02 cascading crew+faction clear, 7d, 7e, 73 own-crew eject, 74, 80 81, 80 85, 80 f5, localLeave)
 *  - HudState remote OtherViewUpdate CrewID/FactionID/MissionTeamID tracking and 77 03 / 75 03 / 72 03 lifecycle
 */
import { describe, expect, it } from 'vitest';
import { W } from './synth';
import * as S from '../src/net/social';
import { SocialModel } from '../src/ui/s8social/model';
import { HudState } from '../src/ui/state';

const sized = (w: W, s: string) => w.u16(s.length + 1).str(s).u8(0);
const fixedExact = (w: W, s: string, len: number) => {
  w.str(s);
  for (let i = s.length; i < len; i++) w.u8(0);
  return w;
};

function fakeClient() {
  const listeners = new Set<(e: any) => void>();
  const client: any = {
    open: true,
    rpcs: [] as { src: string; bytes: Uint8Array; at: number }[],
    views: [] as { src: string; bytes: Uint8Array; at: number }[],
    creations: [] as any[],
    on(fn: (e: any) => void) { listeners.add(fn); return () => listeners.delete(fn); },
    emitRpc(bytes: Uint8Array, at = 100) {
      client.rpcs.push({ src: 'self', bytes, at });
      for (const fn of listeners) fn({ t: 'rpc', src: 'self' });
    },
    emitView(bytes: Uint8Array, at = 100) {
      client.views.push({ src: 'self', bytes, at });
      for (const fn of listeners) fn({ t: 'view', src: 'self' });
    },
    emitCreation(ev: any) {
      client.creations.push(ev);
      for (const fn of listeners) fn(ev);
    },
  };
  return client;
}

describe('social packet decoders (7d, 7e, 74, 7b, 80 f5) and refusal text', () => {
  it('decodes 7d FactionCrewAdded, 7e FactionCrewCaptain, 74 FactionRemoveFailed, 7b FactionCreateError, 80 f5 FactionName', () => {
    const added = new W().u8(0x7d).u32(9372);
    fixedExact(added, 'QALifeCrew', 39);
    added.u32(4102);
    fixedExact(added, 'WebScout', 32);
    added.u8(1).u8(5);
    expect(S.parseFactionCrewAdded(added.bytes())).toEqual({
      crewId: 9372, name: 'QALifeCrew', master: 4102, masterHandle: 'WebScout', online: true, rank: 5,
    });

    const cap = new W().u8(0x7e).u32(9372).u32(4101);
    fixedExact(cap, 'WebRunner', 32);
    cap.u8(1);
    expect(S.parseFactionCrewCaptain(cap.bytes())).toEqual({
      crewId: 9372, master: 4101, masterHandle: 'WebRunner', online: true,
    });

    const remFail = new W().u8(0x74).u32(9372).u32(0x0d000014).bytes();
    expect(S.parseFactionRemoveFailed(remFail)).toEqual({ crewId: 9372, status: 0x0d000014 });

    const createErr = sized(new W().u8(0x7b).u16(7).u32(1), 'BadFaction').bytes();
    expect(S.parseFactionCreateError(createErr)).toEqual({ status: 1, name: 'BadFaction' });

    const facName = new W().u8(0x80).u8(0xf5).u32(9371);
    fixedExact(facName, 'QALifeFaction', 43);
    expect(S.parseFactionName(facName.bytes())).toEqual({ factionId: 9371, name: 'QALifeFaction' });
  });

  it('maps stock refusal status codes across 6f 01/02/03, 80 85, 80 81, and 74', () => {
    expect(S.groupRefusalText(S.GROUP.faction, 0x0d000010, 'QAFriend')).toContain('only invite captains of crews with the same alignment');
    expect(S.groupRefusalText(S.GROUP.faction, 0x0d000013, 'QAFar')).toContain('in combat');
    expect(S.groupRefusalText(S.GROUP.faction, 0x0d00000d, 'QAFar')).toContain('already a member of a faction');
    expect(S.groupRefusalText(S.GROUP.crew, 0x0d000028, 'WebWatcher', undefined, 'invite')).toContain('does not have enough reputation in your organization');
    expect(S.groupRefusalText(S.GROUP.crew, 0x0d000028, '', undefined, 'create')).toContain('target does not have enough reputation');
    expect(S.groupRefusalText(S.GROUP.crew, 0x1800000b, '', undefined, 'create')).toContain('do not have enough reputation');
    expect(S.groupRefusalText(S.GROUP.crew, 0x0d00001d, '', undefined, 'invite')).toBe('Your crew is full.');
    expect(S.groupRefusalText(S.GROUP.faction, 0x0d000015, '', undefined, 'rank')).toContain('illegal rank configuration');
    expect(S.groupRefusalText(S.GROUP.team, 0x0d000030, 'WebScout')).toContain('already on a mission team');
  });
});

describe('SocialModel lifecycle parity', () => {
  it('handles 77 02 cascading crew+faction clear without bogus team boot line, 72 02 0 input-lock release, and 7d/7e/73/80 81/80 f5', () => {
    const client = fakeClient();
    const model = new SocialModel(client, () => ({ charId: 4101, name: 'WebRunner' }));

    // 80 85 status 0 sets founder crew
    const created = sized(new W().u8(0x80).u8(0x85).u32(9372).u16(13).u8(1).u32(0), 'QALifeCrew').bytes();
    client.emitRpc(created, 10);
    expect(model.crew?.crewId).toBe(9372);
    expect(model.crew?.captain).toBe(4101);

    // 70 02 adds member and prints stock join notice
    const joined = sized(new W().u8(0x70).u8(2).u32(4102).u16(9).u8(0), 'WebScout').bytes();
    client.emitRpc(joined, 20);
    expect(model.crew?.members.map((m) => m.handle)).toEqual(['WebRunner', 'WebScout']);
    expect(model.notices.at(-1)?.text).toBe('WebScout has joined the crew.');

    // 7c mode 1 + mode 2 populates faction & factionNames cache
    const f1 = new W().u8(0x7c).u32(4101).u32(9371).raw([1, 0, 0, 1, 0x0f, 0, 52, 0]).u8(1);
    fixedExact(f1, 'QALifeFaction', 43);
    f1.u32(4101).u32(500);
    client.emitRpc(f1.bytes(), 30);
    const f2 = new W().u8(0x7c).u32(4101).u32(9371).raw([2, 0, 1, 2, 0x0f, 0]).u16(81).u32(9372);
    fixedExact(f2, 'QALifeCrew', 39);
    f2.u32(4101);
    fixedExact(f2, 'WebRunner', 32);
    f2.u8(1).u8(1);
    client.emitRpc(f2.bytes(), 31);
    expect(model.faction?.name).toBe('QALifeFaction');
    expect(model.factionNames.get(9371)).toBe('QALifeFaction');

    // 7d adds a second crew incrementally without duplicates
    const addCrew = new W().u8(0x7d).u32(9373);
    fixedExact(addCrew, 'QAPeerCrew', 39);
    addCrew.u32(4201);
    fixedExact(addCrew, 'WebWatcher', 32);
    addCrew.u8(1).u8(5);
    client.emitRpc(addCrew.bytes(), 40);
    expect(model.faction?.crews.map((c) => c.crewId)).toEqual([9372, 9373]);
    expect(model.notices.at(-1)?.text).toBe('QAPeerCrew has joined the faction.');

    // 7e updates peer crew captain live
    const capUpdate = new W().u8(0x7e).u32(9373).u32(4202);
    fixedExact(capUpdate, 'NewCap', 32);
    capUpdate.u8(1);
    client.emitRpc(capUpdate.bytes(), 50);
    expect(model.faction?.crews.find((c) => c.crewId === 9373)?.masterHandle).toBe('NewCap');

    // 80 81 rank refused queues stock OK dialog
    const rankRef = new W().u8(0x80).u8(0x81).u32(9373).u8(1).u32(0x0d000015).bytes();
    client.emitRpc(rankRef, 60);
    expect(model.dialogs.at(-1)?.text).toContain('illegal rank configuration');

    // 72 02 00 00 00 00 (ReleaseCrewRosterInput) is silent and keeps roster intact
    const noticesBefore = model.notices.length;
    client.emitRpc(new Uint8Array([0x72, 0x02, 0, 0, 0, 0]), 70);
    expect(model.crew?.members.length).toBe(2);
    expect(model.notices.length).toBe(noticesBefore);

    // 77 02 clears BOTH crew and faction, emitting stock notices and NEVER "booted from your team"
    const mark = model.notices.length;
    client.emitRpc(new Uint8Array([0x77, 0x02]), 80);
    expect(model.crew).toBeNull();
    expect(model.faction).toBeNull();
    const after = model.notices.slice(mark).map((n) => n.text);
    expect(after).toEqual(['You are no longer a member of the crew!', 'You are no longer a member of the faction!']);
    expect(after.join('\n')).not.toContain('booted from your team');

    // 80 f5 caches an external faction name
    const fn = new W().u8(0x80).u8(0xf5).u32(9999);
    fixedExact(fn, 'OtherFaction', 43);
    client.emitRpc(fn.bytes(), 90);
    expect(model.factionNames.get(9999)).toBe('OtherFaction');
  });

  it('clears faction when 73 removes our own crew and supports localLeave(crew)', () => {
    const client = fakeClient();
    const model = new SocialModel(client, () => ({ charId: 4101, name: 'WebRunner' }));
    model.crew = { crewId: 9372, org: 1, captain: 4101, firstMate: 0, money: 0, name: 'MyCrew', members: [{ charId: 4101, handle: 'WebRunner', online: true }] };
    model.faction = { factionId: 9371, name: 'MyFac', alignment: 1, master: 4999, money: 0, crews: [{ crewId: 9372, name: 'MyCrew', master: 4101, masterHandle: 'WebRunner', online: true, rank: 5 }] };

    // 73 with our own crewId clears model.faction
    client.emitRpc(new W().u8(0x73).u32(9372).bytes(), 10);
    expect(model.faction).toBeNull();

    // localLeave(crew) clears crew immediately (matching client.dll 71 02 sender)
    model.localLeave(S.GROUP.crew, 20);
    expect(model.crew).toBeNull();
  });
});

describe('HudState remote group view updates and team disband/leader parity', () => {
  it('updates remote player CrewID and FactionID on OtherViewUpdate and clears team on 77 03', () => {
    const client = fakeClient();
    const state = new HudState(client);
    state.self.charId = 4101;
    state.self.name = 'WebRunner';

    client.emitCreation({
      t: 'creation', src: 'self', view: 5, spawn: 1, goid: 12, name: 'WebScout',
      attrs: { CharacterName: '57656253636f757400', CrewID: '00000000', FactionID: '00000000' },
    });
    expect(state.entities.get(5)?.crewId).toBe(0);
    expect(state.entities.get(5)?.factionId).toBe(0);

    // Server OtherViewUpdate: view 5, part 02, groups: 80 80 c0 <FactionID 9371> 80 02 <CrewID 9372>
    const setIds = new W().u16(5).u8(0x02).raw([0x80, 0x80, 0xc0]).u32(9371).raw([0x80, 0x02]).u32(9372).bytes();
    client.emitView(setIds, 10);
    expect(state.entities.get(5)?.factionId).toBe(9371);
    expect(state.entities.get(5)?.crewId).toBe(9372);

    // Clear both back to 0
    const clearIds = new W().u16(5).u8(0x02).raw([0x80, 0x80, 0xc0]).u32(0).raw([0x80, 0x02]).u32(0).bytes();
    client.emitView(clearIds, 20);
    expect(state.entities.get(5)?.factionId).toBe(0);
    expect(state.entities.get(5)?.crewId).toBe(0);

    // Team lifecycle: 80 8d create -> 75 03 promote -> 72 03 0 silent -> 77 03 disband clears team
    state.team = { teamId: 77, name: 'Team', leader: 4101, members: new Map([[4101, 'WebRunner'], [4102, 'WebScout']]) };
    state.self.teamId = 77;
    client.emitRpc(new W().u8(0x75).u8(3).u32(4102).bytes(), 30);
    expect(state.team?.leader).toBe(4102);

    const chatBefore = state.chat.length;
    client.emitRpc(new Uint8Array([0x72, 0x03, 0, 0, 0, 0]), 40);
    expect(state.chat.length).toBe(chatBefore);
    expect(state.team?.members.size).toBe(2);

    client.emitRpc(new Uint8Array([0x77, 0x03]), 50);
    expect(state.team).toBeNull();
    expect(state.self.teamId).toBe(0);
  });
});
