/**
 * Sub-pixel jitter for temporal anti-aliasing / upscaling (pure math, unit-tested).
 *
 * Jitter is expressed in render-target pixels with Y down (texture space), in [-0.5, 0.5). A jitter of (jx, jy)
 * moves the rendered image by (jx, jy) pixels: content whose unjittered position is p lands at p + j. To read the
 * unjittered value at p, sample at p + j.
 */
import type { Mat4 } from '../math';

/** Radical inverse in `base` of index (1-based Halton points avoid the (0,0) corner). */
export function halton(index: number, base: number): number {
  let f = 1, r = 0, i = index;
  while (i > 0) { f /= base; r += f * (i % base); i = Math.floor(i / base); }
  return r;
}

/**
 * Halton(2,3) sequence of `n` jitter offsets in pixels, centred on 0. TAAU wants about 8 * (output/render)^2 phases
 * so every output pixel gets a sample close to its centre within one cycle (see jitterPhases).
 */
export function jitterSequence(n: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 1; i <= n; i++) out.push([halton(i, 2) - 0.5, halton(i, 3) - 0.5]);
  return out;
}

/** Number of jitter phases for an upscale ratio output/render (per axis), clamped to [8, 64]. */
export function jitterPhases(renderWidth: number, outputWidth: number): number {
  const r = Math.max(1, outputWidth / Math.max(1, renderWidth));
  return Math.max(8, Math.min(64, Math.round(8 * r * r)));
}

/** Jitter in pixels (Y down) to the NDC offset that moves the image by that much (NDC Y is up). */
export function jitterToNdc(jx: number, jy: number, width: number, height: number): [number, number] {
  return [(2 * jx) / width, (-2 * jy) / height];
}

/**
 * Apply an NDC offset to a perspective projection (column-major): clip.xy += ndc * clip.w. For the projections in
 * math.ts clip.w = view z (column 2, row 3 = 1), so the offset goes into column 2 rows 0 and 1. Returns a copy.
 */
export function jitterProjection(proj: Mat4, ndcX: number, ndcY: number): Mat4 {
  const m = new Float32Array(proj);
  // clip.x = sum_c m[c*4+0] * v[c]; adding ndcX * clip.w = ndcX * sum_c m[c*4+3] * v[c].
  for (let c = 0; c < 4; c++) { m[c * 4 + 0] += ndcX * proj[c * 4 + 3]; m[c * 4 + 1] += ndcY * proj[c * 4 + 3]; }
  return m;
}

/** Stateful jitter source: next() advances one frame. */
export class Jitter {
  private seq: [number, number][] = jitterSequence(8);
  private i = 0;
  setPhases(n: number): void { if (n !== this.seq.length) { this.seq = jitterSequence(n); this.i %= n; } }
  get phases(): number { return this.seq.length; }
  next(): [number, number] { const j = this.seq[this.i]; this.i = (this.i + 1) % this.seq.length; return j; }
}
