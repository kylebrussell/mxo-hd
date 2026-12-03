import { describe, expect, it } from 'vitest';
import { danceStance, runCommand, type CommandHost } from '../src/ui/s8social/commands';
import { nearestHardlineText, nearestOf } from '../src/ui/parity/hardline-waypoint';

describe('/danceN (client.dll 0x622235e0)', () => {
  it('sends stance 0x11 + N - 1 for N 1..5, a random one of them for /dance', () => {
    expect(['dance1', 'dance2', 'dance3', 'dance4', 'dance5'].map((w) => danceStance(w))).toEqual([0x11, 0x12, 0x13, 0x14, 0x15]);
    expect(danceStance('dance', () => 0)).toBe(0x11);
    expect(danceStance('dance', () => 0.999)).toBe(0x15);
  });
});

describe('/hardline (client.dll 0x621c6930)', () => {
  it("says the Operator's line", () => {
    expect(nearestHardlineText('Mara Central')).toBe("The closest synchronized hardline is Mara Central.  I've created a waypoint for you to follow.");
    // st_hardlinenames "District.Name" is split at its first '.' (0x621c6a08)
    expect(nearestHardlineText('Richland.Mara (Central)')).toBe("The closest synchronized hardline is Mara (Central) in Richland.  I've created a waypoint for you to follow.");
    expect(nearestHardlineText('X.A$&B')).toBe("The closest synchronized hardline is A$&B in X.  I've created a waypoint for you to follow.");
  });
  it('picks the nearest booth', () => {
    const list = [{ name: 'a', pos: [0, 0, 1000] }, { name: 'b', pos: [100, 0, 0] }];
    expect(nearestOf(list, [0, 0, 0])?.name).toBe('b');
    expect(nearestOf([], [0, 0, 0])).toBeNull();
  });
});

describe('#35 stock lines for /target and blank chat lines', () => {
  const host = (names: string[] = []) => {
    const sys: string[] = [], said: string[] = [], targeted: string[] = [];
    const h: CommandHost = {
      rpc: () => {}, chat: (t, c) => said.push(`${c}:${t}`), tell: (who, t) => said.push(`tell ${who}:${t}`), sys: (t) => sys.push(t),
      str: (id) => (id === 0x600000d8 ? 'Not a valid target.' : undefined), target: () => null,
      targetByName: (n) => { const hit = names.find((x) => x.toLowerCase() === n.toLowerCase()); if (hit) targeted.push(hit); return !!hit; },
      selfName: () => 'WebRunner', position: () => null, lastTeller: () => null, emote: () => {}, open: () => {}, trade: () => {}, afk: { on: false },
    };
    return { h, sys, said, targeted };
  };
  it('/target: nothing without a name, "Not a valid target." on a miss (client.dll 0x62259ac8)', () => {
    const t = host(['WebWatcher']);
    runCommand('/target', t.h);
    runCommand('/target   ', t.h);
    expect(t.sys).toEqual([]);
    runCommand('/target Nobody', t.h);
    expect(t.sys).toEqual(['Not a valid target.']);
    runCommand('/target webwatcher', t.h);
    expect(t.sys).toHaveLength(1);
    expect(t.targeted).toEqual(['WebWatcher']);
  });
  it('blank /say /shout /t /tc /cc /fc send and print nothing (0x62249b30)', () => {
    const t = host();
    for (const l of ['/say', '/s   ', '/shout', '/t', '/tell WebScout', '/t WebScout   ', '/tc', '/cc', '/fc  ']) runCommand(l, t.h);
    expect(t.sys).toEqual([]);
    expect(t.said).toEqual([]);
    runCommand('/say hi', t.h);
    runCommand('/t WebScout hi there', t.h);
    expect(t.said).toEqual([`${0x10}:hi`, 'tell WebScout:hi there']);
  });
});
