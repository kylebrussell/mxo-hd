/**
 * docs/PERF.md frame round 4: the props refresh works from a cached candidate grid and skips when nothing that decides
 * the set changed, and picks the same props as a scan of every static. SYNTHETIC statics, a stand-in GPU device.
 */
import { describe, expect, it } from 'vitest';
import { WorldProps, nearestWithin, dedupeByServerId } from '../src/world/props';

const g = globalThis as Record<string, unknown>;
g.GPUBufferUsage ??= { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 };
g.GPUTextureUsage ??= { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };
g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };

/** Anything you call or read on it gives another one (a do-nothing GPU device). */
const any = (): any => new Proxy(() => any(), { get: (_t, k) => (k === 'then' ? undefined : k === Symbol.toPrimitive ? () => 0 : any()), apply: () => any() });

function setup(n = 20000) {
  const statics: any[] = [];
  let id = 1;
  const add = (count: number, ox = 0) => {
    for (let i = 0; i < count; i++) {
      const x = ox + (i % 200) * 97 - 9700, z = Math.floor(i / 200) * 97 - 9700;
      statics.push({ key: 's' + id, mxoId: id, goid: i % 7 === 0 ? 2 : 1, pos: [x, 0, z], yaw: 0, quat: [0, 0, 0, 1], source: 'exterior', door: false });
      id++;
    }
  };
  add(n);
  const objects: any = { statics, views: new Map(), catalog: { look: async (goid: number) => (goid === 1 ? { model: 'bench', name: 'Bench' } : { model: null, name: 'none' }) }, onReset: new Set() };
  const store: any = { fs: { read: () => Promise.reject(new Error('no install in tests')) } };
  const props = new WorldProps(any(), 'bgra8unorm', store, objects, { periodMs: 1e9 });
  return { props, statics, add, objects };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const shownKeys = (p: WorldProps) => [...(p as any).shown.keys()].sort();

describe('props refresh (docs/PERF.md frame round 4)', () => {
  it('picks what a scan of every static picks, and skips when the eye and the inputs are unchanged', async () => {
    const { props, add, statics } = setup();
    props.refresh([0, 0, 0]); // starts the look loads
    await flush();
    const eye = [123, 0, -456];
    props.refresh(eye);
    // the same selection as the full scan
    const all = statics.filter((s) => s.goid === 1);
    const want = dedupeByServerId(nearestWithin(all, eye, props.radius, Infinity, Infinity).map((x) => x.item)).slice(0, props.maxDrawn).map((s) => s.key).sort();
    expect(shownKeys(props)).toEqual(want);
    const w0 = { ...props.work };
    props.refresh(eye); props.refresh([eye[0] + 30, 0, eye[2]]);
    expect(props.work.skipped).toBe(w0.skipped + 2);
    expect(props.work.rebuilds).toBe(w0.rebuilds);
    // moving on re-selects without rebuilding the candidates
    props.refresh([eye[0] + 2000, 0, eye[2]]);
    expect(props.work.refreshes).toBe(w0.refreshes + 1);
    expect(props.work.rebuilds).toBe(w0.rebuilds);
    // a new sector's statics rebuild them once
    add(400, 50000);
    props.refresh([eye[0] + 2000, 0, eye[2]]);
    expect(props.work.rebuilds).toBe(w0.rebuilds + 1);
    // a server view of a static takes it out of the set (the objects layer draws it)
    const first = (props as any).shown.values().next().value.o;
    (props as any).objects.views.set(99, { statik: first });
    props.refresh([eye[0] + 2000, 0, eye[2]]);
    expect(shownKeys(props)).not.toContain(first.key);
    props.dispose();
  });
});
