/**
 * docs/PERF.md "HUD round 2": the HUD's renders remember the inputs they last drew, and skip the DOM when those are the
 * same. The 250 ms timer and every state change still call them (cooldowns, the cast bar, distances and the compass
 * move with time), but a render whose inputs held does no DOM reads or writes, so nothing waits on a value change.
 * A render's inputs must list every value it shows: one left out (or added to the render later) stops updating.
 */
export class RenderInputs {
  private last = new Map<string, unknown[]>();
  /** Renders skipped / done (for tests and the perf harness). */
  skipped = 0;
  drawn = 0;
  /** Off (`?hudlazy=0`, or `enabled = false`): every render draws, as before. */
  enabled = typeof location === 'undefined' || new URLSearchParams(location.search).get('hudlazy') !== '0';

  /**
   * True when `key`'s inputs differ from the last call's (or there was none), and records them; false when they're
   * the same (Object.is, element by element), so the caller can skip its DOM work.
   */
  changed(key: string, ...values: unknown[]): boolean {
    const prev = this.last.get(key);
    if (this.enabled && prev && prev.length === values.length && prev.every((v, i) => Object.is(v, values[i]))) { this.skipped++; return false; }
    this.last.set(key, values);
    this.drawn++;
    return true;
  }

  /** Forgets one key's inputs (or all), so its next render draws. */
  reset(key?: string) { if (key === undefined) this.last.clear(); else this.last.delete(key); }
}
