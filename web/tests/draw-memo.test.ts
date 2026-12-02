import { describe, expect, it } from 'vitest';
import { LAYOUT_PNT, LAYOUT_PNTL } from '../src/world/bundle';
import { recordDecalList, recordSceneRange, sameMatrix, SCENE_MERGE_SETTLE_MS, sceneMergeReady, type GpuBatch, type SceneMergeState } from '../src/world/world';

// docs/PERF.md frame rounds 13-14: World.draw reuses the sectors' part of the last draw only while the unjittered view
// is exactly the same, and merges visible sector recordings into one render bundle while the view stays still.

describe('sameMatrix', () => {
  it('is true only for exactly equal matrices', () => {
    const a = new Float32Array(16).map((_, i) => i * 0.5), b = Float32Array.from(a);
    expect(sameMatrix(a, b)).toBe(true);
    b[15] += 1e-6;
    expect(sameMatrix(a, b)).toBe(false);
    const c = Float32Array.from(a); c[0] = -0.0001;
    expect(sameMatrix(a, c)).toBe(false);
  });
});

function makeBatch(o: {
  layout?: number; pipe?: unknown; mg?: unknown; lg?: unknown;
  blended?: boolean; decal?: boolean; firstIndex?: number; indexCount?: number; baseVertex?: number;
}): GpuBatch {
  return {
    layout: o.layout ?? LAYOUT_PNT,
    texture: 1, env: 0, bump: 0, lightmap: 'lm', style: 0,
    firstIndex: o.firstIndex ?? 0, indexCount: o.indexCount ?? 36, baseVertex: o.baseVertex ?? 0,
    min: [0, 0, 0], max: [1, 1, 1],
    pipeline: o.pipe as GPURenderPipeline,
    blended: !!o.blended,
    centre: [0.5, 0.5, 0.5],
    desc: { blend: o.blended ? 'alphaBlend' : 'opaque', src: 0, dst: 0, cull: 'back', depthWrite: !o.blended, depthTest: true, alphaTest: false, alphaRef: 0, env: false, fullbright: false, decal: !!o.decal },
    mg: o.mg as GPUBindGroup, mgOk: true, mgEpoch: 0, mgVer: 0,
    lg: o.lg as GPUBindGroup, lgOk: true, lgEpoch: 0, lgVer: 0,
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
    drawIndexedIndirect: (buf: any, off: number) => ops.push(`indirect:${buf}:${off}`),
  } as unknown as GPURenderBundleEncoder;
  return { enc, ops };
}

