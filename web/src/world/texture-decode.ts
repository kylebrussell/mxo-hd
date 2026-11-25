/**
 * .txa -> mips ready for queue.writeTexture, off the main thread. DXT1/3/5 stay compressed when the GPU supports
 * BC (zero transcoding); otherwise they are decoded to RGBA8 in WASM. A8R8G8B8 uploads as bgra8unorm.
 */
import { parseTxa } from '../formats/txa';
import type { MxoWasm } from '../wasm';
import type { DecodedTexture } from './bundle';

export function decodeTexture(key: number | string, bytes: Uint8Array, supportsBC: boolean, wasm: MxoWasm | null): DecodedTexture | null {
  let t;
  try { t = parseTxa(bytes); } catch { return null; }
  const bcFmt = ({ bc1: 'bc1-rgba-unorm', bc2: 'bc2-rgba-unorm', bc3: 'bc3-rgba-unorm' } as Record<string, GPUTextureFormat>)[t.format];
  const mips: DecodedTexture['mips'] = [];
  let bytesOut = 0;
  if (bcFmt && supportsBC && t.width % 4 === 0 && t.height % 4 === 0) {
    const bb = t.format === 'bc1' ? 8 : 16;
    for (const m of t.mips) {
      const bw = Math.ceil(m.width / 4), bh = Math.ceil(m.height / 4);
      mips.push({ data: t.data.subarray(m.offset, m.offset + m.size), bytesPerRow: bw * bb, rowsPerImage: bh, width: bw * 4, height: bh * 4 });
      bytesOut += m.size;
    }
    return { key, format: bcFmt, width: t.width, height: t.height, mips, bytes: bytesOut };
  }
  if (bcFmt || t.format === 'bgra8') {
    if (bcFmt && !wasm) return null;
    for (const m of t.mips) {
      const src = t.data.subarray(m.offset, m.offset + m.size);
      const px = t.format === 'bgra8' ? src : wasm!.decodeBC(({ bc1: 1, bc2: 2, bc3: 3 } as const)[t.format as 'bc1'], src, m.width, m.height);
      mips.push({ data: px, bytesPerRow: m.width * 4, rowsPerImage: m.height, width: m.width, height: m.height });
      bytesOut += m.width * m.height * 4;
    }
    return { key, format: t.format === 'bgra8' ? 'bgra8unorm' : 'rgba8unorm', width: t.width, height: t.height, mips, bytes: bytesOut };
  }
  if (t.format === 'raw16') return bumpTexture(key, t);
  return null;
}

/**
 * [world8] Format 15 (16 bits per pixel, only on bump maps): D3DFMT_V8U8, two signed bytes du, dv per texel (u first;
 * mean 0, |v| mostly < 16 in 0x54000099, the bump map of every rs_interior_bumpenvmap_base material). Uploaded as
 * rg8unorm with a +128 bias (WebGPU has rg8snorm, but a biased unorm keeps 0 exact and filters the same); the shader
 * maps it back with (x * 255 - 128) / 127.
 */
export function bumpTexture(key: number | string, t: { width: number; height: number; data: Uint8Array; mips: { offset: number; size: number; width: number; height: number }[] }): DecodedTexture {
  const mips: DecodedTexture['mips'] = [];
  let bytes = 0;
  for (const m of t.mips) {
    const src = t.data.subarray(m.offset, m.offset + m.size);
    const px = new Uint8Array(m.width * m.height * 2);
    for (let i = 0; i < px.length && i < src.length; i++) px[i] = (src[i] + 128) & 0xff;
    mips.push({ data: px, bytesPerRow: m.width * 2, rowsPerImage: m.height, width: m.width, height: m.height });
    bytes += px.length;
  }
  return { key, format: 'rg8unorm', width: t.width, height: t.height, mips, bytes };
}

/** An RGBA8 image (lightmaps) with a box-filtered mip chain. */
export function rgbaTexture(key: number | string, width: number, height: number, rgba: Uint8Array, withMips = true): DecodedTexture {
  const mips: DecodedTexture['mips'] = [{ data: rgba, bytesPerRow: width * 4, rowsPerImage: height, width, height }];
  let bytes = rgba.length;
  let w = width, h = height, src = rgba;
  while (withMips && (w > 1 || h > 1)) {
    const nw = Math.max(1, w >> 1), nh = Math.max(1, h >> 1);
    const dst = new Uint8Array(nw * nh * 4);
    for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
      for (let c = 0; c < 4; c++) {
        let s = 0, n = 0;
        for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
          const sx = Math.min(w - 1, x * 2 + dx), sy = Math.min(h - 1, y * 2 + dy);
          s += src[(sy * w + sx) * 4 + c]; n++;
        }
        dst[(y * nw + x) * 4 + c] = Math.round(s / n);
      }
    }
    mips.push({ data: dst, bytesPerRow: nw * 4, rowsPerImage: nh, width: nw, height: nh });
    bytes += dst.length;
    w = nw; h = nh; src = dst;
  }
  return { key, format: 'rgba8unorm', width, height, mips, bytes };
}
