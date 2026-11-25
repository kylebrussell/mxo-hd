import { describe, expect, it } from 'vitest';
import { project, metres, lineSeconds } from '../src/ui/uia/missions';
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
