import { describe, expect, it } from 'vitest';
import { sameMatrix } from '../src/world/world';

// docs/PERF.md frame round 13: World.draw reuses the sectors' part of the last draw only while the unjittered view is
// exactly the same.

describe('sameMatrix', () => {
  it('is true only for exactly equal matrices', () => {
    const a = new Float32Array(16).map((_, i) => i * 0.5), b = Float32Array.from(a);
    expect(sameMatrix(a, b)).toBe(true);
    b[15] += 1e-6;
    expect(sameMatrix(a, b)).toBe(false);
    const c = Float32Array.from(a); c[0] = -0.0001;
    expect(sameMatrix(a, c)).toBe(false);
  });
});
