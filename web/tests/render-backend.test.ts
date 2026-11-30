import { describe, expect, it } from 'vitest';
import { LocalBackend, renderWorkerSupport } from '../src/render/backend';

/** docs/RENDER-WORKER.md step 1: the main-thread backend makes the page's old calls, in the old order. */
describe('render backend (main thread)', () => {
  function setup(occlude = true) {
    const calls: string[] = [];
    const renderer = {
      settings: { tag: 'settings' },
      lastGpuMs: 1.5, lastParts: { World: 2 }, lastViewProj: new Float32Array(16).fill(3), depthTexture: { tag: 'depth' },
      host: { chain: { stats: { passes: { scene: 0.4 } } } },
      render: (cam: unknown, canvas: unknown) => { calls.push('render'); expect(canvas).toBe(cnv); return { cpuMs: 7 }; },
      device: { queue: { onSubmittedWorkDone: async () => { calls.push('idle'); } } },
    };
    const cnv = { tag: 'canvas' };
    const scene = {
      world: () => ({ update: (p: number[]) => calls.push('world ' + p.join(',')) }),
      objects: () => ({ update: (dt: number) => calls.push('objects ' + dt) }),
      occlusion: () => ({ test: (depth: unknown, vp: unknown, plates: unknown[]) => calls.push(`occlusion ${plates.length}`) }),
      occlude: () => occlude,
    };
    const b = new LocalBackend(renderer as never, cnv as never, scene as never);
    return { b, calls, renderer };
  }
  it('runs doors, streaming, the game hook, the render and the occlusion test in that order, timing each', async () => {
    const { b, calls } = setup();
    const parts = { objects: -1, streaming: -1, combat: -1, render: -1, occlusion: -1 };
    b.frame({ cam: { pos: [1, 2, 3], yaw: 0, pitch: 0 } as never, now: 0, dt: 0.016, beforeRender: () => calls.push('combat'), plates: () => [{ id: 1, pos: [0, 0, 0] }] }, parts);
    expect(calls).toEqual(['objects 0.016', 'world 1,2,3', 'combat', 'render', 'occlusion 1']);
    expect(Object.values(parts).every((v) => v >= 0)).toBe(true);
    expect(b.lastRenderCpuMs).toBe(7);
    await b.idle();
    expect(calls.at(-1)).toBe('idle');
  });
  it('skips the occlusion test (and doesn\'t build the anchors) when nameplate occlusion is off', () => {
    const { b, calls } = setup(false);
    let built = false;
    b.frame({ cam: { pos: [0, 0, 0] } as never, now: 0, dt: 0, plates: () => { built = true; return []; } }, { objects: 0, streaming: 0, combat: 0, render: 0, occlusion: 0 });
    expect(calls.some((c) => c.startsWith('occlusion'))).toBe(false);
    expect(built).toBe(false);
  });
  it('reads the renderer\'s view-projection and stats', () => {
    const { b, renderer } = setup();
    expect(b.kind).toBe('main');
    expect(b.viewProj()).toBe(renderer.lastViewProj);
    expect([b.lastGpuMs, b.lastParts, b.passes]).toEqual([1.5, { World: 2 }, { scene: 0.4 }]);
  });
  it('the worker probe says no outside a browser page', async () => {
    expect((await renderWorkerSupport()).ok).toBe(false);
  });
});
