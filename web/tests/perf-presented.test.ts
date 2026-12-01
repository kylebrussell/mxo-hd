import { describe, expect, it } from 'vitest';
import { FrameWindow } from '../src/perf/perf';

/** docs/RENDER-WORKER.md "Frame pacing": the presented frames of a window, and the latency of fresh ones only. */
describe('FrameWindow presented frames', () => {
  it('counts every presented frame; the page-to-submit latency only for frames that drew a fresh camera', () => {
    const w = new FrameWindow();
    const t = w.t0;
    w.presented(t + 10, 9, 3, t + 1);
    w.presented(t + 18, undefined, 3, t + 1); // the same camera drawn again on the next vblank: not latency
    w.presented(t + 26, 11, 3, t + 15);
    w.presented(t + 34, undefined, 3, t + 15);
    w.presented(t - 5, 4, 3, t - 9); // sent before the window opened: not this window's
    const r = w.stop().presented!;
    expect(r.frames).toBe(4);
    expect(r.toSubmitMs.n).toBe(2);
    expect([r.toSubmitMs.p50 >= 9, r.toSubmitMs.max]).toEqual([true, 11]);
  });
});
