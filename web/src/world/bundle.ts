/**
 * A sector "bundle": GPU-ready geometry for one layer of one sector, built off the main thread (src/workers) and
 * uploaded as-is. Everything is in typed arrays so it can be transferred between threads without copies and stored
 * in the local OPFS cache (src/cache/opfs.ts) with encodeBundle / decodeBundle.
 *
 * Layers:
 *   'ext'  exterior prefabs (+ props) at a detail tier (0 = LOD0 + all props, 1 = mid LOD + large props, 2 = last LOD)
 *   'int'  interior prefabs (.iprf placed by .sidi), lightmapped vertices
 *   'slod' the far-LOD sector silhouette (.slod), untextured
 */
import type { BlendClass, Cull } from '../formats/rsa';

export type Layer = 'ext' | 'int' | 'slod';

/** Vertex layouts. 0: f32 pos[3], normal[3], uv[2] (32 bytes). 1: + f32 lightmap uv[2] (40 bytes). */
export const LAYOUT_PNT = 0;
export const LAYOUT_PNTL = 1;
export const LAYOUT_FLOATS = [8, 10] as const;

/** The parts of a .rsa render style the uber-shader uses (see src/render/renderer.ts). */
export interface StyleDesc {
  blend: BlendClass;
  /** D3DBLEND factors, 0 = use the blend class default. */
  src: number;
  dst: number;
  cull: Cull;
  depthWrite: boolean;
  depthTest: boolean;
  alphaTest: boolean;
  /** 0..1 */
  alphaRef: number;
  /** Sample `env` with a reflection texgen and add it masked by (1 - base alpha). */
  env: boolean;
  /** Unlit: texture only (fullbright styles, selectArg stage 0). */
  fullbright: boolean;
  /** Untextured flat colour (slod silhouettes). */
  flat?: boolean;
  /**
   * [lod] A glow-stage material (material.ts `glow`: the texture shows unlit where its alpha says so; the world shader
   * draws it lit). Only the far atlas uses it: the alpha becomes the window-glow mask.
   */
  glow?: boolean;
  /** [lod] The far-LOD silhouette style: atlas albedo lit, varied per building block, storey bands on walls. */
  far?: boolean;
  /** [lod] ... plus a window pattern where the atlas alpha (the window-glow mask) says, added unlit. */
  farGlow?: boolean;
  /**
   * [world8] A prop shadow decal (lighting.ts parseSidShadows): the shadow colour blended by the texture's alpha onto
   * the ground, depth-biased, no depth write; drawn right after the opaque geometry when settings.shadowDecals.
   */
  decal?: boolean;
  /**
   * [world8] The interior bump-env style (rs_interior_bumpenvmap_base): the env texture, looked up with a reflection
   * texgen perturbed by the bump map's du/dv, added masked by the base alpha (settings.bumpMaps).
   */
  bumpEnv?: boolean;
}

export interface BundleBatch {
  layout: number;
  /** Base texture rid (0 = none). */
  texture: number;
  /** Env-map texture rid (0 = none). */
  env: number;
  /** [world8] Bump (du/dv) texture rid for bumpEnv styles (0 = none; absent in older cached bundles). */
  bump?: number;
  /** Lightmap key ("iprfRid:room" in hex/decimal), '' = none. */
  lightmap: string;
  /** Index into SectorBundle.styles. */
  style: number;
  firstIndex: number;
  indexCount: number;
  baseVertex: number;
  min: [number, number, number];
  max: [number, number, number];
}

export interface BundleStats {
  triangles: number;
  vertices: number;
  prefabs: number;
  props: number;
  interiors: number;
  missing: number;
  buildMs: number;
  bytesRead: number;
  /** Served from the local cache. */
  cached?: boolean;
  /**
   * Interiors: which of the sector's placements it holds (interiorPicks). docs/PERF.md frame round 12: two interior
   * bundles of a sector with the same picks are the same geometry, so a new camera cell needn't upload it again.
   */
  picks?: string;
  /** docs/PERF.md frame round 18: 64-bit content fingerprint of an exterior bundle (computed off-thread). */
  hash?: string;
}

