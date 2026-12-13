import { describe, expect, it } from 'vitest';
import { ElevatorRide, missionFloor } from '../src/game/elevator-ride';

it('marks the seventh floor for the first mission without marking unrelated cars or floors', () => {
  const wp = { door: 0x19500130, pos: [59600, 2545, 31300] };
  const panel = { sector: 405, pos: [59810, 2528, 32900] };
  expect(missionFloor(panel, wp)).toBe(true);
  expect(missionFloor({ ...panel, pos: [59810, 128, 32900] }, wp)).toBe(false);
  expect(missionFloor({ ...panel, sector: 404 }, wp)).toBe(false);
  expect(missionFloor({ ...panel, pos: [56010, 2528, 30500] }, wp)).toBe(false);
  expect(missionFloor(panel)).toBe(false);
});

/**
 * The final sweep's ride: panel 0x2f005bc, floor 17 -> 18, feet 6895 -> 7295 (a 400 step). The server's own-view
 * teleport (absolute, on the new floor) and the 81 42 ding come in either order. A little host below plays both
 * messages the way play.ts applies them: the own view sets the feet (onOwnCorrection), the ding asks the ride.
 */
function host(start: number) {
  const ride = new ElevatorRide();
  let feet = start;
  return {
    ride,
    get feet() { return feet; },
    pick() { ride.begin(feet); },
    ownView(y: number) { feet = y; ride.server(y); },
    ding(dy: number) { const r = ride.arrive(feet, dy); feet = r.y; return r.source; },
  };
}

describe('elevator arrival', () => {
  it('ding first, then the own-view teleport: one floor', () => {
    const h = host(6895);
    h.pick();
    expect(h.ding(400)).toBe('step');
    expect(h.feet).toBe(7295);
    h.ownView(7295);
    expect(h.feet).toBe(7295);
  });

  it('own-view teleport first, then the ding: still one floor (was 7695)', () => {
    const h = host(6895);
    h.pick();
    h.ownView(7295);
    expect(h.ding(400)).toBe('server');
    expect(h.feet).toBe(7295);
  });

  it("keeps the server's height when it is on the destination floor but not exactly the step", () => {
    const h = host(6895);
    h.pick();
    h.ownView(7299.5);
    h.ding(400);
    expect(h.feet).toBe(7299.5);
  });

  it('a server correction to elsewhere before the ding does not stand; the step from the start does', () => {
    const h = host(6895);
    h.pick();
    h.ownView(6890); // a small correction on the old floor
    expect(h.ding(400)).toBe('step');
    expect(h.feet).toBe(7295);
  });

  it('going down, both orders', () => {
    for (const serverFirst of [false, true]) {
      const h = host(4795);
      h.pick();
      if (serverFirst) h.ownView(2395);
      h.ding(-2400);
      if (!serverFirst) h.ownView(2395);
      expect(h.feet).toBe(2395);
    }
  });

  it('a ding with no ride under way steps from where we are; own views outside a ride are ignored', () => {
    const h = host(1000);
    h.ownView(1005);
    expect(h.ride.riding).toBe(false);
    h.ding(400);
    expect(h.feet).toBe(1405);
  });

  it('each ride starts afresh (cancel and a second ride)', () => {
    const h = host(6895);
    h.pick();
    h.ownView(7295);
    h.ride.cancel();
    expect(h.ride.riding).toBe(false);
    h.pick();
    h.ding(-400);
    expect(h.feet).toBe(6895);
  });
});
