import { describe, expect, it } from 'vitest';
import { markersChanged, type MarkerSprite, type Placed } from '../src/ui/uia/marker-canvas';

// docs/PERF.md "HUD round 4": mission markers drawn into a canvas, redrawn only on a change.
describe('mission marker canvas', () => {
  const sprite = (label: string): MarkerSprite => ({ label, npc: false, k: 1, canvas: null, w: 30, h: 40, ax: 15, ay: 40 });
  const a = sprite('12 m'), b = sprite('Leto 30 m');
  const at = (...p: [MarkerSprite, number, number][]): Placed[] => p.map(([s, x, y]) => ({ sprite: s, x, y }));

  it('draws again only when a marker moved, changed its look, came or went', () => {
    const prev = at([a, 100, 200], [b, 300, 400]);
    expect(markersChanged(prev, 2, at([a, 100, 200], [b, 300, 400]), 2)).toBe(false);
    expect(markersChanged(prev, 2, at([a, 101, 200], [b, 300, 400]), 2)).toBe(true);
    expect(markersChanged(prev, 2, at([a, 100, 200], [b, 300, 399]), 2)).toBe(true);
    expect(markersChanged(prev, 2, at([a, 100, 200], [sprite('Leto 29 m'), 300, 400]), 2)).toBe(true);
    expect(markersChanged(prev, 2, at([a, 100, 200]), 1)).toBe(true);
    expect(markersChanged([], -1, [], 0)).toBe(true);
    // pooled entries past the count don't count
    expect(markersChanged(at([a, 1, 1], [b, 2, 2]), 1, at([a, 1, 1], [a, 9, 9]), 1)).toBe(false);
  });
});