describe('recordSceneRange', () => {
  const bindBuf = (pass: GPURenderBundleEncoder, g: any, layout: number) => {
    if (layout === LAYOUT_PNTL) { pass.setVertexBuffer(0, g.lvbuf); pass.setIndexBuffer(g.libuf, 'uint32'); }
    else { pass.setVertexBuffer(0, g.vbuf); pass.setIndexBuffer(g.ibuf, 'uint32'); }
  };

  it('deduplicates pipelines and materials across bundles while rebinding each bundle buffers and resetting group 2 on non-lightmapped layouts', () => {
    const visible = [
      {
        vbuf: 'v0', ibuf: 'i0', lvbuf: 'lv0', libuf: 'li0', slot0: undefined,
        batches: [
          makeBatch({ layout: LAYOUT_PNTL, pipe: 'pLM', mg: 'm1', lg: 'lmA', firstIndex: 0, indexCount: 12 }),
          makeBatch({ layout: LAYOUT_PNT, pipe: 'pPNT', mg: 'm1', firstIndex: 12, indexCount: 18 }),
        ],
      },
      {
        vbuf: 'v1', ibuf: 'i1', lvbuf: 'lv1', libuf: 'li1', slot0: undefined,
        batches: [
          // Same pipeline & material as previous batch: only buffers rebind
          makeBatch({ layout: LAYOUT_PNT, pipe: 'pPNT', mg: 'm1', firstIndex: 0, indexCount: 24 }),
          // Returning to LAYOUT_PNTL with the same lightmap 'lmA' MUST rebind group 2 after LAYOUT_PNT
          makeBatch({ layout: LAYOUT_PNTL, pipe: 'pLM', mg: 'm2', lg: 'lmA', firstIndex: 24, indexCount: 30 }),
        ],
      },
    ] as any[];

    const { enc, ops } = mockEncoder();
    const state: SceneMergeState = { pipe: undefined, mg: undefined, lg: undefined };
    recordSceneRange(enc, visible, 0, visible.length, state, null, bindBuf, () => {});
    expect(ops).toEqual([
      'pipe:pLM', 'vb:0:lv0', 'ib:li0:uint32', 'bg:1:m1', 'bg:2:lmA', 'draw:12:1:0:0',
      'pipe:pPNT', 'vb:0:v0', 'ib:i0:uint32', 'draw:18:1:12:0',
      'vb:0:v1', 'ib:i1:uint32', 'draw:24:1:0:0',
      'pipe:pLM', 'vb:0:lv1', 'ib:li1:uint32', 'bg:1:m2', 'bg:2:lmA', 'draw:30:1:24:0',
    ]);
  });

  it('skips blended and decal batches while preserving exact GPU-cull indirect offsets, and matches chunked encoding', () => {
    const visible = [
      {
        vbuf: 'v0', ibuf: 'i0', slot0: 10,
        batches: [
          makeBatch({ pipe: 'p0', mg: 'm0', blended: true }),            // k=0 skipped
          makeBatch({ pipe: 'p0', mg: 'm0', decal: true }),              // k=1 skipped
          makeBatch({ pipe: 'p0', mg: 'm0', indexCount: 6 }),            // k=2 -> slot 12
        ],
      },
      {
        vbuf: 'v1', ibuf: 'i1', slot0: undefined,                        // not yet registered: direct draw
        batches: [
          makeBatch({ pipe: 'p0', mg: 'm0', firstIndex: 3, indexCount: 9, baseVertex: 2 }),
        ],
      },
      {
        vbuf: 'v2', ibuf: 'i2', slot0: 40,
        batches: [
          makeBatch({ pipe: 'p1', mg: 'm1', indexCount: 15 }),           // k=0 -> slot 40
        ],
      },
    ] as any[];

    const cull = { args: 'cullArgs' as unknown as GPUBuffer };
    const single = mockEncoder();
    recordSceneRange(single.enc, visible, 0, visible.length, { pipe: undefined, mg: undefined, lg: undefined }, cull, bindBuf, () => {});

    const chunked = mockEncoder();
    const st: SceneMergeState = { pipe: undefined, mg: undefined, lg: undefined };
    recordSceneRange(chunked.enc, visible, 0, 1, st, cull, bindBuf, () => {});
    recordSceneRange(chunked.enc, visible, 1, 2, st, cull, bindBuf, () => {});
    recordSceneRange(chunked.enc, visible, 2, 3, st, cull, bindBuf, () => {});

    expect(chunked.ops).toEqual(single.ops);
    expect(single.ops).toEqual([
      'pipe:p0', 'vb:0:v0', 'ib:i0:uint32', 'bg:1:m0', 'indirect:cullArgs:240',
      'vb:0:v1', 'ib:i1:uint32', 'draw:9:1:3:2',
      'pipe:p1', 'vb:0:v2', 'ib:i2:uint32', 'bg:1:m1', 'indirect:cullArgs:800',
    ]);
  });

  it('appends decals into the merged recording and returns exact draw and triangle counts', () => {
    const g0 = { vbuf: 'v0', ibuf: 'i0', lvbuf: 'lv0', libuf: 'li0' } as any;
    const g1 = { vbuf: 'v1', ibuf: 'i1', lvbuf: 'lv1', libuf: 'li1' } as any;
    const decals = [
      { b: makeBatch({ pipe: 'pDecal', mg: 'mD', decal: true, indexCount: 6, firstIndex: 0 }), g: g0 },
      { b: makeBatch({ pipe: 'pDecal', mg: 'mD', decal: true, indexCount: 12, firstIndex: 6 }), g: g0 },
      { b: makeBatch({ pipe: undefined, mg: 'mD', decal: true, indexCount: 6 }), g: g1 }, // uncompiled skipped
      { b: makeBatch({ pipe: 'pDecal', mg: 'mD2', decal: true, indexCount: 18, firstIndex: 0 }), g: g1 },
    ];
    const { enc, ops } = mockEncoder();
    const state: SceneMergeState = { pipe: 'pOpaque' as any, mg: 'mD' as any, lg: 'lm0' as any };
    const counts = recordDecalList(enc, decals, state, bindBuf, () => {});
    expect(counts).toEqual({ draws: 3, tris: 12 });
    expect(state.lg).toBeUndefined();
    expect(ops).toEqual([
      'pipe:pDecal', 'vb:0:v0', 'ib:i0:uint32', 'draw:6:1:0:0',
      'draw:12:1:6:0',
      'vb:0:v1', 'ib:i1:uint32', 'bg:1:mD2', 'draw:18:1:0:0',
    ]);
  });
});

describe('sceneMergeReady', () => {
  it('waits until the memo has held unchanged for SCENE_MERGE_SETTLE_MS', () => {
    expect(sceneMergeReady(1000, 1000)).toBe(false);
    expect(sceneMergeReady(1000, 1000 + SCENE_MERGE_SETTLE_MS - 1)).toBe(false);
    expect(sceneMergeReady(1000, 1000 + SCENE_MERGE_SETTLE_MS)).toBe(true);
    expect(sceneMergeReady(1000, 1000 + SCENE_MERGE_SETTLE_MS + 250)).toBe(true);
  });
});
