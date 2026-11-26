import { describe, expect, it } from 'vitest';
import { IlEvent, IlMove, Ildb, decodeFlags, parseExchangeKey } from '../src/formats/ilb';
import * as N from '../src/net/combat';
import { Clock, CombatController, HudEvent, MoveSource, chooseExchange, hitTime, openingTransition, outcomeCode, planEntry, yawTowards } from '../src/combat';

// Synthetic interlock moves (no game data): just the fields the controller reads.
const anim = (timeMs: number, animId: number): IlEvent => ({ kind: 'anim', tag: 'ANIM', timeMs, animId });
function mv(id: number, name: string, group: string, flags: number, durationMs: number, aggressor: IlEvent[], defender: IlEvent[] = []): IlMove {
  return { index: id - 255, id, groupIndex: 0, groupName: group, name, flags, flagInfo: decodeFlags(flags), durationMs,
    grid: undefined as never, rules: undefined as never, aggressor, defender, extra: [], raw: new Uint8Array() } as IlMove;
}
const RID = N.COMBAT_MASTER_RID;
const MOVES = new Map<number, IlMove>([
  [1000, mv(1000, 'Trans Stand-SS', 'Stand Transitions:To Self-Defense', 0x1000000, 1000, [anim(0, 1)])],
  [1001, mv(1001, 'Trans Stand-SP', 'Stand Transitions:To Self-Defense', 0x1000000, 800, [anim(0, 2)])],
  [1002, mv(1002, 'SS vs SP SegA hit static:HM', 'SS vs SP:Hit:HM', 0x1, 2500, [anim(0, 3)], [anim(0, 4), anim(900, 5)])],
  [1003, mv(1003, 'SS vs SP SegA dodged static', 'SS vs SP:Dodged:MM', 0x4, 2000, [anim(0, 3), { kind: 'dilateTime', tag: 'DLTM', timeMs: 100, duration: 0.1, param: 0.01, scale: 0.1 }], [anim(0, 0), anim(0, 6)])],
  [1004, mv(1004, 'SS vs SP SegA hit static:HH', 'SS vs SP:Hit:HH', 0x8, 3000, [anim(0, 3)], [anim(0, 4)])],
]);
const CLIPS = new Map<number, string>([[1, 'Trans_SS'], [2, 'Trans_SP'], [3, 'Att_A'], [4, 'Def_Stand'], [5, 'Def_HitReact'], [6, 'Def_Dodge']]);
const moves: MoveSource = { move: (id, rid) => (rid === RID ? MOVES.get(id) : undefined), clipName: (id) => CLIPS.get(id) };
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

function setup() {
  const clock = new FakeClock();
  const played: { t: number; e: number; clip: string; offsetMs?: number }[] = [];
  const placed: { t: number; e: number; pos: number[]; yaw: number; overMs?: number }[] = [];
  const fx: { t: number; id: number; e?: number }[] = [];
  const sounds: number[] = [];
  const hud: { t: number; e: HudEvent }[] = [];
  const dil: number[] = [];
  const c = new CombatController({
    clock, moves, entities: { entityOfView: (v) => v, entityOfHandle: (h) => h & 0xffff },
    fxNames: { find: (n) => (n === 'fx_handcombat_hit_mf' ? [0x280001b7] : []) },
    sinks: {
      anim: { play: (e, clip, o) => { played.push({ t: clock.t, e, clip, offsetMs: o?.offsetMs }); } },
      place: { place: (e, pos, yaw, o) => { placed.push({ t: clock.t, e, pos, yaw, overMs: o?.overMs }); } },
      fx: { play: (id, o) => { fx.push({ t: clock.t, id, e: o.entity }); } },
      audio: { playFx: (id) => { sounds.push(id); } },
      camera: { camera: () => {}, dilateTime: (_d, s) => { dil.push(s); } },
      hud: { emit: (e) => { hud.push({ t: clock.t, e }); } },
    },
  });
  return { clock, played, placed, fx, sounds, hud, dil, c };
}
const centre: [number, number, number] = [1000, 0, 2000];
const init = (entries: N.RoundEntry[] = []): N.CombatViewEvent => ({ type: 'combatInit', combatView: 12,
  record: { centre, counter: 1, changeMask: 3, removedSlots: [], fighters: [{ slot: 1, handle: N.handleOf(2, 1) }, { slot: 2, handle: N.handleOf(11, 9) }], entries } });

