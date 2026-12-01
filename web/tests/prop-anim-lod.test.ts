import { describe, expect, it } from 'vitest';
import { propAnimInterval } from '../src/world/props';

// docs/PERF.md frame round 10: animated props (vendors, fans, signs) are posed less often off screen or far away,
// with the avatars' tiers; the skipped time is played on the next update (PropCharacter).

describe('prop animation LOD', () => {
  it('on screen: every frame near, then 30, 15 and 8 times a second', () => {
    expect(propAnimInterval(0, true)).toBe(0);
    expect(propAnimInterval(2999, true)).toBe(0);
    expect(propAnimInterval(3000, true)).toBe(1 / 30);
    expect(propAnimInterval(6000, true)).toBe(1 / 15);
    expect(propAnimInterval(10000, true)).toBe(1 / 8);
  });

  it('off screen: at most 10 times a second, slower still when far', () => {
    expect(propAnimInterval(0, false)).toBe(1 / 10);
    expect(propAnimInterval(5000, false)).toBe(1 / 10);
    expect(propAnimInterval(12000, false)).toBe(1 / 8);
  });
});
