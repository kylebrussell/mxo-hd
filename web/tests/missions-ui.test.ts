import { describe, expect, it } from 'vitest';
import { project, metres, lineSeconds, objectiveDirection, routeMarker } from '../src/ui/uia/missions';

it('points toward an objective in the same orientation as the map', () => {
  expect(objectiveDirection(0, 500)).toBe('N');
  expect(objectiveDirection(500, 0)).toBe('E');
  expect(objectiveDirection(0, -500)).toBe('S');
  expect(objectiveDirection(-500, 0)).toBe('W');
  expect(objectiveDirection(-500, -500)).toBe('SW');
  expect(objectiveDirection(-500, 500)).toBe('NW');
  expect(objectiveDirection(45, 20)).toBe('');
});
import { moduleLayouts, uiaModules } from '../src/ui/uia/modules';
import { registerUsables, usablesNear, nearestUsable } from '../src/world/interact';

describe('mission UI helpers', () => {
  it('registers the missions module and its layouts with the HUD', () => {
    expect(uiaModules().map((m) => m.id)).toContain('missions');
    expect(moduleLayouts().map((l) => l.file)).toEqual(expect.arrayContaining(['MissionContact', 'ContactListItem', 'MissionMoreInfo', 'MiniObjectives', 'PopupMenu', 'MessageBox', 'Container', 'EventMessage']));
  });
  it('projects world points with a view-projection (identity-like, w = depth) and hides points behind', () => {
    // Column-major: x' = x, y' = y, w = z.
    const vp = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0]);
    expect(project(vp, [0, 0, 10], 800, 600)).toEqual([400, 300]);
    expect(project(vp, [5, 5, 10], 800, 600)).toEqual([600, 150]);
    expect(project(vp, [0, 0, -10], 800, 600)).toBeNull();
  });
  it('keeps the route on screen even when the contact is behind the camera', () => {
    const vp = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0]);
    const marker = (x: number, z: number) => routeMarker(vp, [x, 0, z], 360, 700, 1);
    expect(marker(0, 10)).toEqual({ hint: '', pos: [180, 350] });
    expect(marker(0, -10).hint).toBe('Turn around');
    expect(marker(-15, 10).hint).toBe('Turn left');
    expect(marker(15, -10).hint).toBe('Turn right');
    expect(marker(15, -10).pos[0]).toBeLessThan(360);
  });
  it('measures metres on the ground plane and paces dialogue', () => {
    expect(metres([0, 0, 0], [300, 900, 400])).toBe(5);
    expect(Number.isNaN(metres(null, [0, 0, 0]))).toBe(true);
    expect(lineSeconds('')).toBe(4);
    expect(lineSeconds('x'.repeat(1000))).toBe(16);
  });
});

describe('the shared use hook (src/world/interact.ts)', () => {
  it('picks the highest priority, then the nearest within reach and storey', () => {
    const used: string[] = [];
    const off = registerUsables(() => [
      { id: 'a', kind: 'mission-npc', pos: [100, 0, 0], reach: 600, use: () => used.push('a') },
      { id: 'b', kind: 'prop', pos: [50, 0, 0], reach: 300, use: () => used.push('b') },
      { id: 'c', kind: 'mission-npc', pos: [500, 0, 0], reach: 600, priority: 10, use: () => used.push('c') },
      { id: 'far', kind: 'prop', pos: [2000, 0, 0], reach: 300, use: () => {} },
      { id: 'up', kind: 'prop', pos: [10, 800, 0], reach: 300, use: () => {} },
    ]);
    expect(usablesNear([0, 0, 0]).map((u) => u.id)).toEqual(['c', 'b', 'a']);
    nearestUsable([0, 0, 0])!.use();
    expect(used).toEqual(['c']);
    off();
    expect(nearestUsable([0, 0, 0])).toBeNull();
  });
});

describe('page snapshot background boxes', () => {
  it('maps the HUD sprite styles to a drawn box', async () => {
    const { backgroundBox } = await import('../src/game/page-snap');
    // A stretched skin.
    expect(backgroundBox('100% 100%', '0px 0px', 40, 20, 8, 8)).toEqual({ x: 0, y: 0, w: 40, h: 20 });
    // A sprite: the sheet scaled by 2, the cell at (-32, -16).
    expect(backgroundBox('512px 256px', '-32px -16px', 32, 32, 256, 128)).toEqual({ x: -32, y: -16, w: 512, h: 256 });
    // auto keeps the ratio; percentages place in the free room.
    expect(backgroundBox('20px auto', '50% 100%', 40, 40, 10, 5)).toEqual({ x: 10, y: 30, w: 20, h: 10 });
    expect(backgroundBox('contain', 'center center', 40, 20, 10, 10)).toEqual({ x: 10, y: 0, w: 20, h: 20 });
  });
});