describe('choreography plan', () => {
  it('places the fighters facing each other and sequences transition, exchange and hit', () => {
    const e = entry({ seq: 1, main: 1002, firstApproachMs: 300, secondApproachMs: 300, firstTransition: ref(1000), secondTransition: ref(1001) });
    const p = planEntry(e, { first: 2, second: 11 }, centre, moves);
    expect(p.missing).toEqual({ moves: [], animIds: [] });
    const places = p.steps.filter((s) => s.kind === 'place');
    expect(places).toEqual([
      { at: 0, kind: 'place', entity: 2, position: [930, 0, 2000], yaw: Math.PI / 2, overMs: 300 },
      { at: 0, kind: 'place', entity: 11, position: [1070, 0, 2000], yaw: -Math.PI / 2, overMs: 300 },
    ]);
    // Transitions at the end of the approach; the exchange once the longer transition (1000 ms) is done.
    expect(p.mainAt).toBe(1300);
    expect(p.mainEnd).toBe(3800);
    const clips = p.steps.filter((s) => s.kind === 'clip').map((s) => s.kind === 'clip' && [s.at, s.entity, s.clip, s.phase]);
    expect(clips).toEqual([[300, 2, 'Trans_SS', 'transition'], [300, 11, 'Trans_SP', 'transition'], [1300, 2, 'Att_A', 'main'],
      [1300, 11, 'Def_Stand', 'main'], [2200, 11, 'Def_HitReact', 'main']]);
    // AHITS_DMISSES: only the defender is hit, at its reaction clip.
    expect(p.hitAt).toBe(2200);
    expect(p.steps.filter((s) => s.kind === 'hit')).toEqual([{ at: 2200, kind: 'hit', entity: 11 }]);
  });

  it('reports missing moves and skips empty animation slots; hit time falls back to a fraction', () => {
    const p = planEntry(entry({ seq: 1, main: 4242 }), { first: 2, second: 11 }, centre, moves);
    expect(p.missing.moves).toEqual([{ id: 4242, rid: RID }]);
    const d = planEntry(entry({ seq: 2, main: 1003 }), { first: 2, second: 11 }, centre, moves);
    expect(d.missing.animIds).toEqual([]);
    expect(d.steps.filter((s) => s.kind === 'hit')).toEqual([]);
    expect(hitTime(MOVES.get(1004), 0.5)).toBe(1500);
    expect(yawTowards([0, 0, 0], [0, 0, 1])).toBe(0);
  });
});

