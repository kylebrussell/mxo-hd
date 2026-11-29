// AssemblyScript hot paths for the MxO web client. No allocator: JS owns the linear memory layout
// and passes byte offsets. Built with --runtime stub; see src/wasm.ts.

/**
 * Bake `count` static vertices (8 floats: pos3, normal3, uv2) through a 3x4 affine transform
 * (row-major m[0..11]: r00 r01 r02 tx / r10 r11 r12 ty / r20 r21 r22 tz) into the destination stream,
 * which has the same layout. Normals use the rotation part (instances are rigid: no scale in MxO statics).
 */
export function bakeVertices(src: usize, count: u32, mat: usize, dst: usize): void {
  const r00 = load<f32>(mat, 0), r01 = load<f32>(mat, 4), r02 = load<f32>(mat, 8), tx = load<f32>(mat, 12);
  const r10 = load<f32>(mat, 16), r11 = load<f32>(mat, 20), r12 = load<f32>(mat, 24), ty = load<f32>(mat, 28);
  const r20 = load<f32>(mat, 32), r21 = load<f32>(mat, 36), r22 = load<f32>(mat, 40), tz = load<f32>(mat, 44);
  for (let i: u32 = 0; i < count; i++) {
    const s = src + (<usize>i << 5);
    const d = dst + (<usize>i << 5);
    const x = load<f32>(s, 0), y = load<f32>(s, 4), z = load<f32>(s, 8);
    const nx = load<f32>(s, 12), ny = load<f32>(s, 16), nz = load<f32>(s, 20);
    store<f32>(d, r00 * x + r01 * y + r02 * z + tx, 0);
    store<f32>(d, r10 * x + r11 * y + r12 * z + ty, 4);
    store<f32>(d, r20 * x + r21 * y + r22 * z + tz, 8);
    store<f32>(d, r00 * nx + r01 * ny + r02 * nz, 12);
    store<f32>(d, r10 * nx + r11 * ny + r12 * nz, 16);
    store<f32>(d, r20 * nx + r21 * ny + r22 * nz, 20);
    store<u64>(d, load<u64>(s, 24), 24);
  }
}

/** Copy u16 indices adding `base` (writes u32 indices so merged batches can exceed 65535 vertices). */
export function rebaseIndices(src: usize, count: u32, base: u32, dst: usize): void {
  for (let i: u32 = 0; i < count; i++) {
    store<u32>(dst + (<usize>i << 2), <u32>load<u16>(src + (<usize>i << 1)) + base);
  }
}

// ----------------------------------------------------------- BCn -> RGBA8 (fallback when the GPU lacks BC)

@inline function expand565(c: u32, out: usize): void {
  const r = (c >> 11) & 31, g = (c >> 5) & 63, b = c & 31;
  store<u8>(out, <u8>((r << 3) | (r >> 2)), 0);
  store<u8>(out, <u8>((g << 2) | (g >> 4)), 1);
  store<u8>(out, <u8>((b << 3) | (b >> 2)), 2);
  store<u8>(out, 255, 3);
}

// Scratch palette: 4 colours x 4 bytes at a fixed offset in the first page (below the 64 KiB JS-managed base).
const PAL: usize = 60000;
const ALPHA: usize = 60032;

function colorBlock(blk: usize, threeColorAllowed: bool): void {
  const c0 = <u32>load<u16>(blk), c1 = <u32>load<u16>(blk, 2);
  expand565(c0, PAL);
  expand565(c1, PAL + 4);
  for (let k: usize = 0; k < 3; k++) {
    const a = <u32>load<u8>(PAL + k), b = <u32>load<u8>(PAL + 4 + k);
    if (c0 > c1 || !threeColorAllowed) {
      store<u8>(PAL + 8 + k, <u8>((2 * a + b) / 3));
      store<u8>(PAL + 12 + k, <u8>((a + 2 * b) / 3));
    } else {
      store<u8>(PAL + 8 + k, <u8>((a + b) >> 1));
      store<u8>(PAL + 12 + k, 0);
    }
  }
  store<u8>(PAL + 11, 255);
  store<u8>(PAL + 15, (c0 > c1 || !threeColorAllowed) ? 255 : 0);
}

/** format: 1 = BC1 (DXT1), 2 = BC2 (DXT3), 3 = BC3 (DXT5). Output: width*height*4 RGBA8. */
export function decodeBC(format: u32, src: usize, width: u32, height: u32, dst: usize): void {
  const bw = (width + 3) >> 2, bh = (height + 3) >> 2;
  const bsize: usize = format == 1 ? 8 : 16;
  let blk = src;
  for (let by: u32 = 0; by < bh; by++) {
    for (let bx: u32 = 0; bx < bw; bx++) {
      const colorAt = format == 1 ? blk : blk + 8;
      colorBlock(colorAt, format == 1);
      if (format == 3) {
        const a0 = <u32>load<u8>(blk), a1 = <u32>load<u8>(blk, 1);
        store<u8>(ALPHA, <u8>a0); store<u8>(ALPHA + 1, <u8>a1);
        for (let k: u32 = 1; k < 7; k++) {
          let v: u32;
          if (a0 > a1) v = ((7 - k) * a0 + k * a1) / 7;
          else if (k < 5) v = ((5 - k) * a0 + k * a1) / 5;
          else v = k == 5 ? 0 : 255;
          store<u8>(ALPHA + 1 + k, <u8>v);
        }
      }
      const bits = load<u32>(colorAt, 4);
      const abits = format == 3 ? (load<u64>(blk) >> 16) : 0;
      for (let py: u32 = 0; py < 4; py++) {
        const y = by * 4 + py;
        if (y >= height) break;
        for (let px: u32 = 0; px < 4; px++) {
          const x = bx * 4 + px;
          if (x >= width) continue;
          const i = py * 4 + px;
          const ci = (bits >> (i * 2)) & 3;
          const o = dst + ((<usize>y * width + x) << 2);
          store<u32>(o, load<u32>(PAL + (<usize>ci << 2)));
          if (format == 2) {
            const nib = (<u32>load<u8>(blk + (i >> 1)) >> ((i & 1) * 4)) & 15;
            store<u8>(o, <u8>(nib * 17), 3);
          } else if (format == 3) {
            store<u8>(o, load<u8>(ALPHA + <usize>((abits >> (i * 3)) & 7)), 3);
          }
        }
      }
      blk += bsize;
    }
  }
}
