/**
 * [lod] The other districts on the horizon (settings.otherDistricts; docs/PERF.md, draw-distance step 2).
 *
 * Each district is its own world with its own frame; district-offsets.json places them, APPROXIMATELY, in one city
 * frame (hand-read from atlas.xml's city map). From the district you're in, another one's silhouettes are moved into
 * your frame and drawn as scenery: HLOD clusters only, never LOD0, never streamed, never collided with.
 */
import offsets from './district-offsets.json';
import { WORLDS } from '../formats/metr';
import type { Placement } from './hlod';

export const DISTRICTS = ['slums', 'downtown', 'international'] as const;
export type DistrictKey = (typeof DISTRICTS)[number];

/** The district a .metr belongs to, if it's one of the three. */
export function districtOf(metr: string): DistrictKey | null {
  const m = metr.toLowerCase();
  return DISTRICTS.find((k) => WORLDS[k].toLowerCase() === m) ?? null;
}

/** Where `other`'s frame sits in `here`'s frame: p_here = R(yaw) p_other + (x, z). */
export function placement(here: DistrictKey, other: DistrictKey, table = offsets.districts as Record<string, { x: number; z: number; yaw: number }>): Placement {
  const a = table[here], b = table[other];
  const rad = (d: number) => (d * Math.PI) / 180;
  const ya = rad(a.yaw), yb = rad(b.yaw);
  // other -> city: R(yb) p + b; city -> here: R(-ya) (q - a)
  const dx = b.x - a.x, dz = b.z - a.z;
  const c = Math.cos(-ya), s = Math.sin(-ya);
  return { x: dx * c - dz * s, z: dx * s + dz * c, yaw: yb - ya };
}

/** The other districts to show from `metr`, with their placements (none outside the three). */
export function otherDistricts(metr: string): { key: DistrictKey; metr: string; place: Placement }[] {
  const here = districtOf(metr);
  if (!here) return [];
  return DISTRICTS.filter((k) => k !== here).map((k) => ({ key: k, metr: WORLDS[k], place: placement(here, k) }));
}