describe('combat controller', () => {
  it('runs a fight: init, scheduled exchange, damage at the hit, dedupe, end', () => {
    const { clock, played, placed, hud, c } = setup();
    c.view([init()]);
    // An init without an entry waits for one: it could be an at-rest opener (src/combat/opener.ts), not a fight.
    expect(hud).toEqual([]);
    expect(c.opponent(2)).toBeUndefined();
    // RPC 45 then the round entry, as the server sends them in one packet.
    const rr = N.encodeRoundResult({ round: 1, nextRound: 2, won: 1, pad0: 0, player: N.move({ tactic: N.Tactic.Speed, attackRoll: 80 }), opponentPad: 0,
      opponent: N.move({ tactic: N.Tactic.Power, attackRoll: 40 }), pad1: new Uint8Array(5), target: N.handleOf(11, 9), target2: N.handleOf(11, 9),
      pad2: 0, result: 1, combatResult: 0, damageToPlayer: 0, playerAbsorbed: 0, damageToTarget: 38, targetAbsorbed: -18, simMs: 0, tail: new Uint8Array(8) });
    c.rpcRecord(rr);
    expect(hud.at(-1)!.e).toMatchObject({ type: 'round', won: true, resultNames: ['oneHit'], damageToTarget: 38, target: 11 });
    const rec: N.RoundRecord = { centre, counter: 2, changeMask: 0, removedSlots: [], fighters: [], entries: [entry({ seq: 1, main: 1002 })] };
    c.view([{ type: 'combatView', view: 12, record: rec }]);
    expect(hud.find((x) => x.e.type === 'combatStart')!.e).toMatchObject({ type: 'combatStart', combatView: 12, fighters: [{ slot: 1, entity: 2 }, { slot: 2, entity: 11 }] });
    expect(c.opponent(2)).toBe(11);
    expect(c.opponent(11)).toBe(2);
    expect(c.opponent(98)).toBeUndefined();
    c.view([{ type: 'combatView', view: 12, record: rec }]); // same sequence again: ignored
    expect(played).toEqual([]);
    clock.advance(200);
    expect(placed.map((p) => p.e)).toEqual([2, 11]);
    expect(played.map((p) => p.clip)).toEqual(['Att_A', 'Def_Stand']);
    clock.advance(899);
    expect(hud.some((h) => h.e.type === 'damage')).toBe(false);
    clock.advance(1);
    expect(played.at(-1)).toMatchObject({ t: 1100, e: 11, clip: 'Def_HitReact' });
    expect(hud.at(-1)).toEqual({ t: 1100, e: { type: 'damage', entity: 11, amount: 38, absorbed: -18 } });
    expect(c.stats).toMatchObject({ entries: 1, missingMoves: 0, lateEntries: 0 });
    // Final record: both slots removed.
    c.view([{ type: 'combatView', view: 12, record: { centre, counter: 3, changeMask: 0x80000000, removedSlots: [1, 2], fighters: [], entries: [] } }]);
    expect(hud.at(-1)!.e).toEqual({ type: 'combatEnd', combatView: 12, reason: 'final' });
    expect(c.fights.size).toBe(0);
  });

  it('starts a late entry at once with its clips offset (late-time correction)', () => {
    const { clock, played, c } = setup();
    c.view([init()]);
    clock.advance(700);
    c.view([{ type: 'combatView', view: 12, record: { centre, counter: 2, changeMask: 0, removedSlots: [], fighters: [], entries: [entry({ seq: 1, main: 1002 })] } }]);
    expect(played.slice(0, 2)).toEqual([{ t: 700, e: 2, clip: 'Att_A', offsetMs: 500 }, { t: 700, e: 11, clip: 'Def_Stand', offsetMs: 500 }]);
    expect(c.stats.lateEntries).toBe(1);
    clock.advance(400);
    expect(played.at(-1)).toEqual({ t: 1100, e: 11, clip: 'Def_HitReact', offsetMs: undefined });
  });

  it('shows damage without an entry after the fallback delay', () => {
    const { clock, hud, c } = setup();
    c.rpc({ op: 'roundResult', round: 0, nextRound: 1, won: 0, pad0: 0, player: N.move({ tactic: 0 }), opponentPad: 0, opponent: N.move({ tactic: 1 }),
      pad1: new Uint8Array(5), target: N.handleOf(11, 9), target2: 0, pad2: 0, result: 1, combatResult: 0, damageToPlayer: 4, playerAbsorbed: 2,
      damageToTarget: 0, targetAbsorbed: 0, simMs: 0, tail: new Uint8Array(8) });
    clock.advance(599);
    expect(hud.filter((h) => h.e.type === 'damage')).toEqual([]);
    clock.advance(1);
    expect(hud.at(-1)!.e).toEqual({ type: 'damage', entity: 2, amount: 4, absorbed: 2 });
  });

  it('shows no damage for a negative outcome the server wrote as an unclamped u16 (65493 = -43)', () => {
    const { clock, hud, c } = setup();
    c.rpc({ op: 'roundResult', round: 0, nextRound: 1, won: 0, pad0: 0, player: N.move({ tactic: 0 }), opponentPad: 0, opponent: N.move({ tactic: 1 }),
      pad1: new Uint8Array(5), target: N.handleOf(11, 9), target2: 0, pad2: 0, result: 1, combatResult: 0, damageToPlayer: 65493, playerAbsorbed: 0,
      damageToTarget: 0, targetAbsorbed: 0, simMs: 0, tail: new Uint8Array(8) });
    clock.advance(1000);
    expect(hud.filter((h) => h.e.type === 'damage')).toEqual([]);
    expect(hud.find((h) => h.e.type === 'round')!.e).toMatchObject({ damageToPlayer: 0 });
  });

  it('routes view state to the HUD, effects to FX and audio once per counter, and clip events by name', () => {
    const { fx, sounds, hud, dil, clock, c } = setup();
    c.view([
      { type: 'health', view: 11, health: 74 }, { type: 'conditions', view: 11, flags: N.Condition.IN_COMBAT | N.Condition.STAGGERED },
      { type: 'effect', view: 11, effectId: 0x280001b7, counter: 1 }, { type: 'effect', view: 11, effectId: 0x280001b7, counter: 1 },
      { type: 'effect', view: 11, effectId: 0x280001b7, counter: 2 }, { type: 'dead', view: 11, dead: true },
      { type: 'combatantMode', view: 2, mode: N.CombatantMode.Ready },
      { type: 'action', view: 2, counter: 5, kind: 1, stance: 0x0c, action: 0x38, hit: false, target: N.handleOf(11, 9) },
    ]);
    expect(fx.map((f) => f.id)).toEqual([0x280001b7, 0x280001b7]);
    expect(sounds.length).toBe(2);
    expect(hud.map((h) => h.e)).toEqual([
      { type: 'health', entity: 11, health: 74, max: undefined }, { type: 'conditions', entity: 11, flags: 0x100008, names: ['staggered', 'inCombat'] },
      { type: 'death', entity: 11 }, { type: 'combatantMode', entity: 2, ready: true }, { type: 'shot', shooter: 2, target: 11, hit: false },
    ]);
    expect(c.clipEvent(11, 'mc hit_mf;sound left_footstep')).toEqual([0x280001b7]);
    // Dilation from an exchange's DLTM event.
    c.view([init([entry({ seq: 1, main: 1003 })])]);
    clock.advance(400);
    expect(dil).toEqual([0.1]);
    for (const rec of [N.encodeCombatSelection({}), new Uint8Array([0x46, 0x0b, 0, 9, 0, 1])]) c.rpcRecord(rec);
    expect(hud.at(-1)!.e).toEqual({ type: 'targetLock', target: 11, locked: true });
  });
});

