/**
 * [lod] HLOD: a district's .slod silhouettes merged into a few cluster meshes (docs/PERF.md, draw-distance step 2).
 *
 * The city past the streaming radius is one draw per cluster of CLUSTER x CLUSTER sectors instead of one bundle per
 * sector; the clusters are built in the asset workers from the sectors' silhouettes and kept in the local OPFS cache
 * (derived data: never in a repo). The world draws a cluster when all of it lies past the far exterior tier; the
 * sectors of nearer clusters keep their own silhouettes and tiers, so the two never overlap and nothing is missing.
 *
 * Other districts (settings.otherDistricts) are placed by `offset` (district-offsets.json): silhouettes only, scenery
 * that never streams, collides or loads LOD0.
 */
import { LAYOUT_FLOATS, LAYOUT_PNT, LAYOUT_PNTL, type SectorBundle } from './bundle';

/** Sectors per cluster side. */
export const CLUSTER = 4;

export interface Placement { x: number; z: number; yaw: number }

/** Cluster id of a sector (by its min corner on a grid of CLUSTER sectors). */
export function clusterOf(min: ArrayLike<number>, sectorSize: number): string {
  const c = sectorSize * CLUSTER;
  return `${Math.floor(min[0] / c)}_${Math.floor(min[2] / c)}`;
}

/**
 * [lod] A whole bundle (any layout) moved by a placement, in place: yaw about +Y, then the offset, for positions and
 * normals; the bundle's and its batches' boxes become the moved boxes' bounds. For another district's real meshes
 * (the skyline stand-ins).
 */
export function placeBundle(b: SectorBundle, place: Placement): SectorBundle {
  const cos = Math.cos(place.yaw), sin = Math.sin(place.yaw);
  const move = (v: Float32Array, F: number) => {
    for (let k = 0; k < v.length; k += F) {
      const x = v[k], z = v[k + 2], nx = v[k + 3], nz = v[k + 5];
      v[k] = x * cos - z * sin + place.x; v[k + 2] = x * sin + z * cos + place.z;
      v[k + 3] = nx * cos - nz * sin; v[k + 5] = nx * sin + nz * cos;
    }
  };
  move(b.vertices, LAYOUT_FLOATS[LAYOUT_PNT]);
  if (b.lmVertices.length) move(b.lmVertices, LAYOUT_FLOATS[LAYOUT_PNTL]);
  const box = (min: number[], max: number[]) => {
    const xs: number[] = [], zs: number[] = [];
    for (const x of [min[0], max[0]]) for (const z of [min[2], max[2]]) { xs.push(x * cos - z * sin + place.x); zs.push(x * sin + z * cos + place.z); }
    min[0] = Math.min(...xs); max[0] = Math.max(...xs); min[2] = Math.min(...zs); max[2] = Math.max(...zs);
  };
  box(b.min, b.max);
  for (const x of b.batches) box(x.min, x.max);
  return b;
}

/** Merges silhouette bundles (layout PNT, one flat style) into one bundle, optionally moved by a placement. */
export function mergeSilhouettes(parts: SectorBundle[], id: number, place?: Placement): SectorBundle {
  const F = LAYOUT_FLOATS[LAYOUT_PNT];
  let nv = 0, ni = 0;
  for (const p of parts) { nv += p.vertices.length / F; ni += p.indices.length; }
  const vertices = new Float32Array(nv * F), indices = new Uint32Array(ni);
  const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const cos = Math.cos(place?.yaw ?? 0), sin = Math.sin(place?.yaw ?? 0), dx = place?.x ?? 0, dz = place?.z ?? 0;
  let v = 0, i = 0;
  for (const p of parts) {
    for (const b of p.batches) {
      if (b.layout !== LAYOUT_PNT) continue;
      for (let k = 0; k < b.indexCount; k++) indices[i + k] = p.indices[b.firstIndex + k] + b.baseVertex + v;
      i += b.indexCount;
    }
    const pv = p.vertices;
    for (let k = 0; k < pv.length; k += F) {
      const o = v * F + k;
      const x = pv[k], z = pv[k + 2], nx = pv[k + 3], nz = pv[k + 5];
      // yaw about +Y, then the offset
      vertices[o] = x * cos - z * sin + dx; vertices[o + 1] = pv[k + 1]; vertices[o + 2] = x * sin + z * cos + dz;
      vertices[o + 3] = nx * cos - nz * sin; vertices[o + 4] = pv[k + 4]; vertices[o + 5] = nx * sin + nz * cos;
      for (let f = 6; f < F; f++) vertices[o + f] = pv[k + f];
      for (let a = 0; a < 3; a++) { const q = vertices[o + a]; if (q < min[a]) min[a] = q; if (q > max[a]) max[a] = q; }
    }
    v += pv.length / F;
  }
  const style = parts.find((p) => p.styles.length)?.styles[0];
  const triangles = i / 3;
  return {
    sector: id, layer: 'slod', tier: 0, styles: style ? [style] : [],
    batches: i && style ? [{ layout: LAYOUT_PNT, texture: 0, env: 0, lightmap: '', style: 0, firstIndex: 0, indexCount: i, baseVertex: 0, min, max }] : [],
    min, max, vertices, indices: indices.subarray(0, i), lmVertices: new Float32Array(0), lmIndices: new Uint32Array(0),
    stats: { triangles, vertices: nv, prefabs: 0, props: 0, interiors: 0, missing: 0, buildMs: 0, bytesRead: 0 } as SectorBundle['stats'],
  };
}
