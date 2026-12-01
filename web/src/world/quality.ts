/**
 * Streaming / quality settings. Distances are world units (~cm) from the camera to a sector's box (XZ).
 *
 *   ext tier 0 (LOD0, all props)       d < near
 *   ext tier 1 (mid LOD, large props)  d < mid
 *   ext tier 2 (last LOD, no props)    d < far
 *   slod (untextured silhouette)       d < slod, drawn where no exterior tier is resident
 *   interiors (.iprf)                  d < interior
 * `lodBias` scales near/mid/far (and the prefab LOD switch distance) together.
 */
export interface Quality {
  name: string;
  near: number;
  mid: number;
  far: number;
  slod: number;
  interior: number;
  lightmaps: boolean;
  lodBias: number;
  /** Cap on devicePixelRatio for the canvas. */
  maxPixelRatio: number;
  /** Unreferenced textures are evicted above this. */
  textureBudgetMB: number;
  /** Main-thread GPU upload budget per frame (geometry + textures). */
  uploadMBPerFrame: number;
}

export const QUALITY: Record<string, Quality> = {
  low: { name: 'low', near: 4000, mid: 9000, far: 16000, slod: 40000, interior: 0, lightmaps: false, lodBias: 1, maxPixelRatio: 1, textureBudgetMB: 256, uploadMBPerFrame: 4 },
  medium: { name: 'medium', near: 6000, mid: 14000, far: 26000, slod: 70000, interior: 3000, lightmaps: true, lodBias: 1, maxPixelRatio: 1.5, textureBudgetMB: 512, uploadMBPerFrame: 8 },
  high: { name: 'high', near: 9000, mid: 20000, far: 38000, slod: 110000, interior: 6000, lightmaps: true, lodBias: 1, maxPixelRatio: 2, textureBudgetMB: 1024, uploadMBPerFrame: 12 },
  ultra: { name: 'ultra', near: 14000, mid: 30000, far: 60000, slod: 160000, interior: 9000, lightmaps: true, lodBias: 1, maxPixelRatio: 3, textureBudgetMB: 2048, uploadMBPerFrame: 24 },
};

export function quality(q: string | Partial<Quality> | undefined): Quality {
  if (!q) return QUALITY.medium;
  if (typeof q === 'string') return QUALITY[q] ?? QUALITY.medium;
  return { ...QUALITY[q.name ?? 'medium'] ?? QUALITY.medium, ...q };
}

/** Desired exterior tier for a sector at distance d (-1 = none), with hysteresis around the current tier. */
export function desiredTier(d: number, q: Quality, current: number): number {
  const b = q.lodBias;
  const edges = [q.near * b, q.mid * b, q.far * b];
  const pad = (e: number) => Math.max(500, e * 0.08);
  let t = edges.findIndex((e) => d < e);
  if (t < 0) t = -1;
  // Stay at the current tier while within a margin past its edge (no thrashing at boundaries).
  if (current >= 0 && t !== current) {
    const out = edges[current];
    const inn = current > 0 ? edges[current - 1] : -Infinity;
    if (d < out + pad(out) && d > inn - pad(inn)) return current;
  }
  return t;
}

/**
 * docs/PERF.md frame round 8: every distance at which a sector's plan can change (World.plan): the exterior tiers' edges
 * and desiredTier's hysteresis margins either side, the silhouettes' radius (and its 10% hold), and the interiors'
 * reach. Sorted, without duplicates.
 */
export function planBreaks(q: Quality, interiorReach: number): number[] {
  const b = q.lodBias, out: number[] = [];
  for (const e of [q.near * b, q.mid * b, q.far * b]) { const p = Math.max(500, e * 0.08); out.push(e - p, e, e + p); }
  out.push(q.slod, q.slod * 1.1);
  if (q.interior > 0) out.push(interiorReach);
  return [...new Set(out)].sort((x, y) => x - y);
}

/**
 * The open band (lo, hi) between the breaks around d: while a sector's distance stays strictly inside it, every
 * comparison its plan makes against a break comes out the same. [-Infinity, first) below the first break; on a break,
 * an empty band (lo === hi === d), so the next plan looks at it again.
 */
export function planBand(breaks: readonly number[], d: number): [number, number] {
  let lo = -Infinity;
  for (const x of breaks) {
    if (x === d) return [d, d];
    if (x > d) return [lo, x];
    lo = x;
  }
  return [lo, Infinity];
}

/** XZ distance from a point to a sector box (0 inside). */
export function boxDistanceXZ(p: ArrayLike<number>, min: ArrayLike<number>, max: ArrayLike<number>): number {
  const dx = Math.max(min[0] - p[0], 0, p[0] - max[0]);
  const dz = Math.max(min[2] - p[2], 0, p[2] - max[2]);
  return Math.hypot(dx, dz);
}
