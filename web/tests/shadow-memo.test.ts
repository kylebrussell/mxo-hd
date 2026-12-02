import { describe, expect, it } from 'vitest';
import { aabbVisible } from '../src/render/math';
import { clipPlanesZ01, computeCascades, type CascadeInput } from '../src/render/post/shadows';
import { LAYOUT_PNT, LAYOUT_PNTL } from '../src/world/bundle';
import { orthoFrustumInside, recordShadowRange, SHADOW_CULL_PAD, type GpuBatch, type ShadowMergeState } from '../src/world/world';

// docs/PERF.md frame round 15: per-cascade frustum-culled shadow memo + incremental merged shadow recording.

function baseInput(over: Partial<CascadeInput> = {}): CascadeInput {
  return {
    eye: [17020, 660, 2693],
    forward: [0, -0.08, 1],
    fovY: 1.1,
    aspect: 16 / 9,
    near: 10,
    sunDir: [0.4, 0.8, 0.3],
    cascades: 3,
    size: 2048,
    distance: 10000,
    ...over,
  };
}

function padPlanes(planes: Float32Array[], pad: number): Float32Array[] {
  return planes.map((p) => new Float32Array([p[0], p[1], p[2], p[3] + pad]));
}

describe('orthoFrustumInside', () => {
  it('accepts identical matrices and tiny sun drift, rejects large sun rotation or camera travel', () => {
    const c0 = computeCascades(baseInput());
    for (const c of c0) {
      expect(orthoFrustumInside(c.viewProj, c.viewProj, SHADOW_CULL_PAD)).toBe(true);
    }

    // Small sun drift (~0.05 deg): all 3 cascades remain inside the 5% clip pad
    const drift = computeCascades(baseInput({ sunDir: [0.4005, 0.8, 0.2995] }));
    for (let i = 0; i < 3; i++) {
      expect(orthoFrustumInside(c0[i].viewProj, drift[i].viewProj, SHADOW_CULL_PAD)).toBe(true);
    }

    // Large sun rotation (~5 deg): cascade 0 exceeds the 5% pad
    const bigSun = computeCascades(baseInput({ sunDir: [0.48, 0.78, 0.25] }));
    expect(orthoFrustumInside(c0[0].viewProj, bigSun[0].viewProj, SHADOW_CULL_PAD)).toBe(false);

    // Camera moved 300 units: cascade 0 (R ~1.5k) exceeds 5% pad (~75 u), cascade 2 (R ~10k) still inside
    const moved = computeCascades(baseInput({ eye: [17320, 660, 2693] }));
    expect(orthoFrustumInside(c0[0].viewProj, moved[0].viewProj, SHADOW_CULL_PAD)).toBe(false);
    expect(orthoFrustumInside(c0[2].viewProj, moved[2].viewProj, SHADOW_CULL_PAD)).toBe(true);

    // Camera moved 2,000 units: all cascades invalidate
    const far = computeCascades(baseInput({ eye: [19020, 660, 2693] }));
    for (let i = 0; i < 3; i++) {
      expect(orthoFrustumInside(c0[i].viewProj, far[i].viewProj, SHADOW_CULL_PAD)).toBe(false);
    }
  });

  it('guarantees conservative AABB visibility whenever orthoFrustumInside returns true', () => {
    const c0 = computeCascades(baseInput());
    // Slight sun drift + slight camera nudge that stays within pad for every cascade
    const c1 = computeCascades(baseInput({ eye: [17035, 660, 2705], sunDir: [0.4004, 0.8, 0.2996] }));
    for (let ci = 0; ci < 3; ci++) {
      expect(orthoFrustumInside(c0[ci].viewProj, c1[ci].viewProj, SHADOW_CULL_PAD)).toBe(true);
      const padded0 = padPlanes(clipPlanesZ01(c0[ci].viewProj), SHADOW_CULL_PAD);
      const exact1 = clipPlanesZ01(c1[ci].viewProj);
      // Deterministic pseudo-random AABBs spanning around the Mara camera
      let seed = 1337 + ci * 97;
      const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 0x100000000; };
      const span = c1[ci].radius * 4;
      let visibleCount = 0;
      for (let k = 0; k < 300; k++) {
        const cx = 17020 + (rand() - 0.5) * span;
        const cy = 500 + (rand() - 0.5) * 4000;
        const cz = 2693 + rand() * span;
        const hx = 100 + rand() * 400, hy = 100 + rand() * 400, hz = 100 + rand() * 400;
        const min = [cx - hx, cy - hy, cz - hz], max = [cx + hx, cy + hy, cz + hz];
        if (aabbVisible(exact1, min, max)) {
          visibleCount++;
          expect(aabbVisible(padded0, min, max)).toBe(true);
        }
      }
      expect(visibleCount).toBeGreaterThan(20);
    }
  });
});

