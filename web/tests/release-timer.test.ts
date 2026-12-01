import { describe, expect, it } from 'vitest';
import { ReleaseTimer, RELEASE_TIME_MAX } from '../src/ui/parity/release-timer';

describe('the release timer', () => {
  function timer() {
    let now = 0, dead = false;
    const sent: string[] = [];
    const t = new ReleaseTimer({ send: (b, note) => sent.push(`${b[0].toString(16)} ${b[1].toString(16)} ${note}`), dead: () => dead, now: () => now });
    return { t, sent, die: () => { dead = true; }, live: () => { dead = false; }, at: (ms: number) => { now = ms; } };
  }

  it("counts ui_ReleaseTimeMax's 590 s down and reconstructs itself at zero", () => {
    const x = timer();
    expect(RELEASE_TIME_MAX).toBe(590);
    expect(x.t.tick()).toBe(false);
    x.die(); x.at(1000);
    expect(x.t.tick()).toBe(true);
    expect(x.t.fraction()).toBe(1);
    x.at(1000 + 295_000);
    x.t.tick();
    expect(x.t.fraction()).toBeCloseTo(0.5, 5);
    x.at(1000 + 590_000);
    x.t.tick();
    x.t.tick();
    expect(x.sent).toEqual(['81 4c 81 4c reconstruct (auto)']);
    expect(x.t.reconstruct('button')).toBe(false); // once
  });

  it('Reconstruct sends 81 4c once; the respawn heal resets it', () => {
    const x = timer();
    expect(x.t.reconstruct('button')).toBe(false); // not dead
    x.die(); x.t.tick();
    expect(x.t.reconstruct('button')).toBe(true);
    x.at(600_000); x.t.tick();
    expect(x.sent).toEqual(['81 4c 81 4c reconstruct (button)']);
    x.live();
    expect(x.t.tick()).toBe(false);
    expect([x.t.diedAt, x.t.sent]).toEqual([null, null]);
    x.die(); x.at(700_000); x.t.tick();
    expect(x.t.fraction()).toBe(1);
  });
});
