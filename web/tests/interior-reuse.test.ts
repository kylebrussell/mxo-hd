import { describe, expect, it } from 'vitest';
import { interiorNear, interiorPicks } from '../src/world/sector-build';
import { sameInterior } from '../src/world/world';

// docs/PERF.md frame round 12: a new camera cell asks every sector in reach for its interiors again; a bundle holding the
// same placements as what the sector already has is the same geometry and isn't uploaded.

const opts = { lightmaps: true, props: true };

describe('interior picks', () => {
  it('names the options and the placements taken', () => {
    expect(interiorPicks([true, false, true], opts)).toBe('11:0,2,');
    expect(interiorPicks([], opts)).toBe('11:');
    expect(interiorPicks([true], { lightmaps: false, props: true })).toBe('01:0,');
  });

  it('is the same for two cells that take the same placements, and differs when one comes into reach', () => {
    const s = { min: [1000, 0, 2000], max: [3000, 100, 4000] } as any;
    const insts = [
      { boxMin: [0, 0, 0], boxMax: [400, 300, 400] }, // world x 1000..1400, z 2000..2400
      { boxMin: [1200, 0, 1200], boxMax: [1600, 300, 1600] }, // world x 2200..2600, z 3200..3600
    ] as any[];
    const picks = (c: [number, number, number], r: number) => interiorPicks(insts.map((ii) => interiorNear(ii, s, c, r, 1200)), opts);
    const a = picks([1500, 0, 1500], 1000), b = picks([1800, 0, 1500], 1000), c = picks([1800, 0, 2400], 1000);
    expect(a).toBe('11:0,');
    expect(b).toBe(a); // another cell, the same placement in reach
    expect(c).toBe('11:0,1,'); // the second one came into reach
  });
});

describe('sameInterior', () => {
  const g = (picks?: string) => ({ picks, variant: 'x' });

  it('keeps the shown bundle when the incoming one holds the same placements', () => {
    const shown = g('11:0,');
    expect(sameInterior({ shown }, '11:0,')).toBe(shown);
    expect(sameInterior({ shown }, '11:0,1,')).toBeUndefined();
  });

  it('prefers the staged bundle (the newer), and never keeps the shown one behind a different staged one', () => {
    const shown = g('11:0,'), staged = g('11:0,1,');
    expect(sameInterior({ shown, staged }, '11:0,1,')).toBe(staged);
    expect(sameInterior({ shown, staged }, '11:0,')).toBeUndefined();
  });

  it('keeps nothing without picks (bundles from before picks were recorded)', () => {
    expect(sameInterior({ shown: g(undefined) }, undefined)).toBeUndefined();
    expect(sameInterior({ shown: g(undefined) }, '11:')).toBeUndefined();
    expect(sameInterior({}, '11:')).toBeUndefined();
  });
});
