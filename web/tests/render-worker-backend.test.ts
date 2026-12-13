import { describe, expect, it } from 'vitest';
import { WorkerBackend } from '../src/render/worker-backend';
import { SettingsStore } from '../src/render/settings';
import { cameraMatrices } from '../src/render/post/frame';
import type { FrameReport, FromWorker, ToWorker } from '../src/render/worker-protocol';

/** docs/RENDER-WORKER.md step 2: the page's side of the render worker, against a stand-in worker. */
function setup() {
  const sent: ToWorker[] = [];
  const port = { postMessage: (m: ToWorker) => { sent.push(m); }, onmessage: null as ((e: MessageEvent<FromWorker>) => void) | null, onerror: null as ((e: { message?: string }) => void) | null };
  let size: [number, number] = [1600, 900];
  const sizer = { maxPixels: 0, peek: () => size };
  const settings = new SettingsStore({ getItem: () => null, setItem: () => {} });
  const b = WorkerBackend.attach(port as never, sizer, settings);
  const receive = (m: FromWorker) => port.onmessage!({ data: m } as MessageEvent<FromWorker>);
  const report = (seq: number, extra: Partial<FrameReport> = {}): FrameReport => ({
    seq, cpuMs: 3, renderCpuMs: 2, updateMs: 1, lastGpuMs: 1.5, parts: { World: 1 }, passes: { scene: 0.5 },
    chain: { renderWidth: 1600, renderHeight: 900, outputWidth: 1600, outputHeight: 900, scale: 1, gpuMs: 1.5, passes: null, aa: 'taa', sampleCount: 1 },
    sampleCount: 1, drawCalls: 10, triangles: 100, submittedAt: 1000, sentAt: 990, fresh: true, ...extra,
  });
  return { b, sent, receive, report, setSize: (s: [number, number]) => { size = s; }, settings, port };
}
const cam = (x: number) => ({ pos: [x, 0, 0] as [number, number, number], yaw: 0.5, pitch: -0.1 });
const parts = () => ({ objects: 0, streaming: 0, combat: 0, render: 0, occlusion: 0 });

