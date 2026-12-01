import { describe, expect, it } from 'vitest';
import { StaticGrid, drawableStatics, pickStatics, pickStaticsIn, type PlanEntry, type StaticObject } from '../src/world/objects';
import { BOOTH_GOID } from '../src/net/session';

// docs/PERF.md "HUD round 3": the doors' and booths' plan picks the same statics as before without allocating.
type V3 = [number, number, number];
const stat = (i: number, mxoId: number, pos: V3, door: boolean, goid = 6954): StaticObject => ({
  key: 'k' + i, mxoId, sector: 0, staticId: i, goid, pos, quat: [0, 0, 0, 1], yaw: i * 0.1, source: 'sector', door,
} as unknown as StaticObject);

/** The plan as it was written before (a Map of arrays and Math.hypot per static). */
function oldPick(statics: StaticObject[], live: Set<number>, near: (p: V3) => boolean): string[] {
  const out: string[] = [];
  const placed = new Map<number, V3[]>();
  for (const o of statics) {
    if (!(o.door || o.goid === BOOTH_GOID) || live.has(o.mxoId) || !near(o.pos)) continue;
    const at = placed.get(o.mxoId);
    if (at?.some((p) => Math.hypot(p[0] - o.pos[0], p[1] - o.pos[1], p[2] - o.pos[2]) < 5)) continue;
    if (at) at.push(o.pos); else placed.set(o.mxoId, [o.pos]);
    out.push('s' + o.key);
  }
  return out;
}

describe('world objects plan', () => {
  it("picks the same statics as the old plan: reach, live views, the first of a spot's repeats", () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const statics: StaticObject[] = [];
    for (let i = 0; i < 600; i++) {
      const id = 100 + Math.floor(rnd() * 60);
      const base: V3 = [Math.floor(rnd() * 20) * 400, 0, Math.floor(rnd() * 20) * 400];
      // repeats of a server id at nearly the same spot (both sides of a door), some further apart
      const pos: V3 = [base[0] + (rnd() < 0.5 ? rnd() * 3 : rnd() * 40), 0, base[2]];
      const kind = rnd();
      statics.push(stat(i, id, pos, kind < 0.6, kind > 0.85 ? BOOTH_GOID : 6954));
    }
    const list = drawableStatics(statics);
    const passed = new Uint8Array(list.length);
    const want = new Map<string, PlanEntry>();
    const cases: [V3, Set<number>][] = [[[4000, 0, 4000], new Set()], [[0, 0, 0], new Set([101, 105, 140])], [[7600, 0, 200], new Set([120])]];
    for (const [eye, live] of cases) {
      const near = (p: V3) => Math.hypot(p[0] - eye[0], p[2] - eye[2]) < 3000;
      want.clear();
      pickStatics(list, passed, live, near, want);
      const old = oldPick(statics, live, near);
      expect(old.length).toBeGreaterThan(10);
      expect([...want.keys()]).toEqual(old);
      for (const [k, e] of want) {
        const o = statics.find((s) => 's' + s.key === k)!;
        expect(e).toEqual({ goid: o.goid, pos: o.pos, yaw: o.yaw, state: null });
      }
    }
  });

  it("makes each static's key and entry once (the same objects every plan)", () => {
    const statics = [stat(1, 5, [0, 0, 0], true), stat(2, 5, [1, 0, 0], true), stat(3, 6, [100, 0, 0], false)];
    const list = drawableStatics(statics);
    expect(list.map((d) => d.key)).toEqual(['sk1', 'sk2']);
    expect(list[1].dups).toEqual([0]);
    const passed = new Uint8Array(list.length), a = new Map<string, PlanEntry>(), b = new Map<string, PlanEntry>();
    pickStatics(list, passed, new Set(), () => true, a);
    pickStatics(list, passed, new Set(), () => true, b);
    expect([...a.keys()]).toEqual(['sk1']);
    expect(b.get('sk1')).toBe(a.get('sk1'));
    // the first one out of reach: its repeat at the same spot is drawn instead, as before
    const c = new Map<string, PlanEntry>();
    pickStatics(list, passed, new Set(), (p) => p[0] > 0.5, c);
    expect([...c.keys()]).toEqual(['sk2']);
  });
});

describe('world objects plan from a grid (docs/PERF.md frame round 9)', () => {
  it('picks exactly what the full scan picks, plan after plan, along a walk', () => {
    let seed = 11;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const statics: StaticObject[] = [];
    for (let i = 0; i < 3000; i++) {
      const id = 100 + Math.floor(rnd() * 200);
      const base: V3 = [(rnd() - 0.3) * 40000, 0, (rnd() - 0.3) * 40000];
      statics.push(stat(i, id, base, rnd() < 0.7, rnd() > 0.9 ? BOOTH_GOID : 6954));
      // repeats of the same id at nearly the same spot, some straddling cell edges and the reach
      if (rnd() < 0.3) statics.push(stat(10000 + i, id, [base[0] + rnd() * 4, 0, base[2] + rnd() * 4], true));
    }
    const list = drawableStatics(statics);
    const grid = new StaticGrid(list);
    const pA = new Uint8Array(list.length), pB = new Uint8Array(list.length), touched: number[] = [], cand: number[] = [];
    const r = 4000;
    for (let step = 0; step < 120; step++) {
      const eye: V3 = [-8000 + step * 230, 0, -5000 + step * 170 + Math.sin(step) * 900];
      const near = (p: V3) => { const dx = p[0] - eye[0], dz = p[2] - eye[2]; return dx * dx + dz * dz < r * r; };
      const live = new Set<number>(step % 3 ? [100 + (step % 200)] : []);
      const a = new Map<string, PlanEntry>(), b = new Map<string, PlanEntry>();
      pickStatics(list, pA, live, near, a);
      pickStaticsIn(list, grid.query(eye[0], eye[2], r, cand), pB, touched, live, near, b);
      expect([...b.keys()], `step ${step}`).toEqual([...a.keys()]);
      expect(cand.length).toBeLessThan(list.length / 2);
    }
  });

  it('a query covers every cell the reach touches, ascending', () => {
    const statics = [stat(1, 1, [-1, 0, -1], true), stat(2, 2, [1023, 0, 0], true), stat(3, 3, [1025, 0, 0], true), stat(4, 4, [5000, 0, 0], true)];
    const list = drawableStatics(statics);
    const g = new StaticGrid(list);
    expect(g.query(0, 0, 10, [])).toEqual([0, 1]);
    expect(g.query(1024, 0, 10, [])).toEqual([1, 2]);
    expect(g.query(3000, 0, 2000, [])).toEqual([1, 2, 3]);
  });
});

describe('bone math without per-bone allocations', () => {
  it('fromRotTrans reads quaternion and translation at offsets as it did from views', async () => {
    const { fromRotTrans, slerp } = await import('../src/character/math');
    const q = new Float32Array([0, 0, 0, 1, 0.1, 0.7, -0.2, 0.68]), t = new Float32Array([1, 2, 3, -4, 5.5, 6]);
    const a = fromRotTrans(q.subarray(4, 8), t.subarray(3, 6), new Float32Array(16));
    const b = fromRotTrans(q, t, new Float32Array(16), 0, 4, 3);
    expect([...b]).toEqual([...a]);
    // slerp still returns a unit quaternion
    const out = new Float32Array(4);
    slerp(q, 0, q, 4, 0.3, out);
    expect(Math.hypot(...out)).toBeCloseTo(1, 6);
  });
});