describe('local exchange choice', () => {
  const group = (name: string, ms: IlMove[]) => ({ index: 0, name, path: name.split(':'), exchange: parseExchangeKey(name), moves: ms, raw: new Uint8Array() });
  const db = { header: undefined as never, moves: [...MOVES.values()], groups: [
    group('SS vs SP:Hit:HM', [MOVES.get(1002)!]), group('SS vs SP:Dodged:MM', [MOVES.get(1003)!]), group('SS vs SP:Hit:HH', [MOVES.get(1004)!]),
    group('Stand Transitions:To Self-Defense', [MOVES.get(1000)!, MOVES.get(1001)!]),
  ] } as unknown as Ildb;

  it('picks the static exchange for the tactic pair and outcome, and the opening transition', () => {
    const a = { style: 'S', tactic: N.Tactic.Speed }, d = { style: 'S', tactic: N.Tactic.Power };
    expect(chooseExchange(db, a, d, outcomeCode(true, false), { pick: () => 0 })?.move.id).toBe(1002);
    expect(chooseExchange(db, a, d, 'MM', { pick: () => 0 })?.move.id).toBe(1003);
    expect(chooseExchange(db, a, d, 'HH', { pick: () => 0 })?.move.id).toBe(1004);
    expect(chooseExchange(db, { style: 'K', tactic: N.Tactic.Speed }, { style: 'K', tactic: N.Tactic.Power }, 'HM', { pick: () => 0 })?.move.id).toBe(1002);
    expect(chooseExchange(db, a, { style: 'S', tactic: N.Tactic.Block }, 'HM')).toBeUndefined();
    expect(openingTransition(db, 'S', N.Tactic.Power)?.id).toBe(1001);
  });
});
