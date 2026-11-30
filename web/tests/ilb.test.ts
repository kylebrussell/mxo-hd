/**
 * Interlock database decoder tests. Every byte is SYNTHETIC: built here from the documented layout (src/formats/ilb.ts).
 */
import { describe, expect, it } from 'vitest';
import {
  parseIldb, parseIldbManifest, parseAnimationTable, decodeRules, ruleToString, rulesOf, decodeFlags, assignMoveIds, findMove,
  moveRef, splitMoveRef, InterlockLibrary, exchangeGroups, exchangeMoves, standTransitions, moveAnimations, parseExchangeKey,
  MOVE_FLAGS, COMBAT_MASTER_RID, IlCameraEvent, IlDistanceRule, IlStringRule, IlTacticRule,
} from '../src/formats/ilb';
import { W, chunk, CNode } from './synth';

// ------------------------------------------------------------------ builders
const leaf = (tag: string, data: Uint8Array, flags = 0): CNode => ({ tag, data, flags });
const u16s = (s: string) => new W().u16(s.length).str(s);

type Ev = { tag: string; t: number; body?: (w: W) => W };
const ev = (e: Ev) => leaf(e.tag, (e.body ? e.body(new W().u16(e.t)) : new W().u16(e.t)).bytes());
const anim = (t: number, id: number): Ev => ({ tag: 'ANIM', t, body: (w) => w.u32(id) });

type Rule = { type: number; body: (w: W) => W };
const tactic = (who: number, from: number, to = 6): Rule => ({ type: 1, body: (w) => w.u8(who).u8(from).u8(to) });
const distance = (range: number, mask: number): Rule => ({ type: 2, body: (w) => w.u8(range).u8(mask) });
const str = (type: number, who: number, value: string, qualifier = ''): Rule =>
  ({ type, body: (w) => w.u8(who).u16(value.length).str(value).u16(qualifier.length).str(qualifier) });
function rules(rs: Rule[], tail: number[] = []): Uint8Array {
  const w = new W().u16(rs.length);
  for (const r of rs) r.body(w.u8(r.type));
  return w.raw(tail).bytes();
}

interface MoveSpec { name: string; flags: number; ms: number; grid?: number[]; rules?: Uint8Array; aggr?: Ev[]; defe?: Ev[]; extra?: CNode[] }
function move(m: MoveSpec): CNode {
  const grid = new W(); for (const g of m.grid ?? [0, 0, 0, 0, 0, 0]) grid.u32(g);
  return { tag: 'MOVE', children: [
    leaf('DATA', u16s(m.name).u32(m.flags).u16(m.ms).bytes()),
    leaf('GRID', grid.bytes()),
    leaf('RULS', m.rules ?? rules([]), 2),
    { tag: 'AGGR', children: (m.aggr ?? []).map(ev) },
    { tag: 'DEFE', children: (m.defe ?? []).map(ev) },
    ...(m.extra ?? []),
  ] };
}
const group = (name: string, moves: MoveSpec[]): CNode =>
  ({ tag: 'GRP ', children: [leaf('NAME', u16s(name).bytes()), { tag: 'DATA', children: moves.map(move) }] });

function ildb(groups: CNode[]): Uint8Array {
  const body = groups.map(chunk);
  const size = body.reduce((a, b) => a + b.length, 0);
  const w = new W().tag('ILDB').u32(size).u32(groups.length).u32(0x01000012).u32(0xdabeef02);
  while (w.length < 0x20) w.u8(0);
  for (const b of body) w.raw(b);
  return w.bytes();
}

const camera = (t: number, anchor: string, motion: string): Ev => ({ tag: 'CAME', t, body: (w) => {
  w.f32(1).f32(0.5);
  for (const f of [1, 2, 3, 10, 20, 30, 40, 50, 60, 70, 80, 90]) w.f32(f);
  return w.u8(anchor.length).str(anchor).u8(motion.length).str(motion);
} });