describe('render worker backend (page side)', () => {
  it("with 'raf' pacing every frame's camera goes at once (the worker draws the newest on its own clock)", () => {
    const { b, sent, receive, report } = setup();
    receive({ type: 'ready', supportsBC: true, adapter: { vendor: '', architecture: '', description: '', fallback: false }, pace: 'raf', latch: 4 });
    expect(b.pace).toBe('raf');
    b.frame({ cam: cam(1), now: 0, dt: 0.016 }, parts());
    b.frame({ cam: cam(2), now: 1, dt: 0.016 }, parts());
    b.frame({ cam: cam(3), now: 2, dt: 0.016 }, parts());
    const frames = sent.filter((m): m is Extract<ToWorker, { type: 'frame' }> => m.type === 'frame');
    expect(frames.map((f) => f.cam.pos[0])).toEqual([1, 2, 3]); // no gate, no waiting for a report
    receive({ type: 'frame', report: report(3, { fresh: false }) });
    b.frame({ cam: cam(4), now: 3, dt: 0.016 }, parts());
    expect(sent.filter((m) => m.type === 'frame').length).toBe(4);
  });


  it('sends the size once, then one frame at a time: the newest waiting frame replaces an older one', () => {
    const { b, sent, receive, report } = setup();
    b.frame({ cam: cam(1), now: 0, dt: 0.016 }, parts());
    expect(sent.map((m) => m.type)).toEqual(['size', 'frame']);
    b.frame({ cam: cam(2), now: 1, dt: 0.016 }, parts());
    b.frame({ cam: cam(3), now: 2, dt: 0.016 }, parts());
    expect(sent.filter((m) => m.type === 'frame').length).toBe(1); // the worker hasn't finished the first
    receive({ type: 'frame', report: report(1) });
    const frames = sent.filter((m): m is Extract<ToWorker, { type: 'frame' }> => m.type === 'frame');
    expect(frames.length).toBe(2);
    expect(frames[1].cam.pos[0]).toBe(3); // the newest camera, not the one in between
    expect([b.lastGpuMs, b.lastParts, b.passes, b.lastRenderCpuMs]).toEqual([1.5, { World: 1 }, { scene: 0.5 }, 3]);
    receive({ type: 'frame', report: report(3) });
    b.frame({ cam: cam(4), now: 3, dt: 0.016 }, parts());
    expect(sent.filter((m) => m.type === 'frame').length).toBe(3); // idle worker: sent at once
  });
  it('computes the view-projection the worker renders with, on the page', () => {
    const { b, settings } = setup();
    b.frame({ cam: cam(5), now: 0, dt: 0 }, parts());
    expect(Array.from(b.viewProj()!)).toEqual(Array.from(cameraMatrices(cam(5), 1600, 900, settings.settings.fovDeg, 10).viewProj));
  });
  it('re-sends the size when the canvas changes, and the settings when they change', () => {
    const { b, sent, receive, report, setSize, settings } = setup();
    b.frame({ cam: cam(0), now: 0, dt: 0 }, parts()); receive({ type: 'frame', report: report(1) });
    b.frame({ cam: cam(0), now: 0, dt: 0 }, parts());
    expect(sent.filter((m) => m.type === 'size').length).toBe(1);
    setSize([1280, 720]); receive({ type: 'frame', report: report(2) });
    b.frame({ cam: cam(0), now: 0, dt: 0 }, parts());
    expect(sent.filter((m) => m.type === 'size').map((m) => (m as { size: number[] }).size)).toEqual([[1600, 900], [1280, 720]]);
    settings.set({ fovDeg: 70 }, false);
    expect(sent.at(-1)).toMatchObject({ type: 'settings', settings: { fovDeg: 70 } });
  });
  it('a world in the worker: opened, waited for, its flags and stats, disposed once', async () => {
    const { b, sent, receive, report } = setup();
    const wp = b.openWorld({ metr: 'x.metr', env: 'e' });
    const open = sent.at(-1) as Extract<ToWorker, { type: 'openWorld' }>;
    expect(open.world.metr).toBe('x.metr');
    receive({ type: 'worldOpened', id: open.id });
    const w = await wp;
    w.useBundles = false;
    expect(sent.at(-1)).toEqual({ type: 'worldFlags', id: open.id, useBundles: false });
    const rp = w.ready([1, 2, 3], 5000, 1500);
    const rq = sent.at(-1) as Extract<ToWorker, { type: 'ready' }>;
    expect(rq).toMatchObject({ type: 'ready', id: open.id, pos: [1, 2, 3], timeoutMs: 5000, radius: 1500 });
    receive({ type: 'readyDone', rid: rq.rid, ok: true, readyTrace: { shown: 12 } });
    expect(await rp).toBe(true);
    expect(w.readyTrace).toEqual({ shown: 12 });
    b.frame({ cam: cam(0), now: 0, dt: 0 }, parts());
    receive({ type: 'frame', report: report(1, { world: { id: open.id, stats: { ...w.stats(), triangles: 42, pending: 0 }, readyTrace: null, night: true } }) });
    expect([w.stats().triangles, w.sky.night]).toEqual([42, true]);
    w.dispose(); w.dispose();
    expect(sent.filter((m) => m.type === 'disposeWorld').length).toBe(1);
  });
  it('a world the worker could not open rejects', async () => {
    const { b, sent, receive } = setup();
    const wp = b.openWorld({ metr: 'bad.metr' });
    receive({ type: 'worldFailed', id: (sent.at(-1) as { id: number }).id, error: 'no such file' });
    await expect(wp).rejects.toThrow('no such file');
  });

  const deviceReady = (): FromWorker => ({ type: 'ready', supportsBC: true, adapter: { vendor: '', architecture: '', description: '', fallback: false }, pace: 'message', latch: 0 });

  /** idle, a world's ready, and avatars settled — all waiting on the worker. */
  async function waiting() {
    const s = setup();
    s.receive(deviceReady());
    const wp = s.b.openWorld({ metr: 'x.metr' });
    s.receive({ type: 'worldOpened', id: (s.sent.at(-1) as { id: number }).id });
    const w = await wp;
    return { ...s, idleP: s.b.idle(), readyP: w.ready([1, 2, 3]), settledP: s.b.avatars({} as never).settled() };
  }

  it('a worker crash rejects idle, ready and avatars still waiting, and a later idle', async () => {
    const { port, b, idleP, readyP, settledP } = await waiting();
    port.onerror!({ message: 'boom' });
    await Promise.all([
      expect(idleP).rejects.toThrow('render worker failed: boom'),
      expect(readyP).rejects.toThrow('render worker failed: boom'),
      expect(settledP).rejects.toThrow('render worker failed: boom'),
    ]);
    await expect(b.idle()).rejects.toThrow('render worker failed: boom');
  });

  it('a fatal error rejects idle, ready and avatars still waiting, and a later idle', async () => {
    const { b, receive, idleP, readyP, settledP } = await waiting();
    receive({ type: 'error', error: 'WebGPU device lost: gone', fatal: true });
    await Promise.all([
      expect(idleP).rejects.toThrow('WebGPU device lost: gone'),
      expect(readyP).rejects.toThrow('WebGPU device lost: gone'),
      expect(settledP).rejects.toThrow('WebGPU device lost: gone'),
    ]);
    await expect(b.idle()).rejects.toThrow('WebGPU device lost: gone');
  });

  it('a non-fatal error leaves a pending idle waiting', async () => {
    const { b, sent, receive } = setup();
    const idleP = b.idle();
    let state = 'pending';
    const done = idleP.then(() => { state = 'resolved'; }, () => { state = 'rejected'; });
    receive({ type: 'error', error: 'frame: nope', fatal: false });
    await Promise.resolve();
    expect(state).toBe('pending');
    receive({ type: 'idleDone', rid: (sent.find((m) => m.type === 'idle') as { rid: number }).rid });
    await done;
    expect(state).toBe('resolved');
  });
});
