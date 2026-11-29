import { describe, expect, it } from 'vitest';
import { IlEvent, IlMove, decodeFlags } from '../src/formats/ilb';
import type { Ana } from '../src/formats/ana';
import * as N from '../src/net/combat';
import { Clock, ClipRoot, CombatController, HudEvent, MoveSource } from '../src/combat';
import { rootMotion } from '../src/combat/clip-events';
import { Placements } from '../src/combat/mount';
import { OPENER_GROUP, isOpenerEntry, rootTravel } from '../src/combat/opener';
import { teleportYaw } from '../src/game/teleport-yaw';

// Synthetic moves shaped like the combat master's (no game data): the "Sneak Attacks" group of mxo-hd PR 1194.
const anim = (timeMs: number, animId: number): IlEvent => ({ kind: 'anim', tag: 'ANIM', timeMs, animId });
function mv(id: number, name: string, group: string, flags: number, durationMs: number, aggressor: IlEvent[], defender: IlEvent[] = []): IlMove {
  return { index: id - 255, id, groupIndex: 0, groupName: group, name, flags, flagInfo: decodeFlags(flags), durationMs,
    grid: undefined as never, rules: undefined as never, aggressor, defender, extra: [], raw: new Uint8Array() } as IlMove;
}
const RID = N.COMBAT_MASTER_RID;
const MOVES = new Map<number, IlMove>([
  [1000, mv(1000, 'Trans Stand-SS', 'Stand Transitions:To Self-Defense', 0x1000000, 1000, [anim(0, 1)])],
  [1002, mv(1002, 'SS vs SP SegA hit static:HM', 'SS vs SP:Hit:HM', 0x1, 2500, [anim(0, 3)], [anim(0, 4)])],
  [19593, mv(19593, 'Twist Throw', OPENER_GROUP, 0x100, 2900, [anim(0, 10)], [anim(175, 11)])],
  [19591, mv(19591, 'Running Bulldog', OPENER_GROUP, 0x100, 4900, [anim(0, 12)], [anim(0, 13)])],
]);
const CLIPS = new Map<number, string>([[1, 'Trans_SS'], [3, 'Att_A'], [4, 'Def_Stand'], [10, 'Stand_Sneak_SR_GrabHongTwist_F50'],
  [11, 'V_Stand_Sneak_SR_GrabHongTwist_B90'], [12, 'Stand_Sneak_RunningBulldog_F563'], [13, 'V_Stand_Sneak_RunningBulldog_F313']]);
const ROOTS = new Map<number, ClipRoot>([[12, { motion: [0, 0, 563], duration: 4.9 }], [10, { motion: [0, 0, 50], duration: 2.9 }]]);
const ref = (id: number): N.MoveRef => (id ? { id, rid: RID } : { id: 0, rid: 0 });

function entry(o: Partial<N.RoundEntry> & { seq: number; main: number }): N.RoundEntry {
  return { firstSlot: 1, secondSlot: 2, firstApproachMs: 0, secondApproachMs: 0, firstOffset: [-70, 0, 0], secondOffset: [70, 0, 0],
    firstFacing: 0, secondFacing: 0, sequence: o.seq, startMs: 200, secondDelayMs: 0, firstDurationMs: 0, secondDurationMs: 0, flags: 3,
    firstTransition: ref(0), secondTransition: ref(0), animation: ref(o.main), firstRecovery: ref(0), secondRecovery: ref(0),
    resultData: new Uint8Array(36), ...o };
}

class FakeClock implements Clock {
  t = 0; private q: { at: number; fn: () => void; id: number }[] = []; private n = 0;
  now() { return this.t; }
  setTimeout(fn: () => void, ms: number) { const id = ++this.n; this.q.push({ at: this.t + ms, fn, id }); return id; }
  clearTimeout(h: unknown) { this.q = this.q.filter((x) => x.id !== h); }
  advance(ms: number) {
    const end = this.t + ms;
    for (;;) { this.q.sort((a, b) => a.at - b.at); const x = this.q[0]; if (!x || x.at > end) break; this.q.shift(); this.t = x.at; x.fn(); }
    this.t = end;
  }
}

function setup(o: { roots?: boolean } = {}) {
  const clock = new FakeClock();
  const log: { t: number; what: string; e?: number; clip?: string; pos?: number[]; yaw?: number; overMs?: number }[] = [];
  const hud: { t: number; e: HudEvent }[] = [];
  const moves: MoveSource = { move: (id, rid) => (rid === RID ? MOVES.get(id) : undefined), clipName: (id) => CLIPS.get(id),
    clipRoot: o.roots === false ? undefined : (id) => ROOTS.get(id), prepare: () => Promise.resolve() };
  const c = new CombatController({
    clock, moves, entities: { entityOfView: (v) => v, entityOfHandle: (h) => h & 0xffff },
    sinks: {
      anim: { play: (e, clip) => { log.push({ t: clock.t, what: 'clip', e, clip }); } },
      place: {
        place: (e, pos, yaw, op) => { log.push({ t: clock.t, what: 'place', e, pos: [...pos], yaw, overMs: op?.overMs }); },
        release: (e) => { log.push({ t: clock.t, what: 'release', e }); },
        arrive: (e, pos, yaw) => { log.push({ t: clock.t, what: 'arrive', e, pos: [...pos], yaw }); },
      },
      hud: { emit: (e) => { hud.push({ t: clock.t, e }); } },
    },
  });
  return { clock, log, hud, c };
}
const centre: [number, number, number] = [1000, 0, 2000];
const fighters = [{ slot: 1, handle: N.handleOf(2, 1) }, { slot: 2, handle: N.handleOf(11, 9) }];
const init = (entries: N.RoundEntry[] = []): N.CombatViewEvent => ({ type: 'combatInit', combatView: 12,
  record: { centre, counter: 1, changeMask: 3, removedSlots: [], fighters, entries } });
