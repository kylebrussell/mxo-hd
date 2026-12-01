/**
 * Small math kit for characters. Matrices are column-major Float32Array(16) for column vectors, like
 * src/render/math.ts. The files store row-major matrices for row vectors (D3D style); those 16 floats read as
 * column-major are already the column-vector matrix, so file matrices are used as-is.
 * Quaternions are [x, y, z, w].
 */
export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];
export type Mat4 = Float32Array;

export function identity(): Mat4 { const m = new Float32Array(16); m[0] = m[5] = m[10] = m[15] = 1; return m; }

/** out = a * b (column-major); out may alias neither a nor b. */
export function mul(a: ArrayLike<number>, b: ArrayLike<number>, out: Mat4 = new Float32Array(16), oo = 0, ao = 0, bo = 0): Mat4 {
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    out[oo + c * 4 + r] = a[ao + r] * b[bo + c * 4] + a[ao + 4 + r] * b[bo + c * 4 + 1] + a[ao + 8 + r] * b[bo + c * 4 + 2] + a[ao + 12 + r] * b[bo + c * 4 + 3];
  }
  return out;
}

/** Inverse of an affine matrix (rotation/scale + translation). */
export function invertAffine(m: ArrayLike<number>): Mat4 {
  const a = m[0], b = m[4], c = m[8], d = m[1], e = m[5], f = m[9], g = m[2], h = m[6], i = m[10];
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  const s = det ? 1 / det : 0;
  const o = new Float32Array(16);
  o[0] = A * s; o[4] = -(b * i - c * h) * s; o[8] = (b * f - c * e) * s;
  o[1] = B * s; o[5] = (a * i - c * g) * s; o[9] = -(a * f - c * d) * s;
  o[2] = C * s; o[6] = -(a * h - b * g) * s; o[10] = (a * e - b * d) * s;
  const tx = m[12], ty = m[13], tz = m[14];
  o[12] = -(o[0] * tx + o[4] * ty + o[8] * tz);
  o[13] = -(o[1] * tx + o[5] * ty + o[9] * tz);
  o[14] = -(o[2] * tx + o[6] * ty + o[10] * tz);
  o[15] = 1;
  return o;
}

/** Rotation + translation matrix from a unit quaternion (column vectors: v' = R v + t). */
export function fromRotTrans(q: ArrayLike<number>, t: ArrayLike<number>, out: Mat4 = new Float32Array(16), o = 0, qo = 0, to = 0): Mat4 {
  const x = q[qo], y = q[qo + 1], z = q[qo + 2], w = q[qo + 3];
  const xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
  out[o] = 1 - 2 * (yy + zz); out[o + 1] = 2 * (xy + wz); out[o + 2] = 2 * (xz - wy); out[o + 3] = 0;
  out[o + 4] = 2 * (xy - wz); out[o + 5] = 1 - 2 * (xx + zz); out[o + 6] = 2 * (yz + wx); out[o + 7] = 0;
  out[o + 8] = 2 * (xz + wy); out[o + 9] = 2 * (yz - wx); out[o + 10] = 1 - 2 * (xx + yy); out[o + 11] = 0;
  out[o + 12] = t[to]; out[o + 13] = t[to + 1]; out[o + 14] = t[to + 2]; out[o + 15] = 1;
  return out;
}

/** Unit quaternion of the rotation part of a (pure rotation) matrix. */
export function quatFromMat(m: ArrayLike<number>): Quat {
  const m00 = m[0], m11 = m[5], m22 = m[10];
  const tr = m00 + m11 + m22;
  let q: Quat;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    q = [(m[6] - m[9]) / s, (m[8] - m[2]) / s, (m[1] - m[4]) / s, 0.25 * s];
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    q = [0.25 * s, (m[4] + m[1]) / s, (m[8] + m[2]) / s, (m[6] - m[9]) / s];
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    q = [(m[4] + m[1]) / s, 0.25 * s, (m[9] + m[6]) / s, (m[8] - m[2]) / s];
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    q = [(m[8] + m[2]) / s, (m[9] + m[6]) / s, 0.25 * s, (m[1] - m[4]) / s];
  }
  return normalizeQ(q);
}

export function normalizeQ(q: Quat): Quat {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

/** Spherical interpolation (shortest arc), written into out[o..o+3]. */
export function slerp(a: ArrayLike<number>, ao: number, b: ArrayLike<number>, bo: number, t: number, out: Float32Array | number[], o = 0): void {
  let bx = b[bo], by = b[bo + 1], bz = b[bo + 2], bw = b[bo + 3];
  let d = a[ao] * bx + a[ao + 1] * by + a[ao + 2] * bz + a[ao + 3] * bw;
  if (d < 0) { d = -d; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  let s0: number, s1: number;
  if (d > 0.9995) { s0 = 1 - t; s1 = t; }
  else { const th = Math.acos(d), sn = Math.sin(th); s0 = Math.sin((1 - t) * th) / sn; s1 = Math.sin(t * th) / sn; }
  let x = s0 * a[ao] + s1 * bx, y = s0 * a[ao + 1] + s1 * by, z = s0 * a[ao + 2] + s1 * bz, w = s0 * a[ao + 3] + s1 * bw;
  // docs/PERF.md "HUD round 3": not Math.hypot (slower, and it allocated per call: per bone per character per frame)
  const l = Math.sqrt(x * x + y * y + z * z + w * w) || 1;
  out[o] = x / l; out[o + 1] = y / l; out[o + 2] = z / l; out[o + 3] = w / l;
}

/** Rotation about +Y by `yaw` radians (LithTech: 0 faces +Z, positive turns towards +X). */
export function yawQuat(yaw: number): Quat { return [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)]; }

export function transformPoint(m: ArrayLike<number>, p: ArrayLike<number>, mo = 0): Vec3 {
  return [
    m[mo] * p[0] + m[mo + 4] * p[1] + m[mo + 8] * p[2] + m[mo + 12],
    m[mo + 1] * p[0] + m[mo + 5] * p[1] + m[mo + 9] * p[2] + m[mo + 13],
    m[mo + 2] * p[0] + m[mo + 6] * p[1] + m[mo + 10] * p[2] + m[mo + 14],
  ];
}
