import { describe, expect, it } from 'vitest';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { hasPlayE2e, playE2eNames } from '../src/e2e/registry';

// The expected names come from the folder itself, so a PR adding a check adds a file and touches no shared list.
const files = readdirSync(fileURLToPath(new URL('../src/e2e/play/', import.meta.url))).filter((f) => f.endsWith('.ts')).map((f) => f.slice(0, -3)).sort();

describe('the play.html e2e registry (src/e2e/play/*.ts)', () => {
  it('finds one check per file, by file name', () => {
    expect(files.length).toBeGreaterThanOrEqual(15);
    expect(playE2eNames()).toEqual(files);
    for (const n of files) expect(hasPlayE2e(n)).toBe(true);
  });

  it("leaves play.ts's own checks to play.ts", () => {
    for (const n of ['create', 'items', 'perf', 'world', 'pad', 'worker', 'mission', 'fight', 'opener', 'throws', 'travel', 'jackout', 'relog']) expect(hasPlayE2e(n)).toBe(false);
    expect(hasPlayE2e(null)).toBe(false);
  });
});