export interface SectorBundle {
  sector: number;
  layer: Layer;
  tier: number;
  /** Layout 0 vertices (8 floats each) and their indices. */
  vertices: Float32Array;
  indices: Uint32Array;
  /** Layout 1 vertices (10 floats each) and their indices. */
  lmVertices: Float32Array;
  lmIndices: Uint32Array;
  batches: BundleBatch[];
  styles: StyleDesc[];
  min: [number, number, number];
  max: [number, number, number];
  stats: BundleStats;
}

export function bundleTransfer(b: SectorBundle): ArrayBuffer[] {
  const out = new Set<ArrayBuffer>();
  for (const a of [b.vertices, b.indices, b.lmVertices, b.lmIndices]) if (a.byteLength) out.add(a.buffer as ArrayBuffer);
  return [...out];
}

export function bundleBytes(b: SectorBundle): number {
  return b.vertices.byteLength + b.indices.byteLength + b.lmVertices.byteLength + b.lmIndices.byteLength;
}

/**
 * docs/PERF.md frame round 18: fast deterministic 64-bit (two 32-bit FNV-1a lanes) content fingerprint over a bundle's
 * geometry, batches, and styles. Computed on the asset worker so the main thread checks equality in O(1).
 */
export function bundleContentHash(b: SectorBundle): string {
  let h1 = 0x811c9dc5, h2 = 0x9e3779b9;
  const mix = (v: number) => {
    const x = v | 0;
    h1 ^= x; h1 = Math.imul(h1, 0x01000193);
    h2 ^= (x + 0x9e3779b9) | 0; h2 = Math.imul(h2, 0x85ebca6b);
  };
  const mixStr = (str: string) => {
    mix(str.length);
    for (let i = 0; i < str.length; i++) mix(str.charCodeAt(i));
  };
  mix(b.batches.length);
  mix(b.styles.length);
  for (let i = 0; i < b.styles.length; i++) {
    const st = b.styles[i];
    mixStr(st.blend);
    mix(st.src); mix(st.dst); mixStr(st.cull);
    mix((st.depthWrite ? 1 : 0) | (st.depthTest ? 2 : 0) | (st.alphaTest ? 4 : 0) | (st.env ? 8 : 0)
      | (st.fullbright ? 16 : 0) | (st.flat ? 32 : 0) | (st.glow ? 64 : 0) | (st.far ? 128 : 0)
      | (st.farGlow ? 256 : 0) | (st.decal ? 512 : 0) | (st.bumpEnv ? 1024 : 0));
    mix(Math.round(st.alphaRef * 10000));
  }
  for (let i = 0; i < b.batches.length; i++) {
    const x = b.batches[i];
    mix(x.layout); mix(x.texture); mix(x.env); mix(x.bump ?? 0); mix(x.style);
    mix(x.firstIndex); mix(x.indexCount); mix(x.baseVertex);
    if (x.lightmap) mixStr(x.lightmap);
  }
  for (const a of [b.vertices, b.indices, b.lmVertices, b.lmIndices]) {
    mix(a.byteLength);
    if (a.byteLength >= 4) {
      const u = new Uint32Array(a.buffer, a.byteOffset, a.byteLength >>> 2);
      for (let i = 0; i < u.length; i++) {
        const w = u[i];
        h1 ^= w; h1 = Math.imul(h1, 0x01000193);
        h2 ^= w ^ (i * 0x45d9f3b); h2 = Math.imul(h2, 0x85ebca6b);
      }
    }
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

// ---------------------------------------------------------------- serialisation (local cache)

const MAGIC = 0x4c444e42; // 'BNDL'

/** [u32 magic][u32 json bytes][json][pad to 4][vertices][indices][lmVertices][lmIndices] */
export function encodeBundle(b: SectorBundle): Uint8Array {
  const head = {
    sector: b.sector, layer: b.layer, tier: b.tier, batches: b.batches, styles: b.styles, min: b.min, max: b.max, stats: b.stats,
    n: [b.vertices.length, b.indices.length, b.lmVertices.length, b.lmIndices.length],
  };
  const json = new TextEncoder().encode(JSON.stringify(head));
  const jsonPad = (json.length + 3) & ~3;
  const total = 8 + jsonPad + bundleBytes(b);
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, MAGIC, true);
  dv.setUint32(4, json.length, true);
  out.set(json, 8);
  let p = 8 + jsonPad;
  for (const a of [b.vertices, b.indices, b.lmVertices, b.lmIndices]) {
    out.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), p);
    p += a.byteLength;
  }
  return out;
}

