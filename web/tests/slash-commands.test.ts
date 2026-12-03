import { describe, expect, it } from 'vitest';
import { danceStance } from '../src/ui/s8social/commands';
import { nearestHardlineText, nearestOf } from '../src/ui/parity/hardline-waypoint';

describe('/danceN (client.dll 0x622235e0)', () => {
  it('sends stance 0x11 + N - 1 for N 1..5, a random one of them for /dance', () => {
    expect(['dance1', 'dance2', 'dance3', 'dance4', 'dance5'].map((w) => danceStance(w))).toEqual([0x11, 0x12, 0x13, 0x14, 0x15]);
    expect(danceStance('dance', () => 0)).toBe(0x11);
    expect(danceStance('dance', () => 0.999)).toBe(0x15);
  });
});

describe('/hardline (client.dll 0x621c6930)', () => {
  it("says the Operator's line", () => {
    expect(nearestHardlineText('Mara Central')).toBe("The closest synchronized hardline is Mara Central.  I've created a waypoint for you to follow.");
    // st_hardlinenames "District.Name" is split at its first '.' (0x621c6a08)
    expect(nearestHardlineText('Richland.Mara (Central)')).toBe("The closest synchronized hardline is Mara (Central) in Richland.  I've created a waypoint for you to follow.");
    expect(nearestHardlineText('X.A$&B')).toBe("The closest synchronized hardline is A$&B in X.  I've created a waypoint for you to follow.");
  });
  it('picks the nearest booth', () => {
    const list = [{ name: 'a', pos: [0, 0, 1000] }, { name: 'b', pos: [100, 0, 0] }];
    expect(nearestOf(list, [0, 0, 0])?.name).toBe('b');
    expect(nearestOf([], [0, 0, 0])).toBeNull();
  });
});
