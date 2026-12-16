import { describe, expect, it } from 'vitest';
import { approach, missionStep, trackedObjectives } from '../src/game/mission-guide';
import type { MissionState } from '../src/game/missions';
import { cycleTargets } from '../src/ui/core';
import type { NavWorld } from '../src/world/nav';
import { doorwayStep, PASSABLE, type ObjectIndex } from '../src/world/objects';

// The Internuncio, with the two briefings a player receives during the handoff.
const campbell = { sector: 1349, areaA: [59700, -55, 10700], areaB: [59700, -55, 11300] };
const gagarin = { sector: 35, areaA: [44200, 145, 6300], areaB: [44800, 145, 6300] };
const first = { pos: [59700, 1145, 11300], door: 1349 << 20 };
const second = { pos: [44800, 2145, 6300], door: 35 << 20 };
const panel = { pos: [59900, -72, 11310], mxoId: 3 };
const objects = {
  elevatorDoorsNear: () => [{ o: { sector: 1349, pos: [59700, -200, 11300] } }],
  usableNear: () => [{ o: panel, kind: 'panel' }],
  elevatorShaft: () => [{ panel, button: 1 }, { panel: { pos: [59900, 1128, 11310] }, button: 4 }],
  doorState: () => null,
} as unknown as ObjectIndex;
const world = (inside = true) => ({
  locate: () => ({ sector: { outdoorRegions: 1, info: { index: 1349 } }, region: inside ? 1 : 0, poly: {}, floorY: 0 }),
  clearance: () => Infinity,
}) as unknown as NavWorld;
function state(next = false, done = false) {
  const phase = next ? 1 : 0;
  return {
    phase, openObjectives: () => done ? [] : [{ phase }],
    active: {
      briefings: next ? [campbell, gagarin] : [campbell],
      waypoints: new Map([[0, next ? second : first]]),
      objectives: new Map([[0, { phase, doneAt: done ? 1 : undefined }]]),
    },
    npcFor: () => ({ name: 'Campbell', pos: [58379, 1095, 12850] }),
  } as unknown as MissionState;
}

describe('Welcome to the Matrix', () => {
  const welcome = { sector: 405, areaA: [59700, 145, 33600], areaB: [59800, 145, 33100] };
  const cast = [{ name: 'Abalakin', pos: [58102, 2495, 31391] }, { name: 'Rigel', pos: [59421, 2495, 31582] },
    { name: 'Crow', pos: [58517, 2495, 32242] }];
  const intro = (done = 0) => ({
    phase: 0, openObjectives: () => [2, 1, 0].filter(goal => goal >= done).map(goal => ({ phase: 0, goal })),
    active: { briefings: [welcome], waypoints: new Map([[0, { pos: [59600, 2545, 31300], door: 30015019 }]]), objectives: new Map() },
    npcFor: ({ goal }: { goal: number }) => cast[goal],
  }) as unknown as MissionState;
  const street = (p: [number, number, number]) => missionStep(intro(), world(false), objects, p);
  it('leads out of Uriah, around corners and up the ramp, including after reconnect', () => {
    expect(street([12300, -704, 59700])?.pos).toEqual([11500, -705, 57700]);
    expect(street([11655, -705, 57860])?.pos).toEqual([22500, -705, 57700]);
    expect(street([22500, -705, 56000])?.pos).toEqual([22500, -715, 43000]);
    expect(street([27000, -715, 43000])?.pos).toEqual([32600, -715, 43000]);
    expect(street([32600, -715, 41300])?.label).toBe('Up the ramp');
    expect(street([51000, 85, 35000])?.pos).toEqual([59700, 95, 34300]);
    expect(street([59700, 95, 34400])?.label).toBe('Entrance');
  });
  it('guides through the lobby, then to floor seven and the first unfinished contact', () => {
    let opened = false;
    const index = { ...objects, doorsNear: () => [{}], doorState: () => opened ? 0x834 : null,
      elevatorDoorsNear: () => [{ o: { sector: 405, pos: [59800, 0, 33100] } }],
      elevatorShaft: () => [{ panel: { pos: [59810, 2528, 32900] }, button: 7 }],
    } as unknown as ObjectIndex;
    const lobby = { ...world(), locate: () => ({ sector: { outdoorRegions: 1, info: { index: 405 } }, region: 1 }) } as unknown as NavWorld;
    const door = () => missionStep(intro(), world(false), index, [59700, 95, 33700]);
    expect(door()?.label).toBe('Open the door');
    opened = true;
    expect(door()?.label).toBe('Enter the lobby');
    expect(missionStep(intro(), lobby, index, [59700, 95, 33500])?.floor).toBe(7);
    for (let i = 0; i < cast.length; i++) {
      expect(trackedObjectives(intro(i)).map(o => o.goal)).toEqual([i]);
      expect(missionStep(intro(i), lobby, index, [59800, 2495, 33200])?.label).toBe(cast[i].name);
    }
  });
});

