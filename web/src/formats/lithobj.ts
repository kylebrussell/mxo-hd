import { Reader } from './bin';

/**
 * Common pieces of the character-side serialisation shared by .moa, .mga, .ska and .ana (not the chunk tree):
 *
 *   u32 12 (header size), u16 version, u16 flags, 8 zero bytes        16-byte object header
 *   then tightly packed little-endian fields with no alignment.
 *
 * Versions/flags in the 7.6005 client: .moa 18/0x1000, .mga 17/0x4000, .ska 13/0x2000, .ana 14/0x0001.
 * Strings are u8-length-prefixed (no NUL). Resource ids (u32) often end in a 0x24 ('$') byte, which is where the
 * "$-tagged values" seen in hex dumps come from: they are rids like 0x24000143, not a tagging scheme.
 */
export interface ObjHeader { version: number; flags: number }

export function readObjHeader(r: Reader, what: string, version?: number): ObjHeader {
  const size = r.u32();
  if (size !== 12) throw new Error(`${what}: object header size ${size}, expected 12`);
  const h = { version: r.u16(), flags: r.u16() };
  r.skip(8);
  if (version !== undefined && h.version !== version) throw new Error(`${what}: version ${h.version}, expected ${version}`);
  return h;
}

/** u8 length + latin-1 bytes. */
export function str8(r: Reader): string {
  const n = r.u8();
  const b = r.bytesAt(n);
  let s = '';
  for (let i = 0; i < n; i++) s += String.fromCharCode(b[i]);
  return s;
}

/** u32 length + latin-1 bytes (used inside library.rsia DATA leaves). */
export function str32(r: Reader, max = 4096): string {
  const n = r.u32();
  if (n > max) throw new Error(`string length ${n} at 0x${(r.pos - 4).toString(16)}`);
  const b = r.bytesAt(n);
  let s = '';
  for (let i = 0; i < n; i++) s += String.fromCharCode(b[i]);
  return s;
}

/** A 4x4 matrix as stored: 16 f32, row-major with the translation in the last row (D3D row-vector convention). */
export function mat4Row(r: Reader): Float32Array {
  const m = new Float32Array(16);
  for (let i = 0; i < 16; i++) m[i] = r.f32();
  return m;
}