function makeBatch(o: {
  layout?: number; caster?: unknown; mg?: unknown;
  blended?: boolean; flat?: boolean; depthWrite?: boolean;
  firstIndex?: number; indexCount?: number; baseVertex?: number;
}): GpuBatch {
  return {
    layout: o.layout ?? LAYOUT_PNT,
    texture: 1, env: 0, bump: 0, lightmap: '', style: 0,
    firstIndex: o.firstIndex ?? 0, indexCount: o.indexCount ?? 36, baseVertex: o.baseVertex ?? 0,
    min: [0, 0, 0], max: [1, 1, 1],
    blended: !!o.blended,
    centre: [0.5, 0.5, 0.5],
    desc: {
      blend: o.blended ? 'alphaBlend' : 'opaque', src: 0, dst: 0, cull: 'back',
      depthWrite: o.depthWrite ?? !o.blended, depthTest: true, alphaTest: false, alphaRef: 0,
      env: false, fullbright: false, flat: !!o.flat,
    },
    caster: o.caster as GPURenderPipeline,
    mg: o.mg as GPUBindGroup, mgOk: true, mgEpoch: 0, mgVer: 0,
  };
}

function mockEncoder() {
  const ops: string[] = [];
  const enc = {
    setPipeline: (p: any) => ops.push(`pipe:${p}`),
    setVertexBuffer: (slot: number, b: any) => ops.push(`vb:${slot}:${b}`),
    setIndexBuffer: (b: any, fmt: string) => ops.push(`ib:${b}:${fmt}`),
    setBindGroup: (idx: number, g: any) => ops.push(`bg:${idx}:${g}`),
    drawIndexed: (count: number, inst: number, first: number, base: number) => ops.push(`draw:${count}:${inst}:${first}:${base}`),
  } as unknown as GPURenderBundleEncoder;
  return { enc, ops };
}

describe('recordShadowRange', () => {
  const bindBuf = (pass: GPURenderBundleEncoder, g: any, layout: number) => {
    if (layout === LAYOUT_PNTL) { pass.setVertexBuffer(0, g.lvbuf); pass.setIndexBuffer(g.libuf, 'uint32'); }
    else { pass.setVertexBuffer(0, g.vbuf); pass.setIndexBuffer(g.ibuf, 'uint32'); }
  };
  const pipeOf = (b: GpuBatch) => b.caster!;
  const matOf = (b: GpuBatch) => b.mg!;

  it('deduplicates caster pipelines and material groups across bundles, skips non-casters, and matches chunked encoding', () => {
    const visible = [
      {
        vbuf: 'v0', ibuf: 'i0', lvbuf: 'lv0', libuf: 'li0',
        batches: [
          makeBatch({ caster: 'c0', mg: 'm0', blended: true }),            // skipped
          makeBatch({ caster: 'c0', mg: 'm0', flat: true }),               // skipped
          makeBatch({ caster: 'c0', mg: 'm0', depthWrite: false }),        // skipped
          makeBatch({ caster: 'c0', mg: 'm0', indexCount: 12 }),
          makeBatch({ caster: 'c0', mg: 'm1', indexCount: 18, firstIndex: 12 }),
        ],
      },
      {
        vbuf: 'v1', ibuf: 'i1', lvbuf: 'lv1', libuf: 'li1',
        batches: [
          // Same caster pipeline and material as end of bundle 0 -> only buffers rebind
          makeBatch({ caster: 'c0', mg: 'm1', indexCount: 24 }),
          makeBatch({ layout: LAYOUT_PNTL, caster: 'cLM', mg: 'm2', indexCount: 30, firstIndex: 6, baseVertex: 4 }),
        ],
      },
    ] as any[];

    const single = mockEncoder();
    recordShadowRange(single.enc, visible, 0, visible.length, { pipe: undefined, mg: undefined }, pipeOf, bindBuf, matOf);

    const chunked = mockEncoder();
    const st: ShadowMergeState = { pipe: undefined, mg: undefined };
    recordShadowRange(chunked.enc, visible, 0, 1, st, pipeOf, bindBuf, matOf);
    recordShadowRange(chunked.enc, visible, 1, 2, st, pipeOf, bindBuf, matOf);

    expect(chunked.ops).toEqual(single.ops);
    expect(single.ops).toEqual([
      'pipe:c0', 'vb:0:v0', 'ib:i0:uint32', 'bg:1:m0', 'draw:12:1:0:0',
      'bg:1:m1', 'draw:18:1:12:0',
      'vb:0:v1', 'ib:i1:uint32', 'draw:24:1:0:0',
      'pipe:cLM', 'vb:0:lv1', 'ib:li1:uint32', 'bg:1:m2', 'draw:30:1:6:4',
    ]);
  });
});
