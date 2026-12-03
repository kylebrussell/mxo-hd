/**
 * docs/PERF.md frame round 27: caches of parsed install assets bounded by what they hold, not by how many entries they
 * have. A count-capped cache of prefabs, props, interiors and sector interior lists could hold anything from a few MiB
 * to tens of MiB per asset worker (one sector's `.sidi` list alone parses to ~7 MiB of objects).
 */

/** Rough bytes an object graph holds in a JS engine: objects, arrays, boxed numbers, strings and typed-array stores. */
export function estimateBytes(root: unknown, limit = 1 << 22): number {
  const seen = new Set<object>(), stack: unknown[] = [root];
  const buffers = new Set<ArrayBufferLike>();
  let bytes = 0, visits = 0;
  while (stack.length && visits++ < limit) {
    const v = stack.pop();
    switch (typeof v) {
      case 'number': bytes += Number.isInteger(v) && Math.abs(v) < 2 ** 30 ? 0 : 12; continue; // Smi inline, else a HeapNumber
      case 'string': bytes += 16 + v.length; continue;
      case 'object': break;
      default: continue;
    }
    if (v === null || seen.has(v as object)) continue;
    seen.add(v as object);
    if (ArrayBuffer.isView(v)) {
      bytes += 64;
      if (!buffers.has(v.buffer)) { buffers.add(v.buffer); bytes += v.buffer.byteLength; }
      continue;
    }
    if (v instanceof ArrayBuffer) { if (!buffers.has(v)) { buffers.add(v); bytes += v.byteLength; } continue; }
    if (v instanceof Map) { bytes += 32 + v.size * 24; for (const [k, x] of v) stack.push(k, x); continue; }
    if (v instanceof Set) { bytes += 32 + v.size * 16; for (const x of v) stack.push(x); continue; }
    if (Array.isArray(v)) { bytes += 16 + v.length * 8; for (let i = 0; i < v.length; i++) stack.push(v[i]); continue; }
    const keys = Object.keys(v as object);
    bytes += 24 + keys.length * 8;
    for (const k of keys) stack.push((v as Record<string, unknown>)[k]);
  }
  return bytes;
}

export interface CacheStats { entries: number; bytes: number; budget: number; hits: number; misses: number; evicted: number }

/**
 * LRU by bytes. Entries are set first (a promise while it parses: unsized, never evicted) and sized once known
 * (`size`); the oldest sized entries go while the total is over `budget`. The newest entry always stays, so a single
 * asset bigger than the budget is still cached until the next one. `budget` Infinity: never evicts.
 */
export class ByteLru<K, V> {
  private m = new Map<K, V>();
  private sizes = new Map<K, number>();
  private held = 0;
  readonly stats: CacheStats;

  /** `maxEntries`: also a cap on the count (the count-capped caches before round 27, for the `&workercache=count` A/B). */
  constructor(readonly budget: number, readonly maxEntries = Infinity) { this.stats = { entries: 0, bytes: 0, budget, hits: 0, misses: 0, evicted: 0 }; }

  get(k: K): V | undefined {
    const v = this.m.get(k);
    if (v !== undefined) { this.m.delete(k); this.m.set(k, v); this.stats.hits++; } else this.stats.misses++;
    return v;
  }
  has(k: K): boolean { return this.m.has(k); }
  /** The entry without counting a hit or making it the newest. */
  peek(k: K): V | undefined { return this.m.get(k); }
  set(k: K, v: V): void {
    this.drop(k);
    this.m.set(k, v);
    while (this.m.size > this.maxEntries) { this.drop(this.m.keys().next().value as K); this.stats.evicted++; }
    this.stats.entries = this.m.size; this.stats.bytes = this.held;
  }
  /** The entry's bytes, once known; evicts the oldest sized entries while over the budget. */
  size(k: K, bytes: number): void {
    if (!this.m.has(k)) return;
    this.held += bytes - (this.sizes.get(k) ?? 0);
    this.sizes.set(k, bytes);
    for (const key of this.m.keys()) {
      if (this.held <= this.budget) break;
      if (key === k) continue; // the newest stays
      if (!this.sizes.has(key)) continue; // still parsing
      this.drop(key); this.stats.evicted++;
    }
    this.stats.entries = this.m.size; this.stats.bytes = this.held;
  }
  private drop(k: K) {
    if (!this.m.delete(k)) return;
    this.held -= this.sizes.get(k) ?? 0;
    this.sizes.delete(k);
  }
  get length(): number { return this.m.size; }
  get bytes(): number { return this.held; }
}

/**
 * The promise cached for `k`, loading it on a miss; once it settles the entry is sized (`measure`, default
 * {@link estimateBytes}), and a failure is kept as null (as the count-capped caches did).
 */
export function cachedBy<K, T>(lru: ByteLru<K, Promise<T | null>>, k: K, load: () => Promise<T>, measure: (v: T) => number = estimateBytes): Promise<T | null> {
  let p = lru.get(k);
  if (!p) {
    const q: Promise<T | null> = load().catch(() => null);
    lru.set(k, q);
    q.then((v) => { if (lru.peek(k) === q) lru.size(k, v == null ? 16 : measure(v)); });
    p = q;
  }
  return p;
}
