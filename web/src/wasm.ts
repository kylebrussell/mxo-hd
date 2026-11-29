/** Thin JS wrapper over wasm/assembly/index.ts (compiled to public/wasm/mxo.wasm by `npm run asbuild`). */
interface Exports {
  memory: WebAssembly.Memory;
  bakeVertices(src: number, count: number, mat: number, dst: number): void;
  rebaseIndices(src: number, count: number, base: number, dst: number): void;
  decodeBC(format: number, src: number, width: number, height: number, dst: number): void;
}

const BASE = 64 * 1024; // first page: wasm statics + BC scratch palette

export class MxoWasm {
  private constructor(private x: Exports) {}

  static async load(bytes?: BufferSource): Promise<MxoWasm> {
    const src = bytes ?? (await (await fetch(new URL('/wasm/mxo.wasm', location.href))).arrayBuffer());
    const { instance } = await WebAssembly.instantiate(src, { env: { abort: () => { throw new Error('wasm abort'); } } });
    return new MxoWasm(instance.exports as unknown as Exports);
  }

  private ensure(bytes: number): void {
    const need = BASE + bytes;
    const have = this.x.memory.buffer.byteLength;
    if (need > have) this.x.memory.grow(Math.ceil((need - have) / 65536));
  }

  /**
   * Transform a batch of meshes into one vertex/index stream. `items` are (vertices, indices, 3x4 row-major matrix).
   * Returns interleaved f32 vertices (8 per vertex) and u32 indices.
   */
  bake(items: { vertices: Float32Array; indices: Uint16Array; matrix: Float32Array }[]): { vertices: Float32Array; indices: Uint32Array } {
    let nv = 0, ni = 0, maxv = 0, maxi = 0;
    for (const it of items) { nv += it.vertices.length / 8; ni += it.indices.length; maxv = Math.max(maxv, it.vertices.length); maxi = Math.max(maxi, it.indices.length); }
    // layout: [matrix 48][src verts][src idx (u16, padded)][dst verts][dst idx]
    const srcV = 64, srcI = srcV + maxv * 4, dstV = srcI + ((maxi * 2 + 7) & ~7), dstI = dstV + nv * 32;
    this.ensure(dstI + ni * 4);
    const mem = this.x.memory.buffer;
    const f32 = new Float32Array(mem), u16 = new Uint16Array(mem);
    let vo = 0, io = 0;
    for (const it of items) {
      f32.set(it.matrix, BASE / 4);
      f32.set(it.vertices, (BASE + srcV) / 4);
      u16.set(it.indices, (BASE + srcI) / 2);
      const count = it.vertices.length / 8;
      this.x.bakeVertices(BASE + srcV, count, BASE, BASE + dstV + vo * 32);
      this.x.rebaseIndices(BASE + srcI, it.indices.length, vo, BASE + dstI + io * 4);
      vo += count; io += it.indices.length;
    }
    return {
      vertices: new Float32Array(mem.slice(BASE + dstV, BASE + dstV + nv * 32)),
      indices: new Uint32Array(mem.slice(BASE + dstI, BASE + dstI + ni * 4)),
    };
  }

  /** Decode one BCn mip to RGBA8. format 1 = BC1, 2 = BC2, 3 = BC3. */
  decodeBC(format: 1 | 2 | 3, data: Uint8Array, width: number, height: number): Uint8Array {
    const out = width * height * 4;
    const src = (out + 15) & ~15;
    this.ensure(src + data.length);
    new Uint8Array(this.x.memory.buffer).set(data, BASE + src);
    this.x.decodeBC(format, BASE + src, width, height, BASE);
    return new Uint8Array(this.x.memory.buffer.slice(BASE, BASE + out));
  }
}

/** Pure-TS reference of bakeVertices, used by tests and for the WASM-vs-JS benchmark. */
export function bakeVerticesJS(src: Float32Array, m: Float32Array, dst: Float32Array, dstOffset: number): void {
  for (let i = 0; i < src.length; i += 8) {
    const x = src[i], y = src[i + 1], z = src[i + 2], nx = src[i + 3], ny = src[i + 4], nz = src[i + 5];
    const o = dstOffset + i;
    dst[o] = m[0] * x + m[1] * y + m[2] * z + m[3];
    dst[o + 1] = m[4] * x + m[5] * y + m[6] * z + m[7];
    dst[o + 2] = m[8] * x + m[9] * y + m[10] * z + m[11];
    dst[o + 3] = m[0] * nx + m[1] * ny + m[2] * nz;
    dst[o + 4] = m[4] * nx + m[5] * ny + m[6] * nz;
    dst[o + 5] = m[8] * nx + m[9] * ny + m[10] * nz;
    dst[o + 6] = src[i + 6];
    dst[o + 7] = src[i + 7];
  }
}
