/**
 * GPU and JS memory accounting for the world-change leak checks (docs/SESSION.md). WebGPU has no query for the memory
 * a device holds, so this wraps GPUDevice.createBuffer / createTexture and GPUBuffer / GPUTexture destroy, and counts
 * the bytes of every resource created and not yet destroyed, by whoever made it (world, characters, post chain…).
 * A resource dropped without destroy() stays counted until the page goes: for this client that is the leak to find.
 * Textures are counted at their full mip chain and sample count (block formats by their block size).
 *
 * The JS side is Chrome's performance.memory.usedJSHeapSize (approximate: the page can't force a collection).
 */

const BYTES: Record<string, number> = {
  r8unorm: 1, r8snorm: 1, r8uint: 1, r8sint: 1, rg8unorm: 2, r16float: 2, r16uint: 2, r16sint: 2, depth16unorm: 2,
  rgba8unorm: 4, 'rgba8unorm-srgb': 4, bgra8unorm: 4, 'bgra8unorm-srgb': 4, rgba8snorm: 4, rgba8uint: 4, rg16float: 4,
  r32float: 4, r32uint: 4, r32sint: 4, rgb10a2unorm: 4, rg11b10ufloat: 4, depth32float: 4, depth24plus: 4, 'depth24plus-stencil8': 4,
  rgba16float: 8, rg32float: 8, rgba16uint: 8, 'depth32float-stencil8': 8, rgba32float: 16, rgba32uint: 16,
};
/** Bytes per 4×4 block. */
const BLOCK: Record<string, number> = {
  'bc1-rgba-unorm': 8, 'bc1-rgba-unorm-srgb': 8, 'bc4-r-unorm': 8, 'bc2-rgba-unorm': 16, 'bc2-rgba-unorm-srgb': 16,
  'bc3-rgba-unorm': 16, 'bc3-rgba-unorm-srgb': 16, 'bc5-rg-unorm': 16, 'bc7-rgba-unorm': 16, 'bc7-rgba-unorm-srgb': 16,
};

export function textureBytes(d: { size: GPUExtent3D; format: GPUTextureFormat; mipLevelCount?: number; sampleCount?: number; dimension?: GPUTextureDimension }): number {
  const s: any = d.size;
  const seq = typeof s[Symbol.iterator] === 'function' ? Array.from(s as Iterable<number>) : null;
  const w0: number = seq ? seq[0] : s.width;
  const h0: number = seq ? (seq[1] ?? 1) : (s.height ?? 1);
  const layers: number = seq ? (seq[2] ?? 1) : (s.depthOrArrayLayers ?? 1);
  const mips = d.mipLevelCount ?? 1;
  let total = 0;
  for (let m = 0; m < mips; m++) {
    const w = Math.max(1, w0 >> m), h = Math.max(1, h0 >> m);
    const block = BLOCK[d.format];
    const level = block ? Math.ceil(w / 4) * Math.ceil(h / 4) * block : w * h * (BYTES[d.format] ?? 4);
    total += level * (d.dimension === '3d' ? Math.max(1, layers >> m) : layers);
  }
  return total * (d.sampleCount ?? 1);
}

export interface GpuMemory { buffers: number; bufferBytes: number; textures: number; textureBytes: number; targetBytes: number; created: number; destroyed: number }

const live = new WeakMap<object, { bytes: number; kind: 'buffer' | 'texture'; target?: boolean }>();
const stats: GpuMemory = { buffers: 0, bufferBytes: 0, textures: 0, textureBytes: 0, targetBytes: 0, created: 0, destroyed: 0 };
let installed = false;
/** While tracing: every resource created since startLeakTrace and not destroyed, with where it was made. */
let trace: Map<object, string> | null = null;

/** Starts recording where new GPU resources are made (for finding what a world change leaves behind). */
export function startLeakTrace() { trace = new Map(); }
/** What was made since startLeakTrace and is still alive, grouped by the creating call site. */
export function leakTrace(): { site: string; count: number; kind: string }[] {
  const by = new Map<string, number>();
  for (const s of trace?.values() ?? []) by.set(s, (by.get(s) ?? 0) + 1);
  return [...by].map(([site, count]) => ({ site, count, kind: site.split('|')[0] })).sort((a, b) => b.count - a.count);
}
const site = (kind: string) => kind + '|' + (new Error().stack ?? '').split(String.fromCharCode(10)).slice(3, 6).map((l) => l.trim().replace(/\(?https?:\/\/[^/]+/, '(').replace(/\?[^:)]*/, '')).join(' < ');

/** Wraps the WebGPU prototypes once (before the device makes anything). Safe to call more than once. */
export function trackGpuMemory(): boolean {
  if (installed || typeof GPUDevice === 'undefined') return installed;
  installed = true;
  const dev = GPUDevice.prototype as any;
  const createBuffer = dev.createBuffer, createTexture = dev.createTexture;
  dev.createBuffer = function (d: GPUBufferDescriptor) {
    const b = createBuffer.call(this, d);
    live.set(b, { bytes: d.size, kind: 'buffer' });
    trace?.set(b, site('buffer'));
    stats.buffers++; stats.bufferBytes += d.size; stats.created++;
    return b;
  };
  dev.createTexture = function (d: GPUTextureDescriptor) {
    const t = createTexture.call(this, d);
    const bytes = textureBytes(d);
    // Render targets (post chain, depth, shadow maps) are resized by dynamic resolution and window size: tracked apart so a
    // leak check can compare asset memory without counting a legitimate resize as growth.
    const target = (d.usage & GPUTextureUsage.RENDER_ATTACHMENT) !== 0;
    live.set(t, { bytes, kind: 'texture', target });
    trace?.set(t, site('texture'));
    stats.textures++; stats.textureBytes += bytes; if (target) stats.targetBytes += bytes; stats.created++;
    return t;
  };
  const wrapDestroy = (proto: any) => {
    const destroy = proto.destroy;
    proto.destroy = function () {
      const e = live.get(this);
      trace?.delete(this);
      if (e) {
        live.delete(this);
        if (e.kind === 'buffer') { stats.buffers--; stats.bufferBytes -= e.bytes; } else { stats.textures--; stats.textureBytes -= e.bytes; if (e.target) stats.targetBytes -= e.bytes; }
        stats.destroyed++;
      }
      return destroy.call(this);
    };
  };
  wrapDestroy(GPUBuffer.prototype);
  wrapDestroy(GPUTexture.prototype);
  return true;
}

export const MiB = (b: number) => +(b / 1048576).toFixed(2);

/** A snapshot: live GPU resources (counted by the wrappers) and the JS heap. */
export function memorySnapshot(label: string) {
  const heap = (performance as any).memory?.usedJSHeapSize as number | undefined;
  return {
    label, at: Math.round(performance.now()),
    gpu: { buffers: stats.buffers, bufferMiB: MiB(stats.bufferBytes), textures: stats.textures, textureMiB: MiB(stats.textureBytes), totalMiB: MiB(stats.bufferBytes + stats.textureBytes),
      targetMiB: MiB(stats.targetBytes), assetMiB: MiB(stats.bufferBytes + stats.textureBytes - stats.targetBytes) },
    jsHeapMiB: heap != null ? MiB(heap) : null,
  };
}
export type MemorySnapshot = ReturnType<typeof memorySnapshot>;
