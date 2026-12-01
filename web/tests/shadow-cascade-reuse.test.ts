import { describe, expect, it } from 'vitest';
import {
  cameraFrame, cascadeCovers, cascadeDue, cascadePeriods, computeCascades, SHADOW_CONFIGS, ShadowMaps, sliceCorners, type V3,
} from '../src/render/post/shadows';
import { cameraBasis } from '../src/render/math';

// docs/PERF.md frame round 7: the far cascades are drawn every other frame; between turns a layer keeps its map and
// matrix, and is drawn off its turn when it no longer covers its slice of the view.

const g = globalThis as Record<string, unknown>;
g.GPUBufferUsage ??= { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 };
g.GPUTextureUsage ??= { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };
g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };

/** A GPUDevice stand-in that records uniform writes and render passes. */
function fakeDevice() {
  const writes: number[] = [];
  const buffers: object[] = [];
  const device = {
    queue: { writeBuffer: (b: object) => { writes.push(buffers.indexOf(b)); } },
    createBuffer: () => { const b = { destroy() {} }; buffers.push(b); return b; },
    createSampler: () => ({}),
    createBindGroupLayout: () => ({}),
    createBindGroup: () => ({}),
    createTexture: (d: { size: number[] }) => ({ depthOrArrayLayers: d.size[2], destroy() {}, createView: () => ({}) }),
  };
  let passes = 0;
  const encoder = { beginRenderPass: () => { passes++; return { end() {} }; } };
  return { device: device as unknown as GPUDevice, writes, encoder: encoder as unknown as GPUCommandEncoder, passes: () => passes };
}

const sun: V3 = [0.4, 0.8, 0.3];
const view = (eye: V3, yaw: number, pitch = -0.1) => {
  const { f, r, u } = cameraBasis({ pos: eye, yaw, pitch } as never);
  return { eye, forward: f as V3, right: r as V3, up: u as V3, fovY: 1.1, aspect: 16 / 9, near: 10, sunDir: sun };
};

function maps() {
  const f = fakeDevice();
  const m = new ShadowMaps(f.device);
  m.configure(SHADOW_CONFIGS.high);
  const drawnOn = (input: ReturnType<typeof view>) => {
    m.update(input);
    const before = f.passes();
    const casters: number[] = [];
    m.encode(f.encoder, (ctx) => casters.push(ctx.cascade));
    expect(f.passes() - before).toBe(casters.length);
    return casters;
  };
  return { m, f, drawnOn };
}

