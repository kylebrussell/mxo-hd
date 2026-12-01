import { describe, expect, it } from 'vitest';
import { E2E_HOME, HOME_HARDLINE, homePlan, untilNavAt, type V3 } from '../src/game/e2e-home';

describe("the base e2e's start", () => {
  it('is WebRunner\'s seeded spot beside the dev observer (proxy/DevServer.cs)', () => {
    expect(E2E_HOME).toEqual([17020, 495, 2693]);
    expect(Math.hypot(17320 - E2E_HOME[0], 2693 - E2E_HOME[2])).toBe(300); // WebWatcher
  });

  it('no longer drifts with the database: every run starts the walk at home', () => {
    // The old start was the spawn, and the walk ends (+600, +400) from it: five runs put the coordinator's character at
    // (20374.5, 4954.5), where the relay check failed. Each of those spawns now moves home first.
    let spawn: V3 = [17000, 495, 2300];
    for (let run = 0; run < 6; run++) {
      const plan = homePlan(1, spawn);
      const start = plan.go === 'move' || plan.go === 'stay' ? E2E_HOME : spawn;
      expect(start).toEqual(E2E_HOME);
      spawn = [start[0] + 600, 495, start[2] + 400]; // where the walk (and the indoor check's way back) leaves it
    }
    expect(homePlan(1, [20374.5, 495, 4954.5])).toEqual({ go: 'move' });
    expect(homePlan(1, E2E_HOME)).toEqual({ go: 'stay' });
  });

  it('takes the Mara Central hardline home from another city, and skips the Loading Area', () => {
    expect(homePlan(2, [0, 0, 0])).toEqual({ go: 'trip', logical: 1, hardline: HOME_HARDLINE });
    expect(homePlan(3, [0, 0, 0])).toMatchObject({ go: 'trip', logical: 1 });
    expect(homePlan(undefined, [0, 0, 0]).go).toBe('none');
    expect(homePlan(1, null).go).toBe('none');
  });
});

describe('waiting for the nav at home after a move', () => {
  it('asks for the nav until it locates home, and reports the wait', async () => {
    let t = 0, loadedAt = 350, asked = 0;
    const ms = await untilNavAt(() => t >= loadedAt, () => { asked++; }, 20000, 100, async (d) => { t += d; }, () => t);
    expect(ms).toBe(400);
    expect(asked).toBe(4);
    loadedAt = Infinity; t = 0;
    expect(await untilNavAt(() => t >= loadedAt, () => {}, 1000, 100, async (d) => { t += d; }, () => t)).toBeNull();
  });

  it('does not wait when the nav is already there', async () => {
    let asked = 0;
    expect(await untilNavAt(() => true, () => { asked++; }, 1000, 100, async () => {}, () => 0)).toBe(0);
    expect(asked).toBe(0);
  });
});
