import { describe, expect, it } from 'vitest';
import { MAP_COORDS_FALLBACK, mapAxes, mapCoordsLabel, mapLocationLabel } from '../src/ui/uia/map-labels';

describe('map window labels (client.dll map refresh 0x620cd8d0)', () => {
  it('shows each axis as world units / 100, plus a half, truncated toward zero', () => {
    expect(mapAxes([12345, -678, 949])).toEqual([123, -6, 9]);
    expect(mapAxes([151, 149, 0])).toEqual([2, 1, 0]);
    // _ftol2 truncates: -149 * 0.01 + 0.5 = -0.99 -> 0, not -1
    expect(mapAxes([-149, -151, -260])).toEqual([0, -1, -2]);
    // the constant is f32 0.01 (0.0099999998): exact boundaries land just below, as in the client
    expect(mapAxes([150, -250, 0])).toEqual([1, -1, 0]);
  });

  it('fills the client string "X: %I  Y: %I  Z: %I"', () => {
    expect(mapCoordsLabel([12345, -678, 949])).toBe('X: 123  Y: -6  Z: 9');
    expect(mapCoordsLabel([12345, -678, 949], MAP_COORDS_FALLBACK)).toBe('X: 123  Y: -6  Z: 9');
  });

  it('names the neighbourhood the player is in, else the district (one name)', () => {
    expect(mapLocationLabel('Richland', ['Mara Central'])).toBe('Mara Central');
    expect(mapLocationLabel('Richland', [undefined, 'Mara Central'])).toBe('Mara Central');
    expect(mapLocationLabel('Richland', [])).toBe('Richland');
    expect(mapLocationLabel(undefined, [])).toBeUndefined();
  });
});