const sample = () => ildb([
  group('KS vs KD:Hit:HH', [
    {
      name: 'KS vs KD SegA hit static:HH', flags: 0x1008, ms: 3333, grid: [0x18000000, 0, 0x04000000, 0, 0, 0x80000000],
      rules: rules([
        distance(0, 1), str(6, 1, 'karateability'), str(6, 2, 'karateability'), tactic(1, 0), tactic(2, 2),
        str(5, 2, 'facedown', 'end'), str(3, 2, '7'), str(8, 1, '', 'ranged_single_pistol'), str(9, 3, '15', 'defender'),
        str(10, 2, 'ranged_single_pistol'), str(12, 3, 'move-type', 'finishing-move'), tactic(1, 4, 5), distance(2, 6), distance(9, 4),
      ]),
      aggr: [
        anim(0, 1386), camera(0, 'combatcenter_head', 'alongbezier'),
        { tag: 'DLTM', t: 3086, body: (w) => w.f32(0.12).f32(0.01).f32(0.1) },
        { tag: 'HYPD', t: 420, body: (w) => w.u8(1) }, { tag: 'HYPD', t: 2300, body: (w) => w.u8(0) },
        { tag: 'NOOP', t: 1500 }, { tag: 'BLEN', t: 0, body: (w) => w.u32(2418).f32(2.4) }, { tag: 'REAN', t: 10, body: (w) => w.u32(2419) },
        { tag: 'VELO', t: 20, body: (w) => w.f32(1).f32(2).f32(3).f32(4) }, { tag: 'FXQQ', t: 30, body: (w) => w.u8(9) },
      ],
      defe: [anim(0, 1237), anim(500, 3012)],
    },
    { name: 'KS vs KD SegB hit static:HH', flags: 0x8, ms: 4000, aggr: [anim(0, 1387)], defe: [anim(0, 1237)],
      extra: [leaf('ZZZZ', new Uint8Array([1, 2]))] },
  ]),
  group('Stand Transitions:To KarateAbility', [
    { name: 'Trans Stand-KS', flags: 0x1000000, ms: 1000, rules: rules([tactic(1, 4, 0), str(6, 1, '', 'karateability')]) },
  ]),
  group('Short KS vs KD:Hit:HM', [{ name: 'Short KS vs KD hit', flags: 0x41, ms: 2000 }]),
]);

