import { Reader } from './bin';

/**
 * .txa texture (and .txb). 0x26-byte header, then the mip chain largest first, no padding:
 *   0x00 u16 version (18)   0x02 u16 1   0x04..0x13 zero
 *   0x14 u32 bytes after the first 0x18 (= file size - 24)
 *   0x18 u32 flags (0x2102, 0x2133, 0x7113 ...: usage bits, not needed to decode)
 *   0x1c u32 pixel format    0x20 u16 width   0x22 u16 height   0x24 u16 mip count
 * Formats seen in a full census of the 7.6005 client (all sizes verified against the formula):
 *   12 DXT1 (7040 files)  13 DXT3 (1028)  14 DXT5 (6073)  1 A8R8G8B8 = bytes B,G,R,A (2250)
 *   15 16 bits/pixel, only on 22 bump maps (not decoded here)
 */
export type TxaFormat = 'bc1' | 'bc2' | 'bc3' | 'bgra8' | 'raw16';

export interface TxaMip { width: number; height: number; offset: number; size: number }
export interface Txa {
  version: number;
  flags: number;
  formatCode: number;
  format: TxaFormat;
  width: number;
  height: number;
  mips: TxaMip[];
  data: Uint8Array;
}

export const TXA_HEADER = 0x26;
const FORMATS: Record<number, TxaFormat> = { 1: 'bgra8', 12: 'bc1', 13: 'bc2', 14: 'bc3', 15: 'raw16' };

export function blockBytes(format: TxaFormat): number {
  return format === 'bc1' ? 8 : format === 'bc2' || format === 'bc3' ? 16 : 0;
}

export function mipSize(format: TxaFormat, w: number, h: number): number {
  const bb = blockBytes(format);
  if (bb) return Math.ceil(w / 4) * Math.ceil(h / 4) * bb;
  return w * h * (format === 'bgra8' ? 4 : 2);
}

export function parseTxa(bytes: Uint8Array): Txa {
  const r = new Reader(bytes);
  const version = r.u16();
  r.u16();
  if (version !== 18) throw new Error(`txa: unsupported version ${version}`);
  r.pos = 0x14;
  const rest = r.u32();
  if (rest + 0x18 !== bytes.length) throw new Error('txa: size field mismatch');
  const flags = r.u32();
  const formatCode = r.u32();
  const width = r.u16();
  const height = r.u16();
  const mipCount = r.u16();
  const format = FORMATS[formatCode];
  if (!format) throw new Error(`txa: unknown pixel format ${formatCode}`);
  const mips: TxaMip[] = [];
  let off = TXA_HEADER;
  for (let i = 0; i < mipCount; i++) {
    const w = Math.max(1, width >> i);
    const h = Math.max(1, height >> i);
    const size = mipSize(format, w, h);
    if (off + size > bytes.length) throw new Error('txa: mip chain overruns file');
    mips.push({ width: w, height: h, offset: off, size });
    off += size;
  }
  if (off !== bytes.length) throw new Error(`txa: ${bytes.length - off} trailing bytes`);
  return { version, flags, formatCode, format, width, height, mips, data: bytes };
}
