/** Little-endian cursor over a byte array. Every MxO format is little-endian. */
export class Reader {
  readonly view: DataView;
  pos: number;

  constructor(readonly bytes: Uint8Array, pos = 0) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.pos = pos;
  }

  get length(): number { return this.bytes.byteLength; }
  get remaining(): number { return this.bytes.byteLength - this.pos; }

  need(n: number): void {
    if (n < 0 || this.pos + n > this.bytes.byteLength) {
      throw new RangeError(`read of ${n} bytes at 0x${this.pos.toString(16)} overruns ${this.bytes.byteLength}`);
    }
  }
  u8(): number { this.need(1); return this.view.getUint8(this.pos++); }
  u16(): number { this.need(2); const v = this.view.getUint16(this.pos, true); this.pos += 2; return v; }
  i16(): number { this.need(2); const v = this.view.getInt16(this.pos, true); this.pos += 2; return v; }
  u32(): number { this.need(4); const v = this.view.getUint32(this.pos, true); this.pos += 4; return v; }
  i32(): number { this.need(4); const v = this.view.getInt32(this.pos, true); this.pos += 4; return v; }
  f32(): number { this.need(4); const v = this.view.getFloat32(this.pos, true); this.pos += 4; return v; }
  f32s(n: number): number[] { const out: number[] = []; for (let i = 0; i < n; i++) out.push(this.f32()); return out; }
  bytesAt(n: number): Uint8Array { this.need(n); const v = this.bytes.subarray(this.pos, this.pos + n); this.pos += n; return v; }
  tag(): string { return fourcc(this.bytesAt(4)); }
  skip(n: number): void { this.need(n); this.pos += n; }
}

export function fourcc(b: Uint8Array): string {
  return String.fromCharCode(b[0], b[1], b[2], b[3]);
}

export function u32At(bytes: Uint8Array, off: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(off, true);
}

export function cString(bytes: Uint8Array, off: number): string {
  let end = off;
  while (end < bytes.length && bytes[end] !== 0) end++;
  let s = '';
  for (let i = off; i < end; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

/** Inflate a zlib stream (RFC 1950). Uses the platform DecompressionStream (browsers, Node >= 18). */
export async function inflateZlib(data: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate');
  const stream = new Blob([data]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Inflate a raw deflate stream (RFC 1951, used inside ZIP / LTPb entries). */
export async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([data]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export type Inflate = (data: Uint8Array) => Promise<Uint8Array>;