// ------------------------------------------------------------------ tests
describe('ILDB container', () => {
  it('reads the header, groups and moves in file order', () => {
    const bytes = sample();
    const db = parseIldb(bytes);
    expect(db.header).toEqual({ size: bytes.length - 32, groupCount: 3, version: 0x01000012, magic: 0xdabeef02 });
    expect(db.groups.map((g) => g.name)).toEqual(['KS vs KD:Hit:HH', 'Stand Transitions:To KarateAbility', 'Short KS vs KD:Hit:HM']);
    expect(db.moves.map((m) => m.index)).toEqual([0, 1, 2, 3]);
    expect(db.moves.map((m) => m.groupIndex)).toEqual([0, 0, 1, 2]);
    const g = db.groups[0];
    expect(g.path).toEqual(['KS vs KD', 'Hit', 'HH']);
    expect(g.resultCode).toBe('HH');
    expect(g.exchange).toEqual({ short: false, aggressor: { style: 'K', tactic: 'S' }, defender: { style: 'K', tactic: 'D' }, key: 'KS vs KD' });
    expect(db.groups[1].exchange).toBeUndefined();
    expect(db.groups[2].exchange?.short).toBe(true);
    // raw retains the whole GRP chunk, header included
    expect(String.fromCharCode(...g.raw.subarray(0, 4))).toBe('GRP ');
    expect(g.raw.length).toBe(new DataView(g.raw.buffer, g.raw.byteOffset).getUint32(4, true) + 12);
  });

  it('lazy moves (docs/PERF.md "Laptop load") read the same as the eager parse, on first use', () => {
    const eager = parseIldb(sample());
    const lazy = parseIldb(sample(), { lazy: true });
    expect(lazy.groups.map((g) => g.name)).toEqual(eager.groups.map((g) => g.name));
    expect(lazy.moves.map((m) => [m.index, m.groupIndex, m.groupName])).toEqual(eager.moves.map((m) => [m.index, m.groupIndex, m.groupName]));
    for (let i = 0; i < eager.moves.length; i++) {
      const e = eager.moves[i], l = lazy.moves[i];
      for (const k of ['name', 'flags', 'flagInfo', 'durationMs', 'grid', 'rules', 'aggressor', 'defender', 'extra', 'dataExtra', 'raw'] as const) expect(l[k]).toEqual(e[k]);
      // a plain copy for logs and JSON (the getters live on the prototype)
      expect(JSON.parse(JSON.stringify(l, (_k, v) => (typeof v === 'bigint' ? String(v) : v))).name).toBe(e.name);
    }
    expect(lazy.groups[0].moves[0]).toBe(lazy.moves[0]);
  });

  it('rejects non-ILDB bytes', () => {
    expect(() => parseIldb(new Uint8Array(64))).toThrow(/ILDB/);
  });

  it('decodes DATA, GRID and keeps unknown chunks', () => {
    const db = parseIldb(sample());
    const m = db.moves[0];
    expect(m.name).toBe('KS vs KD SegA hit static:HH');
    expect(m.flags).toBe(0x1008);
    expect(m.durationMs).toBe(3333);
    expect(m.dataExtra).toBeUndefined();
    expect(m.grid.words).toEqual([0x18000000, 0, 0x04000000, 0, 0, 0x80000000]);
    expect(m.grid.sets).toEqual([0x18000000n, 0x04000000n, 0x80000000n << 32n]);
    expect(db.moves[1].extra.map((e) => e.tag)).toEqual(['ZZZZ']);
  });

  it('decodes the move flag bits', () => {
    const f = decodeFlags(0x1008);
    expect(f.names).toEqual(['AHITS_DHITS', 'FINISHING_MOVE_BOTH']);
    expect(f).toMatchObject({ outcome: 'AHITS_DHITS', aggressorHits: true, defenderHits: true, finishingBoth: true, finishing: false, unknownBits: 0 });
    expect(decodeFlags(0x41)).toMatchObject({ outcome: 'AHITS_DMISSES', aggressorHits: true, defenderHits: false, finishing: true });
    expect(decodeFlags(0x4)).toMatchObject({ outcome: 'AMISSES_DMISSES', aggressorHits: false, defenderHits: false });
    expect(decodeFlags(0x2).defenderHits).toBe(true);
    expect(decodeFlags(0x820)).toMatchObject({ draw: true, opportunity: true, outcome: undefined });
    expect(decodeFlags(MOVE_FLAGS.SPECIAL_MOVE).special).toBe(true);
    expect(decodeFlags(0x1000000).transition).toBe(true);
    expect(decodeFlags(0x8000000).bulletTime).toBe(true);
    expect(decodeFlags(0x10000000).names).toEqual(['BULLET_TIME_HYPERDODGE']);
    expect(decodeFlags(0x10 | 0x80 | 0x200 | 0x400)).toMatchObject({ short: true, hyperdodge: true, withdraw: true, killing: true });
    expect(decodeFlags(0x40000000).unknownBits).toBe(0x40000000);
  });
});

describe('ILDB track events', () => {
  const db = parseIldb(sample());
  const a = db.moves[0].aggressor;

  it('reads every command type', () => {
    expect(a.map((e) => e.kind)).toEqual(['anim', 'camera', 'dilateTime', 'startStop', 'startStop', 'timed', 'refAnim', 'refAnim', 'vector', 'unknown']);
    expect(a[0]).toEqual({ kind: 'anim', tag: 'ANIM', timeMs: 0, animId: 1386 });
    const d = a[2];
    expect(d.kind === 'dilateTime' && [d.timeMs, +d.duration.toFixed(3), +d.param.toFixed(3), +d.scale.toFixed(3)]).toEqual([3086, 0.12, 0.01, 0.1]);
    expect(a[3]).toEqual({ kind: 'startStop', tag: 'HYPD', timeMs: 420, start: true, value: 1 });
    expect(a[4]).toMatchObject({ start: false, value: 0, timeMs: 2300 });
    expect(a[5]).toEqual({ kind: 'timed', tag: 'NOOP', timeMs: 1500 });
    expect(a[6]).toMatchObject({ kind: 'refAnim', tag: 'BLEN', animId: 2418 });
    expect(a[6].kind === 'refAnim' && +a[6].unreadF32!.toFixed(2)).toBe(2.4);
    expect(a[7]).toEqual({ kind: 'refAnim', tag: 'REAN', timeMs: 10, animId: 2419 });
    expect(a[8]).toEqual({ kind: 'vector', tag: 'VELO', timeMs: 20, value: [1, 2, 3, 4] });
    expect(a[9]).toMatchObject({ kind: 'unknown', tag: 'FXQQ', timeMs: 30 });
    expect(a[9].kind === 'unknown' && [...a[9].raw]).toEqual([30, 0, 9]);
    expect(db.moves[0].defender).toEqual([
      { kind: 'anim', tag: 'ANIM', timeMs: 0, animId: 1237 }, { kind: 'anim', tag: 'ANIM', timeMs: 500, animId: 3012 },
    ]);
  });

  it('reads camera commands and their word flags', () => {
    const c = a[1] as IlCameraEvent;
    expect(c).toMatchObject({ kind: 'camera', timeMs: 0, param: 1, transition: 0.5, point: [1, 2, 3],
      path: [[10, 20, 30], [40, 50, 60], [70, 80, 90]], anchor: 'combatcenter_head', motion: 'alongbezier' });
    expect(c.flags).toBe(0x18 | 0x200);
  });

  it('lists the animations a move plays', () => {
    expect(moveAnimations(db.moves[0])).toEqual({ aggressor: [1386, 2418, 2419], defender: [1237, 3012] });
  });
});

