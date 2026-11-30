/**
 * docs/PERF.md "Hosted load": a compact binary form of parsed data (plain objects, arrays, strings, numbers, Maps and
 * typed arrays), for derived-data cache entries that aren't sector bundles or textures: the sky's parsed assets, and
 * other parse results built ahead of time by tools/prebuild.ts.
 *
 *   [u32 JSON length][JSON][pad to 8][typed-array bytes, each at an 8-byte aligned offset]
 *
 * Typed arrays come back as views into the one buffer (no copies); non-finite numbers and Maps survive the JSON.
 * Shared references are not kept (each occurrence is written out), so callers drop or rebuild indexes such as maps of
 * the same objects.
 */
const TYPED = { Float32Array, Float64Array, Int8Array, Int16Array, Int32Array, Uint8Array, Uint16Array, Uint32Array, Uint8ClampedArray } as const;
type TypedName = keyof typeof TYPED;
const TA = '\u0000ta', NUM = '\u0000n', MAP = '\u0000map';

export function encodeValue(v: unknown): Uint8Array {
  const parts: { name: TypedName; bytes: Uint8Array; at: number }[] = [];
  let bin = 0;
  const walk = (x: unknown): unknown => {
    if (typeof x === 'number') return Number.isFinite(x) ? x : { [NUM]: String(x) };
    if (x === null || typeof x !== 'object') return x === undefined ? null : x;
    if (ArrayBuffer.isView(x)) {
      const name = x.constructor.name as TypedName;
      if (!(name in TYPED)) throw new Error(`value-pack: ${name} is not supported`);
      const bytes = new Uint8Array(x.buffer, x.byteOffset, x.byteLength);
      const at = bin; bin = (bin + bytes.length + 7) & ~7;
      parts.push({ name, bytes, at });
      return { [TA]: name, o: at, n: (x as unknown as { length: number }).length };
    }
    if (x instanceof Map) return { [MAP]: [...x].map(([k, val]) => [walk(k), walk(val)]) };
    if (Array.isArray(x)) return x.map(walk);
    const o: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(x)) if (val !== undefined && typeof val !== 'function') o[k] = walk(val);
    return o;
  };
  const json = new TextEncoder().encode(JSON.stringify(walk(v)));
  const head = (4 + json.length + 7) & ~7;
  const out = new Uint8Array(head + bin);
  new DataView(out.buffer).setUint32(0, json.length, true);
  out.set(json, 4);
  for (const p of parts) out.set(p.bytes, head + p.at);
  return out;
}

export function decodeValue<T = unknown>(b: Uint8Array): T {
  const n = new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(0, true);
  if (4 + n > b.length) throw new Error('value-pack: truncated');
  const head = (4 + n + 7) & ~7;
  // views need the data aligned in its buffer: copy once if the entry itself isn't
  const buf = (b.byteOffset & 7) === 0 ? b : b.slice();
  const walk = (x: unknown): unknown => {
    if (x === null || typeof x !== 'object') return x;
    if (Array.isArray(x)) return x.map(walk);
    const o = x as Record<string, unknown>;
    if (TA in o) {
      const C = TYPED[o[TA] as TypedName];
      const off = buf.byteOffset + head + (o.o as number);
      if (head + (o.o as number) + (o.n as number) * C.BYTES_PER_ELEMENT > buf.length) throw new Error('value-pack: truncated');
      return new C(buf.buffer, off, o.n as number);
    }
    if (NUM in o) return Number(o[NUM]);
    if (MAP in o) return new Map((o[MAP] as [unknown, unknown][]).map(([k, v]) => [walk(k), walk(v)]));
    const r: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o)) r[k] = walk(v);
    return r;
  };
  return walk(JSON.parse(new TextDecoder().decode(buf.subarray(4, 4 + n)))) as T;
}

/** The ArrayBuffers a decoded value's typed arrays live in (to transfer it from a worker). */
export function valueTransfer(v: unknown, out = new Set<ArrayBuffer>()): ArrayBuffer[] {
  const walk = (x: unknown) => {
    if (x === null || typeof x !== 'object') return;
    if (ArrayBuffer.isView(x)) { out.add(x.buffer as ArrayBuffer); return; }
    if (x instanceof Map) { for (const [k, val] of x) { walk(k); walk(val); } return; }
    for (const val of Array.isArray(x) ? x : Object.values(x)) walk(val);
  };
  walk(v);
  return [...out];
}