export function decodeBundle(bytes: Uint8Array): SectorBundle {
  // Copy into a fresh, aligned buffer so the typed arrays below can view it directly.
  const buf = bytes.byteOffset % 4 === 0 ? bytes : bytes.slice();
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (buf.byteLength < 8 || dv.getUint32(0, true) !== MAGIC) throw new Error('bundle: bad magic');
  const jl = dv.getUint32(4, true);
  if (8 + jl > buf.byteLength) throw new Error('bundle: truncated header');
  const head = JSON.parse(new TextDecoder().decode(buf.subarray(8, 8 + jl)));
  const [nv, ni, nlv, nli] = head.n as number[];
  let p = buf.byteOffset + 8 + ((jl + 3) & ~3);
  if (p - buf.byteOffset + (nv + ni + nlv + nli) * 4 !== buf.byteLength) throw new Error('bundle: size mismatch');
  const take = <T>(C: new (b: ArrayBufferLike, o: number, n: number) => T, n: number): T => { const a = new C(buf.buffer, p, n); p += n * 4; return a; };
  return {
    sector: head.sector, layer: head.layer, tier: head.tier, batches: head.batches, styles: head.styles,
    min: head.min, max: head.max, stats: head.stats,
    vertices: take(Float32Array, nv), indices: take(Uint32Array, ni),
    lmVertices: take(Float32Array, nlv), lmIndices: take(Uint32Array, nli),
  };
}

/** Decoded texture, ready for queue.writeTexture: one entry per mip. */
export interface DecodedTexture {
  key: number | string;
  format: GPUTextureFormat;
  width: number;
  height: number;
  mips: { data: Uint8Array; bytesPerRow: number; rowsPerImage: number; width: number; height: number }[];
  bytes: number;
}

export function textureTransfer(t: DecodedTexture): ArrayBuffer[] {
  const s = new Set<ArrayBuffer>();
  for (const m of t.mips) s.add(m.data.buffer as ArrayBuffer);
  return [...s];
}

const TEX_MAGIC = 0x58455454; // 'TTEX'

/** [u32 magic][u32 json bytes][json][pad 4][mip data...] � for the local cache. */
export function encodeTexture(t: DecodedTexture): Uint8Array {
  const head = { key: t.key, format: t.format, width: t.width, height: t.height, bytes: t.bytes,
    mips: t.mips.map((m) => ({ n: m.data.byteLength, bytesPerRow: m.bytesPerRow, rowsPerImage: m.rowsPerImage, width: m.width, height: m.height })) };
  const json = new TextEncoder().encode(JSON.stringify(head));
  const jp = (json.length + 3) & ~3;
  let total = 8 + jp;
  for (const m of t.mips) total += (m.data.byteLength + 3) & ~3;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, TEX_MAGIC, true); dv.setUint32(4, json.length, true);
  out.set(json, 8);
  let p = 8 + jp;
  for (const m of t.mips) { out.set(m.data, p); p += (m.data.byteLength + 3) & ~3; }
  return out;
}

export function decodeTextureBlob(bytes: Uint8Array): DecodedTexture {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 8 || dv.getUint32(0, true) !== TEX_MAGIC) throw new Error('texture blob: bad magic');
  const jl = dv.getUint32(4, true);
  const head = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + jl)));
  let p = 8 + ((jl + 3) & ~3);
  const mips = (head.mips as { n: number; bytesPerRow: number; rowsPerImage: number; width: number; height: number }[]).map((m) => {
    if (p + m.n > bytes.byteLength) throw new Error('texture blob: truncated');
    const data = bytes.subarray(p, p + m.n);
    p += (m.n + 3) & ~3;
    return { data, bytesPerRow: m.bytesPerRow, rowsPerImage: m.rowsPerImage, width: m.width, height: m.height };
  });
  return { key: head.key, format: head.format, width: head.width, height: head.height, bytes: head.bytes, mips };
}
