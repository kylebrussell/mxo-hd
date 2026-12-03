import { describe, expect, it } from 'vitest';
import * as CC from '../src/ui/parity/combat-commands';
import { runCommand, type CommandHost } from '../src/ui/s8social/commands';

function host(over: Partial<CC.CombatCommandHost> = {}) {
  const lines: string[] = [], rpcs: number[][] = [], casts: [number, number][] = [], faced: number[][] = [], calls: string[] = [];
  let target: number | null = null;
  const ents: CC.CmdEntity[] = [
    { view: 10, spawn: 3, kind: 'npc', name: 'Far Thug', pos: [4000, 0, 0] },
    { view: 11, spawn: 4, kind: 'npc', name: 'Near Thug', pos: [0, 0, 900] },
    { view: 12, spawn: 5, kind: 'npc', name: 'Corpse', pos: [0, 0, 100], dead: true },
    { view: 13, spawn: 6, kind: 'npc', name: 'Contact', pos: [0, 0, 50] },
    { view: 14, spawn: 7, kind: 'npc', name: 'Out Of Range', pos: [6000, 0, 0] },
    { view: 20, spawn: 9, kind: 'player', name: 'WebWatcher', pos: [300, 0, 0] },
    { view: 30, spawn: 1, kind: 'object', name: '', pos: [0, 0, 250] },
  ];
  const h: CC.CombatCommandHost = {
    sys: (t) => lines.push(t), str: () => undefined, rpc: (b) => rpcs.push([...b]),
    self: () => ({ view: 2, name: 'Me', feet: [0, 0, 0] }), entities: () => ents,
    target: () => target, setTarget: (v) => { target = v; },
    hostile: (e) => e.kind === 'npc' && e.view !== 13,
    engage: () => calls.push('engage'), fire: () => calls.push('fire'),
    pane: () => 2, castSlot: (p, s) => casts.push([p, s]), face: (p) => faced.push([...p]),
    ...over,
  };
  return { h, lines, rpcs, casts, faced, calls, ents, get target() { return target; }, set target(v) { target = v; } };
}

describe('/targetenemy (client.dll 0x622380b0)', () => {
  it('targets the nearest living hostile within 5000, skipping friends and the dead', () => {
    const t = host();
    CC.targetEnemy(t.h);
    expect(t.target).toBe(11);
    expect(t.lines).toEqual([]);
  });
  it('says "No enemy target in range." and keeps the target', () => {
    const t = host({ hostile: () => false });
    t.target = 20;
    CC.targetEnemy(t.h);
    expect(t.lines).toEqual(['No enemy target in range.']);
    expect(t.target).toBe(20);
  });
});

describe('/assist (0x62258ebe)', () => {
  it('refuses no target and yourself, else sends 81 50 <view u16> <spawn u8> 00', () => {
    const t = host();
    CC.assist(t.h, '');
    CC.assist(t.h, 'me');
    CC.assist(t.h, 'Nobody');
    expect(t.lines).toEqual(['Not a valid target.', 'You cannot assist yourself.', 'Not a valid target.']);
    CC.assist(t.h, 'webwatcher');
    t.target = 11;
    CC.assist(t.h, '');
    expect(t.rpcs).toEqual([[0x81, 0x50, 20, 0, 9, 0], [0x81, 0x50, 11, 0, 4, 0]]);
  });
});

describe('/range (0x6225949c)', () => {
  it('rounds the distance up to metres; no target is "Not a valid target."', () => {
    const t = host();
    CC.range(t.h);
    t.target = 20; CC.range(t.h);
    t.target = 11; CC.range(t.h);
    t.target = 30; CC.range(t.h);
    expect(t.lines).toEqual(['Not a valid target.', '[WebWatcher] is 3 meters away.', '[Near Thug] is 9 meters away.', '[object] is 3 meters away.']);
  });
});

describe('/face (0x622590f7)', () => {
  it('turns toward the target, refuses a hostile player, ignores no target', () => {
    const t = host({ hostile: (e) => e.kind === 'player' });
    CC.face(t.h);
    t.target = 11; CC.face(t.h);
    t.target = 20; CC.face(t.h);
    expect(t.faced).toEqual([[0, 0, 900]]);
    expect(t.lines).toEqual(['This command does not work on hostile players.']);
  });
});

describe('/use (0x6225935c -> 0x62261490)', () => {
  it('casts slot N of page M (both 1-based), else of the shown page; out of range does nothing', () => {
    const t = host();
    CC.useSlot(t.h, '1');
    CC.useSlot(t.h, '10 20');
    CC.useSlot(t.h, '');
    CC.useSlot(t.h, '11');
    CC.useSlot(t.h, '0');
    CC.useSlot(t.h, '1 21');
    CC.useSlot(t.h, 'x');
    expect(t.casts).toEqual([[2, 0], [19, 9]]);
    expect(t.lines).toEqual([]);
  });
});

describe('/loc (0x62259647)', () => {
  it('prints X/Y/Z in metres (x * 0.01 + 0.5, truncated) and the zone line when known', () => {
    expect(CC.locLines([17020, 495, 2693], null)).toEqual(['X: 170  Y: 5  Z: 27']);
    expect(CC.locLines([1249, -40, 0], 'Richland')).toEqual(['In: Richland.', 'X: 12  Y: 0  Z: 0']);
  });
});

describe('the command words', () => {
  const base = (combat?: CC.CombatCommandHost) => {
    const lines: string[] = [];
    const h = { sys: (t: string) => lines.push(t), str: () => undefined, position: () => [17020, 495, 2693], combat } as unknown as CommandHost;
    return { h, lines };
  };
  it('route /targetenemy /targetdamage /attack /fire /use /assist /range /face /loc to the host', () => {
    const t = host();
    const { h, lines } = base(t.h);
    for (const l of ['/targetenemy', '/targetdamage', '/attack', '/fire', '/use 3', '/assist WebWatcher', '/range', '/face', '/loc']) expect(runCommand(l, h)).toBe(true);
    expect(t.target).toBe(11);
    expect(t.calls).toEqual(['engage', 'fire']);
    expect(t.casts).toEqual([[2, 2]]);
    expect(t.rpcs).toEqual([[0x3b], [0x81, 0x50, 20, 0, 9, 0]]);
    expect(t.lines).toEqual(['[Near Thug] is 9 meters away.']);
    expect(t.faced).toEqual([[0, 0, 900]]);
    expect(lines).toEqual(['X: 170  Y: 5  Z: 27']);
  });
  it('without the host they stay "Unrecognized command."', () => {
    const { h, lines } = base();
    runCommand('/attack', h);
    expect(lines).toEqual(['Unrecognized command.  Please try again.']);
  });
});