describe('shadow cascade schedule', () => {
  it('draws the near cascades every frame and staggers the far ones', () => {
    expect(cascadePeriods(4)).toEqual([1, 1, 2, 2]);
    expect(cascadePeriods(3)).toEqual([1, 1, 2]);
    expect(cascadePeriods(2)).toEqual([1, 2]);
    expect(cascadePeriods(1)).toEqual([1]);
    // four cascades: 2 and 3 alternate, so every frame draws three
    for (let frame = 0; frame < 6; frame++) {
      const due = cascadePeriods(4).map((p, i) => cascadeDue(i, p, frame));
      expect(due.filter(Boolean).length).toBe(3);
      expect(due[2]).not.toBe(due[3]);
    }
  });

  it('cameraFrame without right / up matches the camera basis', () => {
    for (const [yaw, pitch] of [[0, 0], [0.7, -0.3], [-2.1, 0.5]]) {
      const b = cameraBasis({ pos: [0, 0, 0], yaw, pitch } as never);
      const c = cameraFrame(b.f as V3);
      for (let k = 0; k < 3; k++) { expect(c.r[k]).toBeCloseTo(b.r[k]); expect(c.u[k]).toBeCloseTo(b.u[k]); }
    }
  });

  it('a cascade covers its own slice, and not one far away', () => {
    const v = view([1000, 500, -2000], 0.3);
    const cs = computeCascades({ ...v, ...SHADOW_CONFIGS.high });
    const b = cameraFrame(v.forward, v.right, v.up);
    let d0 = v.near;
    for (const c of cs) {
      const corners = sliceCorners(v.eye, b.f, b.r, b.u, v.fovY, v.aspect, d0, c.split);
      expect(cascadeCovers(c.viewProj, corners, 8 / 2048, (4 * c.texel) / c.depth)).toBe(true);
      const far = corners.map((p) => [p[0] + 5 * c.radius, p[1], p[2]] as V3);
      expect(cascadeCovers(c.viewProj, far, 0, 0)).toBe(false);
      d0 = c.split;
    }
  });

  it('standing still: the far layers are drawn on alternate frames and keep their matrices', () => {
    const { m, f, drawnOn } = maps();
    const v = view([1000, 500, -2000], 0.3);
    expect(drawnOn(v)).toEqual([0, 1, 2, 3]); // the first frame draws everything
    f.writes.length = 0;
    const seen: number[][] = [];
    for (let i = 0; i < 6; i++) seen.push(drawnOn(v));
    for (const d of seen) { expect(d.length).toBe(3); expect(d.slice(0, 2)).toEqual([0, 1]); }
    expect(seen.map((d) => d[2])).toEqual([3, 2, 3, 2, 3, 2]);
    // a uniform is written only for a layer that is drawn
    expect(f.writes.length).toBe(18);
    expect(m.stats.forced).toBe(0);
  });

  it('a kept layer holds the matrix it was drawn with while the camera walks; receivers sample with it', () => {
    const { m, drawnOn } = maps();
    const v0 = view([1000, 500, -2000], 0.3);
    drawnOn(v0); // frame 0: every layer
    expect(drawnOn(v0)).toEqual([0, 1, 3]);
    expect(drawnOn(v0)).toEqual([0, 1, 2]);
    const held = Array.from(m.cascades[2].viewProj);
    // walk 60 units (a run step or two): cascade 2 is not due, still covers its slice, and keeps its matrix
    const v1 = view([1000 + 60 * Math.sin(0.3), 500, -2000 + 60 * Math.cos(0.3)], 0.3);
    expect(drawnOn(v1)).toEqual([0, 1, 3]);
    expect(Array.from(m.cascades[2].viewProj)).toEqual(held);
    const fresh = computeCascades({ ...v1, ...SHADOW_CONFIGS.high });
    expect(Array.from(m.cascades[2].viewProj)).not.toEqual(Array.from(fresh[2].viewProj));
    for (const i of [0, 1, 3]) expect(Array.from(m.cascades[i].viewProj)).toEqual(Array.from(fresh[i].viewProj));
    expect(m.stats.forced).toBe(0);
  });

  it('a fast turn draws a layer off its turn when it no longer covers the view', () => {
    const { m, drawnOn } = maps();
    const v0 = view([1000, 500, -2000], 0.3);
    drawnOn(v0);
    expect(drawnOn(v0)).toEqual([0, 1, 3]);
    // half a turn in one frame: cascade 2 is due, cascade 3 is not but no longer covers the view
    expect(drawnOn(view(v0.eye, 0.3 + Math.PI))).toEqual([0, 1, 2, 3]);
    expect(m.stats.forced).toBe(1);
  });

  it('a teleport, a sun change, new settings or stagger off draw every layer', () => {
    const { m, drawnOn } = maps();
    const v0 = view([1000, 500, -2000], 0.3);
    drawnOn(v0); drawnOn(v0);
    expect(drawnOn(view([90000, 500, 40000], 0.3))).toEqual([0, 1, 2, 3]);
    const v1 = view([90000, 500, 40000], 0.3);
    drawnOn(v1);
    expect(drawnOn({ ...v1, sunDir: [0.5, 0.7, 0.3] })).toEqual([0, 1, 2, 3]);
    drawnOn(v1);
    m.configure({ ...SHADOW_CONFIGS.high, distance: 20000 });
    expect(drawnOn(v1)).toEqual([0, 1, 2, 3]);
    m.stagger = false;
    for (let i = 0; i < 3; i++) expect(drawnOn(v1)).toEqual([0, 1, 2, 3]);
  });

  it('a sun moving slowly (under a degree a frame) keeps the staggered schedule', () => {
    const { drawnOn } = maps();
    const v = view([1000, 500, -2000], 0.3);
    drawnOn(v);
    for (let i = 0; i < 6; i++) {
      const a = 0.0005 * i;
      expect(drawnOn({ ...v, sunDir: [0.4 + a, 0.8, 0.3 - a] }).length).toBe(3);
    }
  });
});