describe('mission route', () => {
  it('retains the return ride after completion and stops guiding outdoors', () => {
    const s = { active: null, exitBriefing: campbell, openObjectives: () => [] } as unknown as MissionState;
    expect(missionStep(s, world(), objects, [59100, 1095, 11500])?.floor).toBe(1);
    expect(missionStep(s, world(), objects, [59700, -105, 11200])?.label).toBe('Exit');
    expect(missionStep(s, world(false), objects, [59700, -105, 10600])).toBeNull();
  });
  it('helps an open doorway without adding speed or pulling a player through a wall', () => {
    const door = { pos: [0, 0, 0] as [number, number, number], yaw: 0 };
    const from: [number, number, number] = [105, 95, -20], to: typeof from = [105, 95, -10];
    const open = [...PASSABLE][0];
    const [x, , z] = doorwayStep(from, to, door, open);
    expect(x).toBeLessThan(105);
    expect(Math.hypot(x - 105, z + 20)).toBeCloseTo(10);
    expect(doorwayStep(from, to, door, null)).toEqual(to);
    expect(doorwayStep(from, [105, 95, -30], door, open)).toEqual([105, 95, -30]);
    expect(doorwayStep(from, [115, 95, -20], door, open)).toEqual([115, 95, -20]);
  });
  it('guides a player outside to the street door before the upstairs contact', () => {
    expect(missionStep(state(), world(false), objects, [59700, -105, 10200])).toMatchObject({
      label: 'Entrance', pos: [59700, -105, 10700],
    });
  });
  it('selects the floor from the actual shaft even below sea level', () => {
    expect(missionStep(state(), world(), objects, [59700, -105, 10900])).toMatchObject({ floor: 4, panelId: 3 });
    expect(missionStep(state(), world(), objects, [59700, 1095, 11200])?.label).toBe('Campbell');
  });
  it('selects the lobby after the pickup, including after an early change of destination', () => {
    for (const s of [state(false, true), state(true)]) {
      expect(missionStep(s, world(), objects, [59100, 1095, 11500])?.floor).toBe(1);
      expect(missionStep(s, world(), objects, [59700, -105, 11300])?.label).toBe('Exit');
    }
    expect(missionStep(state(true), world(false), objects, [59700, -105, 10400])?.pos).toEqual([44200, 95, 6300]);
  });
  it('can still find the lobby on reconnect when only the new briefing is restored', () => {
    const s = state(true);
    s.active!.briefings.shift();
    expect(missionStep(s, world(), objects, [59100, 1095, 11500])?.floor).toBe(1);
  });
  it('stops at a closed door and advances when the same door opens', () => {
    let open = false;
    const nav = { ...world(), clearance: () => open ? Infinity : 200,
      route: () => ({ waypoints: [[198, 0], [220, 0]] }) } as unknown as NavWorld;
    const index = { ...objects, doorsNear: () => [{ pos: [200, 0, 0] }] } as unknown as ObjectIndex;
    const next = () => approach(nav, index, [0, 95, 0], { label: 'Crow', pos: [400, 95, 0] });
    expect(next()).toMatchObject({ via: 'Door', pos: [200, 95, 0] });
    open = true;
    expect(next().via).toBeUndefined();
  });
  it('puts a reachable mission opponent ahead of Crow while keeping other targets available', () => {
    const people = [1, 2, 3, 4].map(view => ({ view, kind: 'npc' as const, isDead: view === 3, health: view === 4 ? 0 : 100 }));
    expect(cycleTargets(people, 2).map(x => x.view)).toEqual([2, 1]);
    expect(cycleTargets(people).map(x => x.view)).toEqual([1, 2]);
  });
});
