import { describe, expect, it } from 'vitest';
import { PoseArena } from '../src/render/skinned';

const g = globalThis as Record<string, unknown>;
g.GPUBufferUsage ??= { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 };

function device() {
  const writes: { buffer: number; offset: number; bytes: number; first: number }[] = [];
  let made = 0;
  const d = {
    limits: { minUniformBufferOffsetAlignment: 256, minStorageBufferOffsetAlignment: 256 },
    createBuffer: (desc: GPUBufferDescriptor) => ({ id: ++made, size: desc.size }),
    queue: {
      writeBuffer: (b: { id: number }, offset: number, data: ArrayBuffer, dataOffset: number, size: number) =>
        writes.push({ buffer: b.id, offset, bytes: size, first: new Float32Array(data, dataOffset, 1)[0] }),
    },
  };
  return { d: d as unknown as GPUDevice, writes, made: () => made };
}

describe('pose arena (docs/PERF.md frame round 3)', () => {
  it('aligns slots, reuses released ones and sends every write since the last flush in one writeBuffer', () => {
    const { d, writes } = device();
    const a = new PoseArena(d, 4096);
    expect(a.up(64)).toBe(256);
    const s1 = a.alloc(1024), s2 = a.alloc(1024);
    expect([s1, s2]).toEqual([0, 1024]);
    a.write(s1, [1, 2, 3, 4]);
    a.write(s2 + 256, new Float32Array([5, 6]));
    a.flush();
    expect(writes).toEqual([{ buffer: 1, offset: 0, bytes: 1024 + 256 + 8, first: 1 }]);
    a.flush(); // clean: nothing sent
    expect(writes.length).toBe(1);
    a.release(s1, 1024);
    expect(a.alloc(1024)).toBe(s1);
    expect(a.alloc(512)).toBe(2048); // a different size takes fresh space
    a.write(s2, [9]);
    a.flush();
    expect(writes[1]).toEqual({ buffer: 1, offset: s2, bytes: 4, first: 9 });
    expect(a.writes).toBe(2);
  });
  it('grows into a new buffer, keeping the data and bumping the version', () => {
    const { d, writes, made } = device();
    const a = new PoseArena(d, 1024);
    const s1 = a.alloc(1024);
    a.write(s1, [7]);
    a.flush();
    const v = a.version;
    const s2 = a.alloc(1024); // doesn't fit: grows
    expect(a.version).toBe(v + 1);
    expect(made()).toBe(2);
    expect(a.data.byteLength).toBeGreaterThanOrEqual(2048);
    expect(a.data[s1 / 4]).toBe(7); // kept
    a.write(s2, [8]);
    a.flush(); // the whole used range goes to the new buffer
    expect(writes.at(-1)).toEqual({ buffer: 2, offset: 0, bytes: 1024 + 4, first: 7 }); // the old data and the new write
  });
  it('destroys the retired buffer once submitted GPU work completes', async () => {
    const destroyed: number[] = [];
    let releaseWork!: () => void;
    let made = 0;
    const d = {
      limits: { minUniformBufferOffsetAlignment: 256, minStorageBufferOffsetAlignment: 256 },
      createBuffer: (desc: GPUBufferDescriptor) => { const id = ++made; return { id, size: desc.size, destroy: () => destroyed.push(id) }; },
      queue: {
        writeBuffer: () => {},
        onSubmittedWorkDone: () => new Promise<void>((r) => { releaseWork = r; }),
      },
    } as unknown as GPUDevice;
    const a = new PoseArena(d, 1024);
    a.alloc(1024);
    a.alloc(1024); // triggers grow -> schedules destroy of buffer 1 after onSubmittedWorkDone
    expect(destroyed).toEqual([]);
    releaseWork();
    await Promise.resolve();
    expect(destroyed).toEqual([1]);
  });
});