describe('ILDB rules', () => {
  const m = parseIldb(sample()).moves[0];

  it('decodes every rule class', () => {
    expect(m.rules.ok).toBe(true);
    const r = m.rules.rules;
    expect(r.map((x) => x.type)).toEqual([2, 6, 6, 1, 1, 5, 3, 8, 9, 10, 12, 1, 2, 2]);
    expect(r[0] as IlDistanceRule).toMatchObject({ className: 'DistanceRule', subject: 'both', subjectCode: 3, range: 'short-range', movement: ['static'] });
    expect(r[1] as IlStringRule).toMatchObject({ className: 'MoveRule', kind: 'ability', subject: 'aggressor', value: 'karateability', qualifier: '' });
    expect(r[2].subject).toBe('defender');
    expect(r[3] as IlTacticRule).toMatchObject({ className: 'TacticalSettingRule', subject: 'aggressor', from: 'speed', to: '', toCode: 6 });
    expect((r[4] as IlTacticRule).from).toBe('defense');
    expect(r[5] as IlStringRule).toMatchObject({ kind: 'posture', value: 'facedown', qualifier: 'end' });
    expect(r[6] as IlStringRule).toMatchObject({ kind: 'direction', value: '7' });
    expect(r[7] as IlStringRule).toMatchObject({ kind: 'weapon', value: '', qualifier: 'ranged_single_pistol' });
    expect(r[8] as IlStringRule).toMatchObject({ kind: 'numeric', subject: 'both', value: '15', qualifier: 'defender' });
    expect(r[9].kind).toBe('weaponLost');
    expect(r[10] as IlStringRule).toMatchObject({ kind: 'event', value: 'move-type', qualifier: 'finishing-move' });
    expect(r[11] as IlTacticRule).toMatchObject({ from: 'stand', to: 'required' });
    expect(r[12] as IlDistanceRule).toMatchObject({ range: 'long-range', movement: ['moving', 'fallback'], movementMask: 6 });
    expect((r[13] as IlDistanceRule).range).toBe('short-range'); // out-of-range code falls back like the client
    expect(r.map(ruleToString).slice(0, 4)).toEqual(['both distance short-range static', 'aggressor ability karateability', 'defender ability karateability', 'aggressor tactic speed']);
    expect(rulesOf(m, 'ability', 'defender')).toHaveLength(1);
  });

  it('decodes the action rules used by movement sheets', () => {
    const d = decodeRules(rules([str(13, 4, 'dance2'), str(14, 4, '.4'), str(15, 4, '12'), str(16, 4, 'female'), str(0, 1, 'x', 'y')]));
    expect(d.ok).toBe(true);
    expect(d.rules.map((x) => `${x.className}:${x.kind}:${x.subject}`)).toEqual([
      'ActionSelectionRule:actionSelection:actor', 'ActionChanceRule:actionChance:actor', 'ActionDelayRule:actionDelay:actor',
      'ActionGenderRule:actionGender:actor', 'Rule:base:aggressor',
    ]);
    expect((d.rules[1] as IlStringRule).value).toBe('.4');
  });

  it('reports what it cannot decode', () => {
    const bad = decodeRules(rules([tactic(1, 1), { type: 42, body: (w) => w.u8(1) }]));
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/unregistered rule type 42/);
    expect(bad.rules).toHaveLength(1);
    const tail = decodeRules(rules([tactic(1, 1)], [0xee]));
    expect(tail).toMatchObject({ ok: false, error: '1 bytes after the last rule' });
    expect(decodeRules(new Uint8Array([2, 0, 6, 1])).ok).toBe(false); // truncated
    expect([...tail.raw]).toEqual([1, 0, 1, 1, 1, 6, 0xee]);
  });
});

