import { describe, expect, it } from 'vitest';
import { QUALITY, desiredTier, planBand, planBreaks } from '../src/world/quality';
import { layerSettled } from '../src/world/world';

// docs/PERF.md frame round 9: World.plan skips a settled sector whose distance stays inside the band between two of
// planBreaks' distances since its last full plan. That is only right if every want the plan computes is the same
// anywhere inside a band: checked here against the plan's own comparisons, for every preset and current tier.

const INTERIOR_CELL = 1500; // world.ts

/** The wants World.plan computes from a distance (ext tier, silhouette with and without one shown, interiors). */
function wants(d: number, q: typeof QUALITY.high, current: number) {
  return [desiredTier(d, q, current), d < q.slod * 1.1, d < q.slod, q.interior > 0 && d < q.interior + INTERIOR_CELL].join(',');
}

describe('plan bands', () => {
  it('breaks are sorted and unique, and cover the tier edges and their margins', () => {
    const q = QUALITY.high;
    const b = planBreaks(q, q.interior + INTERIOR_CELL);
    for (let i = 1; i < b.length; i++) expect(b[i]).toBeGreaterThan(b[i - 1]);
    for (const x of [q.near, q.mid, q.far, q.near - 720, q.near + 720, q.slod, q.slod * 1.1, q.interior + INTERIOR_CELL]) expect(b).toContain(x);
    expect(planBreaks(QUALITY.low, 0 + INTERIOR_CELL)).not.toContain(INTERIOR_CELL); // no interiors on low
  });

  it('planBand returns the open interval around d, and an empty one on a break', () => {
    const b = [10, 20, 30];
    expect(planBand(b, 0)).toEqual([-Infinity, 10]);
    expect(planBand(b, 15)).toEqual([10, 20]);
    expect(planBand(b, 35)).toEqual([30, Infinity]);
    expect(planBand(b, 20)).toEqual([20, 20]);
  });

  it('every want is the same anywhere inside a band (every preset, every current tier, lod bias)', () => {
    let rnd = 12345;
    const rand = () => (rnd = (rnd * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (const base of Object.values(QUALITY)) {
      for (const lodBias of [1, 0.75, 1.3]) {
        const q = { ...base, lodBias };
        const breaks = planBreaks(q, q.interior + INTERIOR_CELL);
        for (let n = 0; n < 800; n++) {
          const d0 = rand() * q.slod * 1.3;
          const [lo, hi] = planBand(breaks, d0);
          if (!(d0 > lo && d0 < hi)) continue;
          const span = Math.min(hi, q.slod * 2) - Math.max(lo, 0);
          const d1 = Math.max(lo, 0) + rand() * span;
          if (!(d1 > lo && d1 < hi)) continue;
          for (const current of [-1, 0, 1, 2]) expect(wants(d1, q, current), `${q.name} ${d0} -> ${d1} (${lo}, ${hi}) tier ${current}`).toBe(wants(d0, q, current));
        }
      }
    }
  });

  it('a sector crossing an edge changes band', () => {
    const q = QUALITY.high, breaks = planBreaks(q, q.interior + INTERIOR_CELL);
    const [, hi] = planBand(breaks, q.near - 10);
    expect(hi).toBe(q.near);
    expect(desiredTier(q.near + 10, q, -1)).not.toBe(desiredTier(q.near - 10, q, -1));
  });
});

describe('settled layers', () => {
  const g = (variant: string) => ({ variant });
  it('settled: nothing in flight or staged, and it shows what is wanted (or nothing)', () => {
    expect(layerSettled({ shown: g('1') }, '1')).toBe(true);
    expect(layerSettled({}, null)).toBe(true);
    expect(layerSettled({ shown: g('1') }, '0')).toBe(false); // a new tier is wanted
    expect(layerSettled({ shown: g('1') }, null)).toBe(false); // it should go
    expect(layerSettled({}, '0')).toBe(false); // wanted, not loaded (a failed job is retried by the next full plan)
    expect(layerSettled({ shown: g('1'), staged: g('0') }, '1')).toBe(false);
    expect(layerSettled({ shown: g('1'), pending: { variant: '0' } }, '1')).toBe(false);
  });
});
