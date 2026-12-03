import { describe, expect, it } from 'vitest';
import { FollowController, followRefusal, FOLLOW_STR, type FollowHost, type FollowTarget } from '../src/ui/parity/follow';
import { buildWorldMenuItems } from '../src/ui/parity/world-menu';

function host(over: Partial<FollowHost> = {}, ents: FollowTarget[] = []) {
  const lines: string[] = [];
  let feet = [0, 0, 0];
  const map = new Map(ents.map((e) => [e.view, e]));
  const h: FollowHost & { lines: string[]; setFeet(f: number[]): void; map: Map<number, FollowTarget> } = {
    entity: (v) => map.get(v), selfView: () => 2, feet: () => feet, hostile: () => false, sys: (t) => lines.push(t),
    ...over, lines, setFeet: (f) => { feet = f; }, map,
  };
  return h;
}
const scout: FollowTarget = { view: 7, kind: 'player', name: 'WebScout', pos: [1000, 0, 0] };

describe('CanFollow (client.dll 0x6221dd60)', () => {
  it('refuses as the stock client does', () => {
    const h = host({}, [scout, { view: 9, kind: 'object', name: 'Door', pos: [0, 0, 10] }]);
    expect(followRefusal(h, undefined)).toBe(FOLLOW_STR.noTarget);
    expect(followRefusal(h, { ...scout, view: 2 })).toBe(FOLLOW_STR.self);
    expect(followRefusal(h, h.map.get(9))).toBe(FOLLOW_STR.notCharacter);
    expect(followRefusal(h, { ...scout, pos: [20000, 0, 0] })).toBe(FOLLOW_STR.tooFar);
    expect(followRefusal(host({ hostile: () => true }), scout)).toBe(FOLLOW_STR.hostile);
    expect(followRefusal(h, scout)).toBeNull();
  });

  it('prints the refusal lines', () => {
    const h = host({}, [scout]);
    const f = new FollowController(h);
    expect(f.start(null)).toBe(false);
    expect(f.startByName('Nobody', [scout])).toBe(false);
    expect(f.start(2)).toBe(false);
    expect(h.lines).toEqual(['You must select a target to follow.', 'Target Nobody could not be found.', 'You cannot follow yourself.']);
  });
});

describe('following', () => {
  it('walks toward the target and stands within the stop distance', () => {
    const h = host({}, [scout]);
    const f = new FollowController(h);
    expect(f.start(7)).toBe(true);
    const d = f.step(0)!;
    expect(d[0]).toBeCloseTo(1); expect(d[1]).toBeCloseTo(0);
    h.setFeet([900, 0, 0]);
    expect(f.step(0.1)).toBeNull(); // 100 < FollowTargetStopDistance 150
    expect(f.active).toBe(true);
  });

  it('ends with the stock lines when the target leaves or the way is blocked', () => {
    const h = host({}, [scout]);
    const f = new FollowController(h);
    f.start(7);
    f.step(0); f.step(0.5); f.step(1.2); f.step(1.8); // never moved
    expect(f.active).toBe(false);
    expect(h.lines).toEqual(['Follow target can not be reached.']);
    f.start(7);
    h.map.delete(7);
    expect(f.step(2)).toBeNull();
    expect(h.lines[1]).toBe('Follow target could not be found.');
    expect(f.ended).toBe('lost');
  });

  it('is in a player\'s menu after the default Details when CanFollow passes (0x6209aa15 lifts DPIn)', () => {
    const target = { kind: 'player' as const, view: 7, spawn: 1, name: 'WebScout', isDead: false, pvp: false, crewId: 0, factionId: 0 };
    const ctx = { hasRangedWeapon: false, inFight: false, selfDead: false, selfPvp: false, duelingWith: null, canInviteTeam: true };
    expect(buildWorldMenuItems(target as never, { ...ctx, canFollow: true } as never).map((i) => i.fourcc).slice(0, 3)).toEqual(['DPIn', 'CFlw', 'ChTT']);
    expect(buildWorldMenuItems(target as never, ctx as never).some((i) => i.fourcc === 'CFlw')).toBe(false);
  });
});
