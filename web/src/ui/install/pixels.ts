/**
 * CPU decode of .txa mips to RGBA for 2D canvases (HUD icons and maps; the 3D renderer uploads BC data to the GPU
 * instead). A8R8G8B8 is stored B,G,R,A; BC1/BC2/BC3 are the standard DXT1/3/5 block formats.
 */
import type { Txa } from '../../formats/txa';

export function txaToRgba(t: Txa, mip = 0): { width: number; height: number; rgba: Uint8ClampedArray } {
  const m = t.mips[mip];
  const src = t.data.subarray(m.offset, m.offset + m.size);
  const out = new Uint8ClampedArray(m.width * m.height * 4);
  if (t.format === 'bgra8') {
    for (let i = 0; i < m.width * m.height; i++) {
      out[i * 4] = src[i * 4 + 2]; out[i * 4 + 1] = src[i * 4 + 1]; out[i * 4 + 2] = src[i * 4]; out[i * 4 + 3] = src[i * 4 + 3];
    }
  } else if (t.format === 'bc1' || t.format === 'bc2' || t.format === 'bc3') {
    decodeBc(src, m.width, m.height, t.format, out);
  } else throw new Error(`no CPU decode for ${t.format}`);
  return { width: m.width, height: m.height, rgba: out };
}

const c565 = (c: number): [number, number, number] => [((c >> 11) & 31) * 255 / 31, ((c >> 5) & 63) * 255 / 63, (c & 31) * 255 / 31];

export function decodeBc(src: Uint8Array, w: number, h: number, format: 'bc1' | 'bc2' | 'bc3', out: Uint8ClampedArray) {
  const bw = Math.ceil(w / 4), bh = Math.ceil(h / 4);
  const blk = format === 'bc1' ? 8 : 16;
  const pal = new Float32Array(16);
  const alpha = new Uint8Array(16);
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
    let o = (by * bw + bx) * blk;
    alpha.fill(255);
    if (format === 'bc2') {
      for (let i = 0; i < 16; i++) alpha[i] = ((src[o + (i >> 1)] >> ((i & 1) * 4)) & 15) * 17;
      o += 8;
    } else if (format === 'bc3') {
      const a0 = src[o], a1 = src[o + 1];
      const a = [a0, a1, 0, 0, 0, 0, 0, 0];
      if (a0 > a1) for (let i = 1; i < 7; i++) a[i + 1] = ((7 - i) * a0 + i * a1) / 7;
      else { for (let i = 1; i < 5; i++) a[i + 1] = ((5 - i) * a0 + i * a1) / 5; a[6] = 0; a[7] = 255; }
      let bits = 0, nb = 0, p = o + 2;
      for (let i = 0; i < 16; i++) {
        while (nb < 3) { bits |= src[p++] << nb; nb += 8; }
        alpha[i] = a[bits & 7]; bits >>= 3; nb -= 3;
      }
      o += 8;
    }
    const c0 = src[o] | (src[o + 1] << 8), c1 = src[o + 2] | (src[o + 3] << 8);
    const [r0, g0, b0] = c565(c0), [r1, g1, b1] = c565(c1);
    pal.set([r0, g0, b0, 255, r1, g1, b1, 255]);
    if (c0 > c1 || format !== 'bc1') {
      pal.set([(2 * r0 + r1) / 3, (2 * g0 + g1) / 3, (2 * b0 + b1) / 3, 255, (r0 + 2 * r1) / 3, (g0 + 2 * g1) / 3, (b0 + 2 * b1) / 3, 255], 8);
    } else {
      pal.set([(r0 + r1) / 2, (g0 + g1) / 2, (b0 + b1) / 2, 255, 0, 0, 0, 0], 8);
    }
    const idx = src[o + 4] | (src[o + 5] << 8) | (src[o + 6] << 16) | (src[o + 7] << 24);
    for (let i = 0; i < 16; i++) {
      const x = bx * 4 + (i & 3), y = by * 4 + (i >> 2);
      if (x >= w || y >= h) continue;
      const k = ((idx >>> (i * 2)) & 3) * 4, d = (y * w + x) * 4;
      out[d] = pal[k]; out[d + 1] = pal[k + 1]; out[d + 2] = pal[k + 2];
      out[d + 3] = format === 'bc1' ? pal[k + 3] : alpha[i];
    }
  }
}
