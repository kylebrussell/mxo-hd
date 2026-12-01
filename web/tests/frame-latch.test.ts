import { describe, expect, it } from 'vitest';
import { FrameLatch } from '../src/render/frame-latch';

/** docs/RENDER-WORKER.md "Late latch": the worker's frame start against a scripted clock. */
function setup(latchMs = 4) {
  let fresh = false;
  const draws: string[] = [];
  let timer: { f: () => void } | null = null;
  const l = new FrameLatch({
    hasFresh: () => fresh,
    draw: () => { draws.push(fresh ? 'fresh' : 'old'); fresh = false; },
    setTimer: (f) => (timer = { f }),
    clearTimer: (t) => { if (timer === t) timer = null; },
  }, latchMs);
  return {
    l, draws,
    arrive: () => { fresh = true; l.camera(); },
    expire: () => { const t = timer; timer = null; t?.f(); },
    waiting: () => timer !== null,
  };
}

describe('the late latch', () => {
  it('draws at once when the vblank\'s camera is already there', () => {
    const s = setup();
    s.arrive();
    s.l.vblank();
    expect([s.draws, s.waiting()]).toEqual([['fresh'], false]);
  });

  it('waits for a camera that is late, and draws as soon as it comes', () => {
    const s = setup();
    s.l.vblank();
    expect([s.draws, s.waiting()]).toEqual([[], true]);
    s.arrive();
    expect([s.draws, s.waiting(), s.l.stats]).toEqual([['fresh'], false, { frames: 1, waited: 1, caught: 1 }]);
  });

  it('draws the last camera when the wait runs out; a camera after that waits for the next vblank', () => {
    const s = setup();
    s.l.vblank();
    s.expire();
    expect(s.draws).toEqual(['old']);
    s.arrive(); // not waiting any more: no draw outside a vblank
    expect(s.draws).toEqual(['old']);
    s.l.vblank();
    expect(s.draws).toEqual(['old', 'fresh']);
    expect(s.l.stats).toEqual({ frames: 2, waited: 1, caught: 0 });
  });

  it('a wait still running at the next vblank is that vblank\'s frame (never two draws)', () => {
    const s = setup();
    s.l.vblank();
    s.l.vblank();
    expect([s.draws, s.l.stats.waited]).toEqual([[], 1]);
    s.arrive();
    expect(s.draws).toEqual(['fresh']);
  });

  it('latch 0 draws at once with whatever camera it has', () => {
    const s = setup(0);
    s.l.vblank();
    expect([s.draws, s.waiting()]).toEqual([['old'], false]);
  });
});