describe('move IDs and lookups', () => {
  it('numbers moves from 255 in file order and resolves 64-bit references', () => {
    const db = assignMoveIds(parseIldb(sample()));
    expect(db.moves.map((m) => m.id)).toEqual([255, 256, 257, 258]);
    expect(findMove(db, 257)?.name).toBe('Trans Stand-KS');
    expect(findMove(db, 254)).toBeUndefined();
    expect(findMove(db, 259)).toBeUndefined();
    const ref = moveRef(748, COMBAT_MASTER_RID);
    expect(ref).toBe(0x24000b8b000002ecn);
    expect(splitMoveRef(ref)).toEqual({ id: 748, rid: 0x24000b8b });
    const lib = new InterlockLibrary().add(0x24000b8b, parseIldb(sample())).add(0x3a0002f7, parseIldb(sample()), 1000);
    expect(lib.resolve(moveRef(256, 0x24000b8b))?.name).toBe('KS vs KD SegB hit static:HH');
    expect(lib.move(1002, 0x3a0002f7)?.name).toBe('Trans Stand-KS');
    expect(lib.move(256, 0x12345678)).toBeUndefined();
  });

  it('lists exchanges and stand transitions', () => {
    const db = assignMoveIds(parseIldb(sample()));
    expect(exchangeMoves(db, 'KS vs KD').map((m) => m.id)).toEqual([255, 256]);
    expect(exchangeGroups(db, 'Short KS vs KD').map((g) => g.name)).toEqual(['Short KS vs KD:Hit:HM']);
    expect(exchangeMoves(db, 'KS vs KD', true).map((m) => m.name)).toEqual(['Short KS vs KD hit']);
    expect(exchangeMoves(db, 'SS vs SP')).toEqual([]);
    expect(exchangeMoves(db, 'nonsense')).toEqual([]);
    expect(standTransitions(db, 'K').map((m) => m.name)).toEqual(['Trans Stand-KS']);
    expect(standTransitions(db, 'KarateAbility').map((m) => m.id)).toEqual([257]);
    expect(standTransitions(db, 'K', 'From')).toEqual([]);
    expect(parseExchangeKey('WS vs AB:Finishing Moves:HM')?.key).toBe('WS vs AB');
    expect(parseExchangeKey('Stand Transitions')).toBeUndefined();
  });
});

describe('manifest and animation table', () => {
  it('reads the .ildb sheet list', () => {
    const w = new W().u32(0x01000001).u32(2);
    for (const [rid, p] of [[0x24000b94, 'resource\\interlock\\newcombat-db\\AB vs AB.ilt'], [0x24000b95, 'x.ilt']] as [number, string][]) w.u32(rid).u8(p.length).str(p);
    expect(parseIldbManifest(w.bytes())).toEqual({ version: 0x01000001, entries: [
      { rid: 0x24000b94, path: 'resource\\interlock\\newcombat-db\\AB vs AB.ilt' }, { rid: 0x24000b95, path: 'x.ilt' },
    ] });
  });

  it('reads animations.tbl names and per-set .ana rids', () => {
    const w = new W().u16(4).u16(0x1a1a).u32(2);
    w.u8(11).str('AD_ADLb_ALb').u16(100).u8(4).str('Kick').u16(1386);
    w.u32(0x2400013a).u16(3);
    w.u8(6).str('shared').u32(0x2400013a).u16(2).u16(100).u32(0x8c0004b2).u16(1386).u32(0x8c000001);
    const p = 'resource\\characters\\big_male\\';
    w.u8(p.length).str(p).u32(0x3a000222).u16(1).u16(1386).u32(0x8c000002);
    const t = parseAnimationTable(w.bytes());
    expect(t.version).toBe(4);
    expect(t.names.get(100)).toBe('AD_ADLb_ALb');
    expect(t.ids.get('kick')).toBe(1386);
    expect(t).toMatchObject({ tag: 0x2400013a, declaredSets: 3 });
    expect(t.sets.map((s) => s.prefix)).toEqual(['shared', p]);
    expect(t.sets[0].anims.get(100)).toBe(0x8c0004b2);
    expect(t.sets[1].anims.get(1386)).toBe(0x8c000002);
  });
});
