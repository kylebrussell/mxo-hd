import { describe, expect, it } from 'vitest';
import { hasPlayE2e, playE2eNames } from '../src/e2e/registry';

describe('the play.html e2e registry (src/e2e/play/*.ts)', () => {
  it('finds one check per file, by file name', () => {
    expect(playE2eNames()).toEqual(['bartext', 'compile', 'conditions', 'emptyslots', 'exppips', 'listcolors', 'map', 'parity', 'pda', 'portrait', 'pvp', 'skiptutorial', 'slotnumbers', 'social', 'target', 'targetclear']);
  });

  it("leaves play.ts's own checks to play.ts", () => {
    for (const n of ['create', 'items', 'perf', 'world', 'pad', 'worker', 'mission', 'fight', 'opener', 'throws', 'travel', 'jackout', 'relog']) expect(hasPlayE2e(n)).toBe(false);
    expect(hasPlayE2e(null)).toBe(false);
  });
});
