/** Column-major 4x4 helpers. World is LithTech-native: left-handed, Y up, Z forward, rendered as-is. */
export type Mat4 = Float32Array;

export function mul4(a: Mat4, b: Mat4): Mat4 {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
    o[c * 4 + r] = s;
  }
  return o;
}

/** Reversed-Z infinite perspective for a left-handed view space (z forward): depth = near / z. */
export function perspectiveReversedLH(fovY: number, aspect: number, near: number): Mat4 {
  const f = 1 / Math.tan(fovY / 2);
  const m = new Float32Array(16);
  m[0] = f / aspect; m[5] = f; m[11] = 1; m[14] = near;
  return m;
}

export interface Camera { pos: [number, number, number]; yaw: number; pitch: number }

export function cameraBasis(c: Camera) {
  const cp = Math.cos(c.pitch), sp = Math.sin(c.pitch), cy = Math.cos(c.yaw), sy = Math.sin(c.yaw);
  const f: [number, number, number] = [sy * cp, sp, cy * cp];
  const r: [number, number, number] = [cy, 0, -sy];
  const u: [number, number, number] = [f[1] * r[2] - f[2] * r[1], f[2] * r[0] - f[0] * r[2], f[0] * r[1] - f[1] * r[0]];
  return { f, r, u };
}

export function viewLH(c: Camera): Mat4 {
  const { f, r, u } = cameraBasis(c);
  const e = c.pos;
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return new Float32Array([
    r[0], u[0], f[0], 0,
    r[1], u[1], f[1], 0,
    r[2], u[2], f[2], 0,
    -dot(r, e), -dot(u, e), -dot(f, e), 1,
  ]);
}

/** Frustum planes (a,b,c,d with a*x+b*y+c*z+d >= 0 inside) for a reversed-Z, infinite-far clip space. */
export function frustumPlanes(m: Mat4): Float32Array[] {
  const row = (i: number) => [m[i], m[4 + i], m[8 + i], m[12 + i]];
  const x = row(0), y = row(1), z = row(2), w = row(3);
  const p = (a: number[], s: number, b: number[]) => new Float32Array([0, 1, 2, 3].map((i) => a[i] + s * b[i]));
  return [p(w, 1, x), p(w, -1, x), p(w, 1, y), p(w, -1, y), p(w, -1, z)];
}

export function aabbVisible(planes: Float32Array[], min: number[], max: number[]): boolean {
  for (const pl of planes) {
    const x = pl[0] >= 0 ? max[0] : min[0], y = pl[1] >= 0 ? max[1] : min[1], z = pl[2] >= 0 ? max[2] : min[2];
    if (pl[0] * x + pl[1] * y + pl[2] * z + pl[3] < 0) return false;
  }
  return true;
}

/**
 * docs/PERF.md frame round 17: classify an AABB against frustum planes (a*x+b*y+c*z+d >= 0 inside):
 *   0 = outside (at least one plane rejects the positive vertex)
 *   1 = intersecting (straddles at least one plane)
 *   2 = wholly inside (even the negative vertex lies inside every plane)
 */
export function aabbClassify(planes: Float32Array[], min: number[], max: number[]): 0 | 1 | 2 {
  let inside: 0 | 1 | 2 = 2;
  for (let i = 0; i < planes.length; i++) {
    const pl = planes[i];
    const a = pl[0], b = pl[1], c = pl[2], d = pl[3];
    const px = a >= 0 ? max[0] : min[0];
    const py = b >= 0 ? max[1] : min[1];
    const pz = c >= 0 ? max[2] : min[2];
    if (a * px + b * py + c * pz + d < 0) return 0;
    if (inside === 2) {
      const nx = a >= 0 ? min[0] : max[0];
      const ny = b >= 0 ? min[1] : max[1];
      const nz = c >= 0 ? min[2] : max[2];
      if (a * nx + b * ny + c * nz + d < 0) inside = 1;
    }
  }
  return inside;
}
