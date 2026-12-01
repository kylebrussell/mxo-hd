import { describe, expect, it } from 'vitest';
import { flipKeyAt } from '../src/ui/uia/render';
import { plateColor, platesChanged, sameLook, type PlateDraw, type PlateSprite } from '../src/game/nameplates';

// docs/PERF.md "HUD round 1": flip-books and nameplates drawn into canvases, redrawn only on a change.
describe('flip-book keys', () => {
  const keys = [{ sx: 0, sy: 0, ms: 100 }, { sx: 0, sy: 32, ms: 50 }, { sx: 0, sy: 64, ms: 0 }];
  const total = 100 + 50 + 1;

  it('holds each key for its ms (at least 1) and cycles over their sum', () => {
    expect(flipKeyAt(keys, total, 0)).toBe(keys[0]);
    expect(flipKeyAt(keys, total, 99.9)).toBe(keys[0]);
    expect(flipKeyAt(keys, total, 100)).toBe(keys[1]);
    expect(flipKeyAt(keys, total, 149.9)).toBe(keys[1]);
    expect(flipKeyAt(keys, total, 150)).toBe(keys[2]);
    expect(flipKeyAt(keys, total, 151)).toBe(keys[0]);
    expect(flipKeyAt(keys, total, 151 * 7 + 120)).toBe(keys[1]);
  });

  it('returns the same key object while the frame holds (the tick draws only when it changes)', () => {
    const a = flipKeyAt(keys, total, 10), b = flipKeyAt(keys, total, 60);
    expect(a).toBe(b);
  });
});

describe('nameplate canvas', () => {
  const sprite = (text: string): PlateSprite => ({ text, fontPx: 12, color: '#fff', outline: false, health: 0, maxHealth: 0, canvas: null, w: 40, h: 20, seen: true });
  const a = sprite('A'), b = sprite('B');
  const draws = (...d: [PlateSprite, number, number, number][]): PlateDraw[] => d.map(([s, x, y, o]) => ({ sprite: s, x, y, opacity: o }));

  it('draws again only when a plate moved, faded, changed its look, came or went', () => {
    const prev = draws([a, 10, 20, 1], [b, 30, 40, 0.5]);
    expect(platesChanged(prev, 2, draws([a, 10, 20, 1], [b, 30, 40, 0.5]), 2)).toBe(false);
    expect(platesChanged(prev, 2, draws([a, 11, 20, 1], [b, 30, 40, 0.5]), 2)).toBe(true);
    expect(platesChanged(prev, 2, draws([a, 10, 20, 1], [b, 30, 40, 0.51]), 2)).toBe(true);
    expect(platesChanged(prev, 2, draws([a, 10, 20, 1], [sprite('B'), 30, 40, 0.5]), 2)).toBe(true);
    expect(platesChanged(prev, 2, draws([a, 10, 20, 1]), 1)).toBe(true);
    expect(platesChanged(prev, 2, draws([a, 10, 20, 1], [b, 30, 40, 0.5], [a, 0, 0, 1]), 3)).toBe(true);
    // the pool keeps stale entries past the count: they don't count
    expect(platesChanged(draws([a, 10, 20, 1], [b, 1, 1, 1]), 1, draws([a, 10, 20, 1], [a, 9, 9, 9]), 1)).toBe(false);
  });

  it('a first frame (count -1) always draws', () => {
    expect(platesChanged([], -1, [], 0)).toBe(true);
  });

  it('keeps a sprite while its look holds, and draws it again when text, size, colour, outline or health change', () => {
    const s = { ...sprite('Crow'), health: 300, maxHealth: 420 };
    expect(sameLook(s, 'Crow', 12, '#fff', false, 300, 420)).toBe(true);
    expect(sameLook(s, 'Crow (dead)', 12, '#fff', false, 300, 420)).toBe(false);
    expect(sameLook(s, 'Crow', 14.4, '#fff', false, 300, 420)).toBe(false);
    expect(sameLook(s, 'Crow', 12, '#ff9a83', false, 300, 420)).toBe(false);
    expect(sameLook(s, 'Crow', 12, '#fff', true, 300, 420)).toBe(false);
    expect(sameLook(s, 'Crow', 12, '#fff', false, 299, 420)).toBe(false);
  });

  it('colours plates as readability.css does: relation over kind', () => {
    expect(plateColor('player', 'neutral')).toBe('#bfe8ff');
    expect(plateColor('npc', 'neutral')).toBe('#ffc690');
    expect(plateColor('object', 'neutral')).toBe('#e6e6a0');
    expect(plateColor('vendor-target', 'neutral')).toBe('#9ff');
    expect(plateColor('npc', 'hostile')).toBe('#ff9a83');
    expect(plateColor('player', 'friendly')).toBe('#9ce7ac');
  });
});
