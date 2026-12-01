/**
 * The map window's location and coordinate labels (Map.uia Map_Label_Location, Map_Label_Coords), as client.dll writes
 * them (the map refresh at 0x620cd8d0):
 *  - Map_Label_Location (member +0x250): the client string of the map manager's current place, 0x6211bb40: the
 *    neighbourhood the player is in (+0x94, its name through vtable +0x38), else the district (+0x90). One name.
 *  - Map_Label_Coords (+0x254): string 0x60000009 "X: %I  Y: %I  Z: %I" with the player's position, each axis
 *    `(int)(v * 0.01f + 0.5f)` (constants 0x62872fa8 0.01 and 0x6286daf0 0.5, then _ftol2 0x626a92d8, which truncates).
 */
import { fillParams } from './render';

/** "X: %I  Y: %I  Z: %I" (stringtable_client 0x60000009). */
export const MAP_COORDS_STRING = 0x60000009;
export const MAP_COORDS_FALLBACK = 'X: %I  Y: %I  Z: %I';

const F01 = Math.fround(0.01);

/** The three axes as the map shows them: world units / 100, plus a half, truncated toward zero. */
export function mapAxes(pos: readonly [number, number, number]): [number, number, number] {
  return pos.map((v) => Math.trunc(Math.fround(v) * F01 + 0.5) || 0) as [number, number, number]; // an int: no -0
}

/** Map_Label_Coords: the client string filled with mapAxes. */
export function mapCoordsLabel(pos: readonly [number, number, number], template = MAP_COORDS_FALLBACK): string {
  return fillParams(template, ...mapAxes(pos));
}

/** Map_Label_Location: the neighbourhood the player is in, else the district (the first containing neighbourhood). */
export function mapLocationLabel(district: string | undefined, neighbourhoods: readonly (string | undefined)[]): string | undefined {
  return neighbourhoods.find((n) => !!n) ?? district;
}