const round = (e: N.RoundEntry): N.CombatViewEvent => ({ type: 'combatView', view: 12, record: { centre, counter: 2, changeMask: 0, removedSlots: [], fighters: [], entries: [e] } });
const final: N.CombatViewEvent = { type: 'combatView', view: 12, record: { centre, counter: 3, changeMask: 0x80000000, removedSlots: [1, 2], fighters: [], entries: [] } };
const types = (hud: { e: HudEvent }[]) => hud.map((x) => x.e.type);

describe('at-rest sneak opener: one round, then the server pose', () => {
  it('plays the named move with interlock placement and facing, starts no fight, and lets go after the delete', () => {
    const { clock, log, hud, c } = setup();
    // ShowFighters: the combat object and its init (no entry), then Round(): one entry naming 19593 Twist Throw.
    c.view([init()]);
    expect(hud).toEqual([]);
    c.view([round(entry({ seq: 1, main: 19593 }))]);
    const start = hud.find((x) => x.e.type === 'openerStart')!.e as Extract<HudEvent, { type: 'openerStart' }>;
    expect(start).toMatchObject({ combatView: 12, move: 19593, name: 'Twist Throw', travel: false });
    expect(start.clips).toEqual([
      { entity: 2, clip: 'Stand_Sneak_SR_GrabHongTwist_F50', at: 200 },
      { entity: 11, clip: 'V_Stand_Sneak_SR_GrabHongTwist_B90', at: 375 },
    ]);
    clock.advance(200);
    // Interlock placement: centre ∓ 70 along x, each facing the other.
    expect(log.filter((x) => x.what === 'place')).toEqual([
      { t: 200, what: 'place', e: 2, pos: [930, 0, 2000], yaw: Math.PI / 2, overMs: 0 },
      { t: 200, what: 'place', e: 11, pos: [1070, 0, 2000], yaw: -Math.PI / 2, overMs: 0 },
    ]);
    clock.advance(175);
    expect(log.filter((x) => x.what === 'clip').map((x) => [x.t, x.e, x.clip])).toEqual([
      [200, 2, 'Stand_Sneak_SR_GrabHongTwist_F50'], [375, 11, 'V_Stand_Sneak_SR_GrabHongTwist_B90']]);
    // The plain fixed-rate fallback never turns it into a fight.
    clock.advance(2000);
    expect(types(hud)).not.toContain('combatStart');
    // SneakOpenerRound: delete after the move + 0.7 s (the final record, then the view's delete).
    clock.advance(2900 + 700 - 2375);
    c.view([final, { type: 'deleted', view: 12 }]);
    expect(log.filter((x) => x.what === 'release').map((x) => [x.e])).toEqual([[2], [11]]);
    expect(hud.at(-1)!.e).toEqual({ type: 'openerEnd', combatView: 12, move: 19593, reason: 'final', released: [2, 11] });
    expect(types(hud)).toEqual(['openerStart', 'openerEnd']);
    expect(c.fights.size).toBe(0);
    expect(c.stats).toMatchObject({ openers: 1, travels: 0 });
  });

  it('holds the round pose until the clips end when the delete comes early, and leaves a killed fighter on its spot', () => {
    const { clock, log, hud, c } = setup();
    c.view([init([entry({ seq: 1, main: 19593 })])]);
    c.view([{ type: 'dead', view: 11, dead: true }]);
    clock.advance(1000);
    c.view([{ type: 'deleted', view: 12 }]);
    expect(log.some((x) => x.what === 'release')).toBe(false);
    // Plan end: 200 (entry start) + 2900 (main exchange).
    clock.advance(3100 - 1000 - 1);
    expect(log.some((x) => x.what === 'release')).toBe(false);
    clock.advance(1);
    expect(log.filter((x) => x.what === 'release').map((x) => x.e)).toEqual([2]);
    expect(hud.at(-1)!.e).toMatchObject({ type: 'openerEnd', reason: 'deleted', released: [2] });
  });

  it('a running opener moves the caster by its root motion over the clip, then hands the spot to the host', () => {
    const { clock, log, hud, c } = setup();
    c.view([init()]);
    c.view([round(entry({ seq: 1, main: 19591 }))]);
    expect(hud[0].e).toMatchObject({ type: 'openerStart', name: 'Running Bulldog', travel: true });
    clock.advance(200);
    const places = log.filter((x) => x.what === 'place' && x.e === 2);
    // The interlock spot, then 563 forward (facing +X) over the clip's 4.9 s.
    expect(places.map((x) => [x.t, x.pos, x.overMs])).toEqual([[200, [930, 0, 2000], 0], [200, [930 + 563, 0, 2000], 4900]]);
    expect(log.filter((x) => x.what === 'place' && x.e === 11).length).toBe(1);
    clock.advance(4899);
    expect(log.some((x) => x.what === 'arrive')).toBe(false);
    clock.advance(1);
    expect(log.filter((x) => x.what === 'arrive')).toEqual([{ t: 5100, what: 'arrive', e: 2, pos: [1493, 0, 2000], yaw: Math.PI / 2 }]);
    // The arrive comes before the release (the host reports the spot before the server's stance reset).
    c.view([final, { type: 'deleted', view: 12 }]);
    const order = log.filter((x) => x.what === 'arrive' || x.what === 'release').map((x) => x.what);
    expect(order).toEqual(['arrive', 'release', 'release']);
    expect(c.stats).toMatchObject({ openers: 1, travels: 1, travelsMissing: 0 });
  });

  it('without the clip root the caster stays on its spot (counted)', () => {
    const { clock, log, c } = setup({ roots: false });
    c.view([init([entry({ seq: 1, main: 19591 })])]);
    clock.advance(6000);
    expect(log.some((x) => x.what === 'arrive')).toBe(false);
    expect(c.stats.travelsMissing).toBe(1);
  });

  it('a fight is still a fight: its first entry has transitions, or none comes in time', () => {
    const a = setup();
    a.c.view([init()]);
    a.c.view([round(entry({ seq: 1, main: 1002, firstTransition: ref(1000), secondTransition: ref(1000), firstApproachMs: 300, secondApproachMs: 300 }))]);
    expect(types(a.hud)).toEqual(['combatStart']);
    a.c.view([final]);
    expect(types(a.hud)).toEqual(['combatStart', 'combatEnd']);
    // A Sneak Attacks move with opening transitions is a fight's round (a queued opener), not an at-rest opener.
    expect(isOpenerEntry(entry({ seq: 1, main: 19593, firstTransition: ref(1000) }), { move: (id) => MOVES.get(id), clipName: () => undefined })).toBeUndefined();
    const b = setup();
    b.c.view([init()]);
    b.clock.advance(1499);
    expect(b.hud).toEqual([]);
    b.clock.advance(1);
    expect(types(b.hud)).toEqual(['combatStart']);
  });
});

