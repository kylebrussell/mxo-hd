import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CharacterPreview,
  PORTRAIT_FPS,
  PORTRAIT_WIDGET,
  STATUS_PREVIEW_WIDGET,
  mutationAddsPreviewWidget,
  previewNextWaitMs,
} from '../src/game/character-preview';

function stubEl(opts: {
  name?: string;
  cls?: string[];
  connected?: boolean;
  visible?: boolean;
  w?: number;
  h?: number;
  childCount?: number;
  queryHit?: boolean;
} = {}) {
  const cls = new Set(opts.cls ?? []);
  const el: any = {
    nodeType: 1,
    dataset: opts.name ? { name: opts.name } : {},
    classList: { contains: (c: string) => cls.has(c) },
    isConnected: opts.connected ?? true,
    childElementCount: opts.childCount ?? 0,
    style: { position: 'relative' },
    getClientRects: () => (opts.visible === false ? [] : [{}]),
    getBoundingClientRect: () => ({ width: opts.w ?? 37, height: opts.h ?? 36 }),
    checkVisibility: () => opts.visible !== false,
    querySelector: () => (opts.queryHit ? {} : null),
    prepend: () => {},
  };
  return el;
}

describe('CharacterPreview cached widget discovery & cadence scheduling (PERF.md round 19)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('previewNextWaitMs sleeps for <= 30 fps cadences and uses RAF for >= 50 fps or overdue ticks', () => {
    expect(previewNextWaitMs(PORTRAIT_FPS, 0.4)).toBe(100);
    expect(previewNextWaitMs(PORTRAIT_FPS, 2.5)).toBe(98);
    expect(previewNextWaitMs(30, 0.5)).toBe(33);
    expect(previewNextWaitMs(60, 0.5)).toBe(0);
    expect(previewNextWaitMs(PORTRAIT_FPS, 85)).toBe(0);
    expect(previewNextWaitMs(PORTRAIT_FPS, 120)).toBe(0);
  });

  it('mutationAddsPreviewWidget ignores preview canvases and unrelated nodes, detects mounted preview widgets', () => {
    const ownCanvas = stubEl({ cls: ['mxo-char-preview'] });
    const chatLine = stubEl({ childCount: 2, queryHit: false });
    const textNode = { nodeType: 3 } as unknown as Node;
    expect(mutationAddsPreviewWidget([{ addedNodes: [ownCanvas, chatLine, textNode] }])).toBe(false);

    const directPortrait = stubEl({ name: PORTRAIT_WIDGET });
    expect(mutationAddsPreviewWidget([{ addedNodes: [directPortrait] }])).toBe(true);

    const windowSubtree = stubEl({ childCount: 4, queryHit: true });
    expect(mutationAddsPreviewWidget([{ addedNodes: [windowSubtree] }])).toBe(true);
  });

  it('caches DOM lookups with MutationObserver, wakes at portrait cadence instead of 60 Hz, and disconnects on dispose', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });

    // Minimal WebGPU + DOM environment for CharacterPreview constructor and tick loop
    (globalThis as any).GPUBufferUsage ??= { UNIFORM: 0x40, COPY_DST: 0x08, VERTEX: 0x20, INDEX: 0x10, STORAGE: 0x80 };
    (globalThis as any).GPUTextureUsage ??= { TEXTURE_BINDING: 0x04, COPY_DST: 0x02, RENDER_ATTACHMENT: 0x10, COPY_SRC: 0x01 };
    (globalThis as any).GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };

    const origNav = globalThis.navigator;
    const origDoc = (globalThis as any).document;
    const origMO = (globalThis as any).MutationObserver;
    const origRAF = (globalThis as any).requestAnimationFrame;
    const origCAF = (globalThis as any).cancelAnimationFrame;

    const moRef: { cb: ((records: any[]) => void) | null } = { cb: null };
    let moDisconnected = false;
    class FakeMO {
      constructor(cb: (records: any[]) => void) { moRef.cb = cb; }
      observe() {}
      disconnect() { moDisconnected = true; }
    }

    const fakeTex = { createView: () => ({}), destroy: () => {}, width: 37, height: 36 };
    const fakeDevice: any = {
      features: new Set<string>(),
      createBuffer: () => ({ destroy: () => {}, size: 256 }),
      createTexture: () => fakeTex,
      createSampler: () => ({}),
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
      createBindGroup: () => ({}),
      createCommandEncoder: () => ({
        beginRenderPass: () => ({ setViewport: () => {}, end: () => {} }),
        finish: () => ({}),
      }),
      queue: { writeBuffer: () => {}, writeTexture: () => {}, submit: () => {} },
    };

    const portrait = stubEl({ name: PORTRAIT_WIDGET, visible: true, w: 37, h: 36 });
    const status = stubEl({ name: STATUS_PREVIEW_WIDGET, visible: false, w: 192, h: 258 });
    const domList = [portrait, status];
    let qsaCalls = 0;
    const root: any = {
      nodeType: 1,
      querySelectorAll: (sel: string) => {
        qsaCalls++;
        return domList.filter((e) => sel.includes(e.dataset.name));
      },
    };

    const fakeCanvas = {
      className: '',
      style: {},
      width: 0,
      height: 0,
      remove: () => {},
      getContext: () => ({ configure: () => {}, getCurrentTexture: () => fakeTex }),
    };

    let rafId = 1;
    const rafTimers = new Map<number, ReturnType<typeof setTimeout>>();

    try {
      Object.defineProperty(globalThis, 'navigator', { value: { gpu: { getPreferredCanvasFormat: () => 'bgra8unorm' } }, configurable: true });
      (globalThis as any).document = { createElement: () => ({ ...fakeCanvas }) };
      (globalThis as any).getComputedStyle = () => ({ position: 'relative' });
      (globalThis as any).MutationObserver = FakeMO;
      (globalThis as any).requestAnimationFrame = (cb: (t: number) => void) => {
        const id = rafId++;
        rafTimers.set(id, setTimeout(() => { rafTimers.delete(id); cb(performance.now()); }, 16));
        return id;
      };
      (globalThis as any).cancelAnimationFrame = (id: number) => {
        const t = rafTimers.get(id);
        if (t) { clearTimeout(t); rafTimers.delete(id); }
      };

      const preview = new CharacterPreview(fakeDevice, { model: () => undefined, root, fastPoll: true });
      // Advance 1 second with only the portrait visible (10 FPS)
      vi.advanceTimersByTime(1050);

      // One initial DOM scan, ~10-11 ticks (not ~60 RAF ticks and ~180 scans)
      expect(qsaCalls).toBe(1);
      expect(preview.stats.scans).toBe(1);
      expect(preview.stats.ticks).toBeGreaterThanOrEqual(9);
      expect(preview.stats.ticks).toBeLessThanOrEqual(13);
      expect(preview.stats.frames).toBeGreaterThanOrEqual(9);

      // Opening Status switches cadence to 30 FPS without requiring any extra DOM scan
      status.getClientRects = () => [{}];
      status.checkVisibility = () => true;
      const ticksBeforeStatus = preview.stats.ticks;
      vi.advanceTimersByTime(500);
      expect(qsaCalls).toBe(1);
      expect(preview.stats.ticks - ticksBeforeStatus).toBeGreaterThanOrEqual(12);

      // Irrelevant DOM mutation does not invalidate cache
      moRef.cb?.([{ addedNodes: [stubEl({ childCount: 1, queryHit: false })] }]);
      vi.advanceTimersByTime(100);
      expect(qsaCalls).toBe(1);

      // Relevant DOM mutation triggers a single fresh scan on the next tick
      moRef.cb?.([{ addedNodes: [stubEl({ name: STATUS_PREVIEW_WIDGET })] }]);
      vi.advanceTimersByTime(100);
      expect(qsaCalls).toBe(2);

      // Detaching a cached element (removed from DOM) triggers a single fresh scan
      status.isConnected = false;
      domList.pop();
      vi.advanceTimersByTime(100);
      expect(qsaCalls).toBe(3);

      preview.dispose();
      expect(moDisconnected).toBe(true);
    } finally {
      Object.defineProperty(globalThis, 'navigator', { value: origNav, configurable: true });
      (globalThis as any).document = origDoc;
      (globalThis as any).MutationObserver = origMO;
      (globalThis as any).requestAnimationFrame = origRAF;
      (globalThis as any).cancelAnimationFrame = origCAF;
    }
  });
});
