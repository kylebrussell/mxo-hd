import { describe, expect, it } from 'vitest';
import { RenderInputs } from '../src/ui/uia/dirty';

// docs/PERF.md "HUD round 2": a render whose inputs held skips the DOM; any change draws at once.
describe('HUD render inputs', () => {
  it('draws the first time, skips while the inputs hold, and draws the moment one changes', () => {
    const r = new RenderInputs();
    expect(r.changed('vitals', 'Neo', 50, 420, 420)).toBe(true);
    expect(r.changed('vitals', 'Neo', 50, 420, 420)).toBe(false);
    expect(r.changed('vitals', 'Neo', 50, 419, 420)).toBe(true);
    expect(r.changed('vitals', 'Neo', 50, 419, 420)).toBe(false);
    expect(r.skipped).toBe(2);
    expect(r.drawn).toBe(2);
  });

  it('keeps each key apart, and compares objects by identity (a new entity or name lookup draws)', () => {
    const r = new RenderInputs();
    const named = { name: 'ability 12' };
    expect(r.changed('slot0:1', 12, named)).toBe(true);
    expect(r.changed('slot0:2', 12, named)).toBe(true);
    expect(r.changed('slot0:1', 12, named)).toBe(false);
    expect(r.changed('slot0:1', 12, { name: 'ability 12' })).toBe(true);
  });

  it('treats a different number of inputs, undefined and NaN as values', () => {
    const r = new RenderInputs();
    expect(r.changed('t', undefined)).toBe(true);
    expect(r.changed('t', undefined)).toBe(false);
    expect(r.changed('t', undefined, undefined)).toBe(true);
    expect(r.changed('n', NaN)).toBe(true);
    expect(r.changed('n', NaN)).toBe(false);
    expect(r.changed('z', 0)).toBe(true);
    expect(r.changed('z', -0)).toBe(true);
  });

  it('draws every time when off (?hudlazy=0), and after a reset', () => {
    const r = new RenderInputs();
    r.changed('cast', 1);
    r.reset('cast');
    expect(r.changed('cast', 1)).toBe(true);
    r.enabled = false;
    expect(r.changed('cast', 1)).toBe(true);
    expect(r.changed('cast', 1)).toBe(true);
  });
});