describe('opener helpers', () => {
  it('rootTravel turns model-space motion by the fighter heading (0 = +Z, +X at 90°)', () => {
    const r = (v: number[]) => v.map((x) => Math.round(x * 1000) / 1000 + 0);
    expect(r(rootTravel([0, 0, 563], 0))).toEqual([0, 0, 563]);
    expect(r(rootTravel([0, 0, 400], Math.PI / 2))).toEqual([400, 0, 0]);
    expect(r(rootTravel([-140, 5, -90], Math.PI))).toEqual([140, 0, 90]);
  });

  it('rootMotion reads the null track first to last key over its length', () => {
    const track = (name: string, pos: number[], times: number[]) => ({ bone: 0, name, weight: 1, posTimes: new Float32Array(times), pos: new Float32Array(pos), rotTimes: new Float32Array(), rot: new Float32Array() });
    const ana: Ana = { flags: 0, duration: 5, skeleton: 1, events: [], tracks: [track('Hips', [0, 0, 0, 9, 9, 9], [0, 1]), track('null', [1, 2, 3, 1, 2, 566], [0, 4.9])] };
    expect(rootMotion(ana)).toEqual({ motion: [0, 0, 563], duration: expect.closeTo(4.9, 5) });
    expect(rootMotion({ ...ana, tracks: [] })).toBeUndefined();
  });

  it('released placements blend onto the resynced own pose (not the round pose)', () => {
    let now = 0;
    const p = new Placements(() => now);
    p.place(11, [1070, 0, 2000], -Math.PI / 2);
    now = 3000;
    p.release(11);
    const own = { pos: [1200, 0, 2100] as [number, number, number], yaw: 0.25 };
    now = 3200;
    const mid = p.current(11, now, own)!;
    expect(mid.pos[0]).toBeCloseTo(1135);
    now = 3400;
    expect(p.current(11, now, own)).toBeUndefined();
  });

  it('the own-view stance reset (flags 0x28) moves us but never turns us; the handoff 0x0c does', () => {
    expect(teleportYaw({ flags: 0x28, pos: [1, 2, 3] }, 0x40)).toBeNull();
    expect(teleportYaw({ flags: 0x0c, yaw: 0x80, pos: [1, 2, 3] }, 0x40)).toBeCloseTo(Math.PI);
  });
});
