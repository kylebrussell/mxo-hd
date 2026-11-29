import { describe, expect, it } from 'vitest';
import { elevatorCandidates, FAR_UNITS, isOutside, leaveTarget, nearestRef, shaftOf } from '../src/game/mission-site';

// Synthetic doors laid out like the a70a7ff96 run's Office site: the data files' lobby row at 27800, 545, 13700 (the
// briefing's area point), the measured car 990 units away at 28500, 545 / 1745, 14400, and another building's car.
const door = (mxoId: number, x: number, y: number, z: number, goid = 417) => ({ mxoId, goid, pos: [x, y, z] as [number, number, number] });
const lobby = door(0x0d100028, 28500, 545, 14400);
const floor = door(0x0d10001c, 28500, 1745, 14400);
const mid = door(0x0d10001d, 28505, 1145, 14398, 419);
const other = door(0x0d100040, 30900, 545, 14400);
const plainDoor = door(0x0d100002, 27900, 545, 13600, 360);
const doors = [other, floor, plainDoor, lobby, mid];
const area: [number, number, number] = [27800, 545, 13700];

describe('mission site elevator', () => {
  it('finds the car beyond the old 800-unit ring around the area point, nearest first, at that floor only', () => {
    const c = elevatorCandidates(doors, { floorY: area[1], near: [area] });
    expect(c.map((d) => d.mxoId)).toEqual([lobby.mxoId]); // 990 away; the other car is 3,400 away; no floor doors
    expect(elevatorCandidates(doors, { floorY: area[1], near: [area], radius: 4000 }).map((d) => d.mxoId)).toEqual([lobby.mxoId, other.mxoId]);
  });
  it('puts a door the waypoint names first', () => {
    const c = elevatorCandidates(doors, { floorY: 545, near: [area], named: [other.mxoId], radius: 4000 });
    expect(c[0].mxoId).toBe(other.mxoId);
  });
  it('groups a shaft bottom first and skips other goids', () => {
    expect(shaftOf(doors, floor).map((d) => d.pos[1])).toEqual([545, 1145, 1745]);
  });
});

describe('leaving the area (MissionExit)', () => {
  const refs = [area, lobby.pos, floor.pos];
  it('the run-2 end point was inside: 56 m from the floor car', () => {
    const end: [number, number, number] = [33974, 1693, 15664];
    expect(nearestRef(refs, end)).toBeLessThan(FAR_UNITS);
    expect(isOutside(refs, end)).toBe(false);
  });
  it('leaveTarget clears every reference by the margin, at the start height', () => {
    const from: [number, number, number] = [28600, 1695, 14500];
    const t = leaveTarget(refs, from, { margin: 1500 });
    expect(t[1]).toBe(1695);
    expect(nearestRef(refs, t)).toBeGreaterThanOrEqual(FAR_UNITS + 1500);
    expect(nearestRef(refs, t)).toBeLessThan(FAR_UNITS + 1700);
  });
  it('leaveTarget from the centre still picks a direction', () => {
    const t = leaveTarget([[0, 0, 0]], [0, 0, 0], { margin: 0 });
    expect(Math.hypot(t[0], t[2])).toBeGreaterThanOrEqual(FAR_UNITS);
  });
});
