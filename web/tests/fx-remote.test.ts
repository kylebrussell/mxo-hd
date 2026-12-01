import { describe, expect, it } from 'vitest';
import { FxRemote, applyFxOps, fxDone, type FxOp, type FxTarget } from '../src/render/fx-remote';
import { WorkerBackend } from '../src/render/worker-backend';
import { SettingsStore } from '../src/render/settings';
import type { FromWorker, ToWorker } from '../src/render/worker-protocol';

/** docs/RENDER-WORKER.md step 3c: combat FX played from the page, drawn in the worker. */
const tick = () => new Promise<void>((ok) => queueMicrotask(ok));
type V3 = [number, number, number];

function setup(failing: number[] = []) {
  const sent: FxOp[][] = [];
  const r = new FxRemote((ops) => sent.push(ops));
  // the worker's FxRenderer: effects with an anchor read it each frame; one id has nothing to play
  let next = 100;
  const alive = new Set<number>();
  const anchors = new Map<number, () => V3 | undefined>();
  const t: FxTarget = {
    fx: {
      play: (id, at) => { if (failing.includes(id)) return undefined; const h = ++next; alive.add(h); if (at.anchor) anchors.set(h, at.anchor); return h; },
      stop: (h) => { alive.delete(h); },
      preload: () => {},
      alive: (h) => alive.has(h),
    },
    playing: new Map(),
    failedId: (id) => failing.includes(id),
  };
  const pump = () => { for (const ops of sent.splice(0)) applyFxOps(t, ops); };
  return { r, sent, t, pump, alive, anchors };
}

describe('combat FX drawn in the render worker (page side)', () => {
  it('plays at a fixed spot or on an anchor the page evaluates each frame; the worker follows it', async () => {
    const { r, sent, t, pump, anchors } = setup();
    let owner: V3 = [10, 95, 20];
    const h1 = r.play(7, { position: [1, 2, 3], yaw: 0.5 });
    const h2 = r.play(8, { anchor: () => owner });
    expect([h1, h2]).toEqual([1, 2]);
    await tick();
    expect(sent[0].map((o) => o.o)).toEqual(['play', 'play']);
    expect(sent[0][1]).toMatchObject({ o: 'play', h: 2, id: 8, anchored: true, at: [10, 95, 20] });
    pump();
    const anchorOf = anchors.get(t.playing.get(2)!.wh!)!;
    expect(anchorOf()).toEqual([10, 95, 20]);
    // the fighter moves: the frame's update sends where it is now
    owner = [12, 95, 25];
    r.update(0.016);
    expect(sent[0]).toEqual([{ o: 'anchors', list: [2, 12, 95, 25] }]);
    pump();
    expect(anchorOf()).toEqual([12, 95, 25]);
    expect(r.anchored).toBe(1);
  });

  it('forgets what finished (and stops following it), and answers undefined for an id the worker could not load', async () => {
    const { r, sent, t, pump, alive } = setup([99]);
    const h = r.play(8, { anchor: () => [0, 0, 0] })!;
    const bad = r.play(99, { position: [0, 0, 0] });
    expect(bad).toBe(2); // not known yet on the page
    await tick(); pump();
    alive.clear(); // the effect ran its course in the worker
    const rep = fxDone(t);
    expect(rep).toEqual({ done: [h, 2], failed: [99] });
    r.report({ stats: { active: 0, sprites: 0, particles: 0, textures: 3, drawn: 0, failures: 1, framesDrawn: 12 }, ...rep });
    expect([r.anchored, r.stats.framesDrawn, r.stats.failures]).toEqual([0, 12, 1]);
    expect(r.play(99, { position: [0, 0, 0] })).toBeUndefined(); // now the page knows
    r.update(0.016);
    expect(sent.flat().some((o) => o.o === 'anchors')).toBe(false); // nothing left to follow
  });

  it('stop and dispose stop the worker\'s effects', async () => {
    const { r, sent, t, pump, alive } = setup();
    const a = r.play(1, { position: [0, 0, 0] })!;
    r.play(2, { position: [0, 0, 0] });
    await tick(); pump();
    r.stop(a);
    await tick(); pump();
    expect(alive.size).toBe(1);
    r.dispose();
    pump();
    expect([alive.size, t.playing.size]).toEqual([0, 0]);
    expect(sent.length).toBe(0);
  });

  it('WorkerBackend: fx() starts the layer in the worker; frames carry the nameplate anchors; reports reach FX and the occlusion answers', async () => {
    const sent: ToWorker[] = [];
    const port = { postMessage: (m: ToWorker) => { sent.push(m); }, onmessage: null as ((e: MessageEvent<FromWorker>) => void) | null, onerror: null };
    const b = WorkerBackend.attach(port as never, { maxPixels: 0, peek: () => [800, 600] }, new SettingsStore({ getItem: () => null, setItem: () => {} }));
    const fx = b.fx();
    expect(sent[0].type).toBe('fxInit');
    fx.play(3, { position: [1, 1, 1] });
    await tick();
    expect(sent[1]).toMatchObject({ type: 'fx', ops: [{ o: 'play', id: 3 }] });
    const parts = { objects: 0, streaming: 0, combat: 0, render: 0, occlusion: 0 };
    const cam = { pos: [0, 0, 0] as V3, yaw: 0, pitch: 0 };
    b.frame({ cam, now: 0, dt: 0.016, plates: () => [{ id: 40, pos: [5, 6, 7] }, { id: 41, pos: [8, 9, 10] }] }, parts);
    const frame = sent.find((m): m is Extract<ToWorker, { type: 'frame' }> => m.type === 'frame')!;
    expect(frame.plates).toEqual([40, 5, 6, 7, 41, 8, 9, 10]);
    b.occlude = () => false; // &plates=all: no anchors
    const report = {
      seq: 1, cpuMs: 1, renderCpuMs: 1, updateMs: 0, lastGpuMs: null, parts: {}, passes: null,
      chain: { renderWidth: 800, renderHeight: 600, outputWidth: 800, outputHeight: 600, scale: 1, gpuMs: null, passes: null, aa: 'off', sampleCount: 1 },
      sampleCount: 1, drawCalls: 0, triangles: 0, submittedAt: 0, sentAt: 0, fresh: true,
      fx: { stats: { active: 1, sprites: 4, particles: 0, textures: 1, drawn: 4, failures: 0, framesDrawn: 1 }, done: [], failed: [] },
      plates: { occluded: [41], last: { tested: 2, occluded: 1, at: 0, ms: 0.3 } },
    };
    port.onmessage!({ data: { type: 'frame', report } } as unknown as MessageEvent<FromWorker>);
    expect([fx.stats.framesDrawn, b.occlusion.occluded(40), b.occlusion.occluded(41), b.occlusion.last.tested]).toEqual([1, false, true, 2]);
    b.frame({ cam, now: 1, dt: 0.016, plates: () => [{ id: 40, pos: [5, 6, 7] }] }, parts);
    const frames = sent.filter((m): m is Extract<ToWorker, { type: 'frame' }> => m.type === 'frame');
    expect(frames.at(-1)!.plates).toBeUndefined();
  });
});
