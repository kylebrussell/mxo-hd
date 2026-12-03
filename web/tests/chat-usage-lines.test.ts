import { describe, expect, it } from 'vitest';
import { runCommand, ROOM_USAGE, roomAndPassword, type CommandHost } from '../src/ui/s8social/commands';
import { friendRefusal, BUDDY_LITERAL } from '../src/ui/parity/buddy-list';
import * as S from '../src/net/social';

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join(' ');

function host(over: Partial<CommandHost> = {}) {
  const sent: string[] = [], sys: string[] = [], friends: string[] = [];
  const h: CommandHost = {
    rpc: (b) => sent.push(hex(b)), chat: () => {}, tell: () => {}, sys: (t) => sys.push(t),
    str: () => undefined, target: () => null, targetByName: () => false, selfName: () => 'WebRunner', position: () => null, lastTeller: () => null,
    emote: () => {}, open: () => {}, trade: () => {}, afk: { on: false }, ...over,
  };
  return { h, sent, sys, friends };
}

describe('#35 room commands: the dormant client.dll cases (0x62256c58..0x622572d2)', () => {
  it('print the stock usage literal when the room or the player is missing, and send nothing', () => {
    const cases: [string, string][] = [
      ['/roomcreate', ROOM_USAGE.create], ['/roomcreate :pw', ROOM_USAGE.create], ['/roomenter', ROOM_USAGE.enter],
      ['/roomleave', ROOM_USAGE.leave], ['/roomdestroy', ROOM_USAGE.destroy],
      ['/roominvite lobby', ROOM_USAGE.invite], ['/roomuninvite', ROOM_USAGE.uninvite], ['/roomkick lobby', ROOM_USAGE.kick],
      ['/roomban lobby', ROOM_USAGE.ban], ['/roomunban', ROOM_USAGE.unban], ['/roomsetowner lobby', ROOM_USAGE.setOwner],
      ['/roomallow lobby', ROOM_USAGE.allow], ['/roomvoice lobby', ROOM_USAGE.giveVoice], ['/roomunvoice lobby', ROOM_USAGE.removeVoice],
    ];
    for (const [line, usage] of cases) {
      const t = host();
      expect(runCommand(line, t.h)).toBe(true);
      expect(t.sys).toEqual([usage]);
      expect(t.sent).toEqual([]);
    }
    expect(ROOM_USAGE.invite).toBe('usage: /roominvite room player');
    expect(ROOM_USAGE.allow).toBe('usage: /roomallowenter room player');
    expect(ROOM_USAGE.create).toBe('usage: /roomcreate room[:password] [topic]');
  });

  it('take the room first, then the player; the record keeps the player first', () => {
    const t = host();
    runCommand('/roominvite lobby WebScout', t.h);
    runCommand('/roomkick lobby WebScout', t.h);
    expect(t.sent).toEqual([hex(S.roomRecord(S.ROOM_OP.invite, 'WebScout', 'lobby')), hex(S.roomRecord(S.ROOM_OP.kick, 'WebScout', 'lobby'))]);
    expect(t.sys).toEqual([]);
  });

  it('split room:password at the first colon; /roomcreate\'s rest is the topic', () => {
    expect(roomAndPassword('lobby:se:cret')).toEqual(['lobby', 'se:cret']);
    expect(roomAndPassword('lobby')).toEqual(['lobby', '']);
    const t = host();
    runCommand('/roomcreate lobby:pw a quiet room', t.h);
    runCommand('/roomenter lobby:pw', t.h);
    expect(t.sent).toEqual([
      hex(S.roomRecord(S.ROOM_OP.create, 'lobby', 'a quiet room', 'pw')), hex(S.roomRecord(S.ROOM_OP.enter, 'lobby', 'pw')),
      hex(S.roomRecord(S.ROOM_OP.enter, 'lobby', 'pw')),
    ]);
  });

  it('/room says nothing without text (0x6223eba0)', () => {
    const t = host();
    runCommand('/room', t.h); runCommand('/room lobby', t.h); runCommand('/room lobby   ', t.h);
    expect(t.sys).toEqual([]); expect(t.sent).toEqual([]);
    runCommand('/room lobby hi all', t.h);
    expect(t.sent).toEqual([hex(S.roomChatRecord('lobby', 'hi all'))]);
  });
});

describe('#35 /invite and /friend', () => {
  it('/invite with no name and no target prints nothing (0x62215a90 returns on an empty name)', () => {
    const invited: string[] = [];
    const t = host({ invite: (n) => invited.push(n) });
    runCommand('/invite', t.h);
    expect(t.sys).toEqual([]); expect(invited).toEqual([]);
    const u = host({ invite: (n) => invited.push(n), target: () => ({ view: 9, spawn: 1, name: 'WebScout', kind: 'player' }) });
    runCommand('/invite', u.h);
    expect(invited).toEqual(['WebScout']);
  });

  it('/friend goes through the host\'s refusals', () => {
    const got: string[] = [];
    const t = host({ friend: (n) => got.push(n) });
    runCommand('/friend', t.h); runCommand('/friend WebScout', t.h);
    expect(got).toEqual(['', 'WebScout']);
    expect(t.sys).toEqual([]);
  });

  it('friendRefusal: empty, yourself, already listed (0x622513d0)', () => {
    const buddies = new Map([['WebScout', { online: true, status: 4 }]]);
    expect(friendRefusal('', 'WebRunner', buddies)).toBe('You must specify a name to add to your contact list.');
    expect(friendRefusal('  ', 'WebRunner', buddies)).toBe(BUDDY_LITERAL.friendEmpty);
    expect(friendRefusal('webrunner', 'WebRunner', buddies)).toBe("You can't add yourself to your contacts list!");
    expect(friendRefusal('webscout', 'WebRunner', buddies)).toBe('webscout is already in your contact list.');
    expect(friendRefusal('WebWatcher', 'WebRunner', buddies)).toBeNull();
  });
});
