/**
 * Builds one sector layer into a GPU-ready SectorBundle. Pure (no DOM, no GPU): runs in the asset workers
 * (src/workers/asset-worker.ts), in tests, and in Node tools. The main thread only uploads the result.
 *
 * Placement is the client's (see docs/FORMATS.md): prefab and interior vertices are quarter-turned, offset by the
 * pivot and the sector corner (min.x, 0, min.z); props use their quaternion pose under the parent.
 */
import { ByteLru, cachedBy } from './byte-lru';
import type { AssetStore } from '../assets';
import { Material } from '../formats/mla';
import { Eprf, Prop, StaticMesh, parseEprf, parseProp } from '../formats/mesh';
import type { SectorInfo } from '../formats/metr';
import { PrefabInstance, PropInstance, Vec3, parseSid } from '../formats/sid';
import { parseInteriorInstances, interiorMatrix, interiorToken, InteriorInstance } from '../formats/sidi';
import { Iprf, parseIprf } from '../formats/iprf';
import { parseSlod } from '../formats/slod';
import { DEFAULT_RENDER_STYLE, RenderStyle, parseRsa } from '../formats/rsa';
import { materialFromRenderStyle, styleFromMaterial } from '../render/material';
import { parseSidShadows } from '../formats/lighting';
import type { MxoWasm } from '../wasm';
import { BundleBatch, LAYOUT_PNT, LAYOUT_PNTL, Layer, SectorBundle, StyleDesc } from './bundle';
import { Mat34, mul34, prefabMatrix, quarterTurnMatrix, quatMatrix } from './district';

/** What a detail tier of the exterior layer contains. */
export interface TierParams {
  /** Prefab LOD selection: the most detailed LOD whose switch distance <= this (Infinity = the last LOD). */
  lodDistance: number;
  /** Props whose record box diagonal is at least this (world units); Infinity = no props. */
  propMinSize: number;
}

/** Defaults: tier 0 = LOD0 + all props, 1 = LOD for 6000 units + props >= 600, 2 = last LOD, no props. */
export const DEFAULT_TIERS: TierParams[] = [
  { lodDistance: 0, propMinSize: 0 },
  { lodDistance: 6000, propMinSize: 600 },
  { lodDistance: Infinity, propMinSize: Infinity },
];

/** The exterior tiers a quality asks for (tier 1's prefab LOD switch follows its near distance). */
export function tierParams(q: { near: number; lodBias: number }): TierParams[] {
  return DEFAULT_TIERS.map((t, i) => (i === 1 ? { ...t, lodDistance: Math.round(q.near * q.lodBias) } : t));
}

/** Small LRU over parsed assets (prefabs and props are shared across many sectors). */
export class Lru<K, V> {
  private m = new Map<K, V>();
  constructor(private cap: number) {}
  get(k: K): V | undefined {
    const v = this.m.get(k);
    if (v !== undefined) { this.m.delete(k); this.m.set(k, v); }
    return v;
  }
  has(k: K): boolean { return this.m.has(k); }
  set(k: K, v: V): void {
    this.m.delete(k); this.m.set(k, v);
    while (this.m.size > this.cap) this.m.delete(this.m.keys().next().value as K);
  }
  get size(): number { return this.m.size; }
}

export interface BuildContext {
  store: AssetStore;
  wasm: MxoWasm | null;
  materials: Map<string, Material>;
  eprfs: ByteLru<number, Promise<Eprf | null>>;
  props: ByteLru<number, Promise<Prop | null>>;
  iprfs: ByteLru<number, Promise<Iprf | null>>;
  sidis: ByteLru<number, Promise<InteriorInstance[] | null>>;
  styles: Map<number, StyleDesc>;
}

/**
 * docs/PERF.md frame round 27: what each build context (every asset worker has one) may hold of parsed prefabs, props,
 * interiors and sector interior lists, in bytes (estimateBytes). They are reused across the sectors one worker builds;
 * the built bundles go to the derived cache, so a re-parse costs only on a rebuild in the same stretch.
 */
export const BUILD_CACHE_BUDGETS = { eprfs: 4 << 20, props: 4 << 20, iprfs: 3 << 20, sidis: 3 << 20 } as const;
/** Interiors' nav polygons kept by an asset worker that packs sector nav (handler.ts). */
export const NAV_INTERIORS_BUDGET = 2 << 20;
/** The count caps before round 27 (`&workercache=count`, the A/B). */
export const BUILD_CACHE_COUNTS = { eprfs: 600, props: 1200, iprfs: 160, sidis: 128 } as const;
let cacheByCount = false;
export function setBuildCacheByCount(on: boolean): void { cacheByCount = on; }
export function buildCacheByCount(): boolean { return cacheByCount; }

const buildCache = <V>(k: keyof typeof BUILD_CACHE_BUDGETS) =>
  cacheByCount ? new ByteLru<number, V>(Infinity, BUILD_CACHE_COUNTS[k]) : new ByteLru<number, V>(BUILD_CACHE_BUDGETS[k]);

export function createBuildContext(store: AssetStore, materials: Map<string, Material>, wasm: MxoWasm | null): BuildContext {
  return { store, wasm, materials, eprfs: buildCache('eprfs'), props: buildCache('props'), iprfs: buildCache('iprfs'), sidis: buildCache('sidis'), styles: new Map() };
}

// ---------------------------------------------------------------- render styles

/** A .rsa render style -> the world bundle's StyleDesc, through the shared material description. */
export function styleFromRenderStyle(rs: RenderStyle): StyleDesc {
  return styleFromMaterial(materialFromRenderStyle(rs));
}

export const DEFAULT_STYLE: StyleDesc = styleFromRenderStyle(DEFAULT_RENDER_STYLE);
export const FLAT_STYLE: StyleDesc = { ...DEFAULT_STYLE, alphaTest: false, alphaRef: 0, cull: 'none', flat: true };
/**
 * [world8] Prop shadow decals: alpha-blended (the shadow colour by the texture's alpha), two-sided, depth-tested and
 * depth-biased, no depth write, unlit (renderer.ts worldShader's decal branch).
 */
export const DECAL_STYLE: StyleDesc = {
  ...DEFAULT_STYLE, blend: 'alphaBlend', src: 0, dst: 0, cull: 'none', depthWrite: false, depthTest: true,
  alphaTest: false, alphaRef: 0, env: false, fullbright: true, decal: true,
};

async function styleFor(ctx: BuildContext, rid: number): Promise<StyleDesc> {
  if (!rid) return DEFAULT_STYLE;
  let s = ctx.styles.get(rid);
  if (!s) {
    try { s = ctx.store.has(rid) ? styleFromRenderStyle(parseRsa(await ctx.store.read(rid))) : DEFAULT_STYLE; } catch { s = DEFAULT_STYLE; }
    ctx.styles.set(rid, s);
  }
  return s;
}

/** Texture, env texture, bump texture and style for a material token ('' = untextured default). */
async function materialLook(ctx: BuildContext, token: string): Promise<{ texture: number; env: number; bump: number; style: StyleDesc }> {
  const m = token ? ctx.materials.get(token) : undefined;
  if (!m) return { texture: 0, env: 0, bump: 0, style: DEFAULT_STYLE };
  const style = await styleFor(ctx, m.renderStyle);
  // [world8] bump-env styles sample the material's SPEC (env) and BUMP (du/dv) textures too
  if (style.bumpEnv) return { texture: m.base, env: m.spec || m.params.SPEC || 0, bump: m.bump || m.params.BUMP || 0, style };
  return { texture: m.base, env: style.env ? (m.spec || 0) : 0, bump: 0, style };
}

// ---------------------------------------------------------------- asset caches

const cached = <T>(lru: ByteLru<number, Promise<T | null>>, rid: number, load: () => Promise<T>) => cachedBy(lru, rid, load);
const eprf = (ctx: BuildContext, rid: number) => cached(ctx.eprfs, rid, async () => {
  if (!ctx.store.has(rid)) throw new Error('missing');
  return parseEprf(await ctx.store.read(rid));
});
const prop = (ctx: BuildContext, rid: number) => cached(ctx.props, rid, async () => {
  if (!ctx.store.has(rid)) throw new Error('missing');
  return parseProp(await ctx.store.read(rid));
});
export const iprf = (ctx: BuildContext, rid: number) => cached(ctx.iprfs, rid, async () => {
  if (!ctx.store.has(rid)) throw new Error('missing');
  return parseIprf(await ctx.store.read(rid));
});
const sidi = (ctx: BuildContext, rid: number) => cached(ctx.sidis, rid, async () => {
  if (!ctx.store.has(rid)) throw new Error('missing');
  return parseInteriorInstances(await ctx.store.read(rid));
});

/** The prefab LOD for a tier: most detailed whose switch distance <= lodDistance. */
export function pickLod<T extends { distance: number }>(lods: T[], lodDistance: number): T | undefined {
  if (!lods.length) return undefined;
  if (lodDistance === Infinity) return lods[lods.length - 1];
  let best = lods[0];
  for (const l of lods) if (l.distance <= lodDistance && l.distance >= best.distance) best = l;
  return best;
}

// ---------------------------------------------------------------- grouping and baking

interface Item { mesh: StaticMesh; matrix: Mat34; lightmapUv?: Float32Array | null }
interface Group { layout: number; texture: number; env: number; bump: number; lightmap: string; style: StyleDesc; items: Item[] }

export class Groups {
  readonly map = new Map<string, Group>();
  private styleIds = new Map<StyleDesc, number>();
  add(layout: number, texture: number, env: number, lightmap: string, style: StyleDesc, item: Item, bump = 0) {
    if (!item.mesh.indices.length) return;
    let sid = this.styleIds.get(style);
    if (sid === undefined) { sid = this.styleIds.size; this.styleIds.set(style, sid); }
    const key = `${layout}|${texture}|${env}|${bump}|${lightmap}|${sid}`;
    let g = this.map.get(key);
    if (!g) { g = { layout, texture, env, bump, lightmap, style, items: [] }; this.map.set(key, g); }
    g.items.push(item);
  }
}

/** JS bake (any layout): world-space positions and normals, uv copied, lightmap uv appended for layout 1. */
function bakeJS(items: Item[], layout: number): { vertices: Float32Array; indices: Uint32Array } {
  const fl = layout === LAYOUT_PNTL ? 10 : 8;
  let nv = 0, ni = 0;
  for (const it of items) { nv += it.mesh.vertexCount; ni += it.mesh.indices.length; }
  const vertices = new Float32Array(nv * fl);
  const indices = new Uint32Array(ni);
  let vo = 0, io = 0;
  for (const it of items) {
    const s = it.mesh.vertices, m = it.matrix, lm = it.lightmapUv;
    for (let i = 0, n = it.mesh.vertexCount; i < n; i++) {
      const a = i * 8, o = (vo + i) * fl;
      const x = s[a], y = s[a + 1], z = s[a + 2], nx = s[a + 3], ny = s[a + 4], nz = s[a + 5];
      vertices[o] = m[0] * x + m[1] * y + m[2] * z + m[3];
      vertices[o + 1] = m[4] * x + m[5] * y + m[6] * z + m[7];
      vertices[o + 2] = m[8] * x + m[9] * y + m[10] * z + m[11];
      vertices[o + 3] = m[0] * nx + m[1] * ny + m[2] * nz;
      vertices[o + 4] = m[4] * nx + m[5] * ny + m[6] * nz;
      vertices[o + 5] = m[8] * nx + m[9] * ny + m[10] * nz;
      vertices[o + 6] = s[a + 6];
      vertices[o + 7] = s[a + 7];
      if (fl === 10) { vertices[o + 8] = lm ? lm[i * 2] : 0; vertices[o + 9] = lm ? lm[i * 2 + 1] : 0; }
    }
    const idx = it.mesh.indices;
    for (let k = 0; k < idx.length; k++) indices[io + k] = idx[k] + vo;
    vo += it.mesh.vertexCount; io += idx.length;
  }
  return { vertices, indices };
}

function assemble(sector: number, layer: Layer, tier: number, groups: Groups, wasm: MxoWasm | null): Omit<SectorBundle, 'stats'> & { nv: number; ni: number } {
  const styles: StyleDesc[] = [];
  const styleIdx = new Map<StyleDesc, number>();
  const parts: { g: Group; v: Float32Array; i: Uint32Array }[] = [];
  for (const g of groups.map.values()) {
    const r = g.layout === LAYOUT_PNT && wasm
      ? wasm.bake(g.items.map((it) => ({ vertices: it.mesh.vertices, indices: it.mesh.indices, matrix: it.matrix })))
      : bakeJS(g.items, g.layout);
    parts.push({ g, v: r.vertices, i: r.indices });
  }
  // Opaque first, then by texture: fewer state changes when drawn in order.
  parts.sort((a, b) => Number(a.g.style.blend !== 'opaque') - Number(b.g.style.blend !== 'opaque') || a.g.texture - b.g.texture);
  const size = [0, 0, 0, 0]; // v0, i0, v1, i1 (floats / indices)
  for (const p of parts) { const L = p.g.layout; size[L * 2] += p.v.length; size[L * 2 + 1] += p.i.length; }
  const out = {
    vertices: new Float32Array(size[0]), indices: new Uint32Array(size[1]),
    lmVertices: new Float32Array(size[2]), lmIndices: new Uint32Array(size[3]),
  };
  const fill = [0, 0, 0, 0];
  const batches: BundleBatch[] = [];
  const bmin: [number, number, number] = [Infinity, Infinity, Infinity], bmax: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const p of parts) {
    const L = p.g.layout, fl = L === LAYOUT_PNTL ? 10 : 8;
    const V = L ? out.lmVertices : out.vertices, I = L ? out.lmIndices : out.indices;
    V.set(p.v, fill[L * 2]); I.set(p.i, fill[L * 2 + 1]);
    const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k < p.v.length; k += fl) {
      for (let a = 0; a < 3; a++) { const x = p.v[k + a]; if (x < min[a]) min[a] = x; if (x > max[a]) max[a] = x; }
    }
    for (let a = 0; a < 3; a++) { bmin[a] = Math.min(bmin[a], min[a]); bmax[a] = Math.max(bmax[a], max[a]); }
    let si = styleIdx.get(p.g.style);
    if (si === undefined) { si = styles.length; styles.push(p.g.style); styleIdx.set(p.g.style, si); }
    batches.push({
      layout: L, texture: p.g.texture, env: p.g.env, ...(p.g.bump ? { bump: p.g.bump } : {}), lightmap: p.g.lightmap, style: si,
      firstIndex: fill[L * 2 + 1], indexCount: p.i.length, baseVertex: fill[L * 2] / fl, min, max,
    });
    fill[L * 2] += p.v.length; fill[L * 2 + 1] += p.i.length;
  }
  if (!batches.length) { bmin.fill(0); bmax.fill(0); }
  return {
    sector, layer, tier, ...out, batches, styles, min: bmin, max: bmax,
    nv: size[0] / 8 + size[2] / 10, ni: size[1] + size[3],
  };
}

const corner = (s: SectorInfo): Vec3 => [s.min[0], 0, s.min[2]];
const diag = (p: PropInstance) => Math.hypot(p.bboxMax[0] - p.bboxMin[0], p.bboxMax[1] - p.bboxMin[1], p.bboxMax[2] - p.bboxMin[2]);

/**
 * docs/PERF.md: start every read a sector's build needs at once (prefabs, props, render styles); the build then finds
 * them cached. Awaited one by one they made a cold build latency-bound: 2.2 s for the Mara spawn sector (915).
 */
async function prefetchSector(ctx: BuildContext, st: { prefabs: { rid: number; tokens: string[]; props: PropInstance[] }[]; props: PropInstance[] }, minSize: number) {
  const want: Promise<unknown>[] = [];
  const tokens = new Set<string>();
  const props = (list: PropInstance[]) => {
    if (minSize === Infinity) return;
    for (const pi of list) {
      if (minSize > 0 && diag(pi) < minSize) continue;
      want.push(prop(ctx, pi.rid));
      for (const t of pi.tokens) tokens.add(t);
    }
  };
  for (const pf of st.prefabs) {
    want.push(eprf(ctx, pf.rid));
    for (const t of pf.tokens) tokens.add(t);
    props(pf.props);
  }
  props(st.props);
  const styles = new Set<number>();
  for (const t of tokens) { const m = t ? ctx.materials.get(t) : undefined; if (m?.renderStyle && !ctx.styles.has(m.renderStyle)) styles.add(m.renderStyle); }
  for (const rid of styles) want.push(styleFor(ctx, rid));
  await Promise.all(want);
}

async function addProp(ctx: BuildContext, groups: Groups, pi: PropInstance, parent: Mat34, minSize: number): Promise<number> {
  if (minSize > 0 && diag(pi) < minSize) return 0;
  const p = await prop(ctx, pi.rid);
  if (!p) return -1;
  const m = mul34(parent, quatMatrix(pi.rotation, pi.position));
  for (const mesh of p.meshes) {
    const tok = pi.tokens[mesh.slot] ?? '';
    const look = await materialLook(ctx, tok);
    const tex = p.textures[mesh.slot] || look.texture;
    groups.add(LAYOUT_PNT, tex, look.env, '', look.style, { mesh, matrix: m });
  }
  return 1;
}

/**
 * [world8] A sector's prop shadow decals (lighting.ts parseSidShadows) as decal batches: nested props' triangles are in
 * their prefab's frame (prefabMatrices[i]), buffer-6 props' in the sector frame. Unreadable shadow data adds nothing.
 */
export function addShadowDecals(groups: Groups, sid: Uint8Array, prefabMatrices: Mat34[], sectorM: Mat34): number {
  let decals;
  try { decals = parseSidShadows(sid); } catch { return 0; }
  let n = 0;
  for (const d of decals) {
    if (!d.texture || !d.mesh.indices.length) continue;
    const m = d.prefabIndex >= 0 ? prefabMatrices[d.prefabIndex] : sectorM;
    if (!m) continue;
    groups.add(LAYOUT_PNT, d.texture, 0, '', DECAL_STYLE, { mesh: d.mesh, matrix: m });
    n++;
  }
  return n;
}

// ---------------------------------------------------------------- layers

/** Exterior prefabs and props of a sector at a detail tier. */
export async function buildExterior(ctx: BuildContext, s: SectorInfo, tier: number, params: TierParams): Promise<SectorBundle> {
  const t0 = performance.now();
  const bytes0 = ctx.store.bytesRead;
  const groups = new Groups();
  let prefabs = 0, props = 0, missing = 0;
  if (ctx.store.has(s.sid)) {
    const sidBytes = await ctx.store.read(s.sid);
    const st = parseSid(sidBytes);
    const c = corner(s);
    const sectorM = quarterTurnMatrix(0, c);
    const doProps = params.propMinSize !== Infinity;
    await prefetchSector(ctx, st, doProps ? params.propMinSize : Infinity);
    for (const pf of st.prefabs) {
      const e = await eprf(ctx, pf.rid);
      const lod = e && pickLod(e.lods, params.lodDistance);
      if (!lod) { missing++; continue; }
      prefabs++;
      const m = prefabMatrix(pf as PrefabInstance, c);
      for (const mesh of lod.meshes) {
        const look = await materialLook(ctx, pf.tokens[mesh.slot] ?? '');
        groups.add(LAYOUT_PNT, look.texture, look.env, '', look.style, { mesh, matrix: m });
      }
      if (doProps) for (const pi of pf.props) { const r = await addProp(ctx, groups, pi, m, params.propMinSize); if (r > 0) props++; else if (r < 0) missing++; }
    }
    if (doProps) for (const pi of st.props) { const r = await addProp(ctx, groups, pi, sectorM, params.propMinSize); if (r > 0) props++; else if (r < 0) missing++; }
    // [world8] the props' baked shadow decals, with the props of the full-detail tier
    if (doProps && params.propMinSize === 0) addShadowDecals(groups, sidBytes, st.prefabs.map((pf) => prefabMatrix(pf as PrefabInstance, c)), sectorM);
  } else missing++;
  const a = assemble(s.index, 'ext', tier, groups, ctx.wasm);
  return finish(a, { prefabs, props, interiors: 0, missing }, t0, ctx.store.bytesRead - bytes0);
}

/** Interior prefabs (.iprf) placed by the sector's .sidi, with lightmap uvs. */
export interface InteriorParams {
  lightmaps: boolean;
  props: boolean;
  /** Only placements whose box is within `radius` (XZ) and `vradius` (Y) of `centre` (world). Omit for all. */
  centre?: [number, number, number];
  radius?: number;
  vradius?: number;
}

async function appendInteriorPlacement(
  ctx: BuildContext,
  groups: Groups,
  s: SectorInfo,
  ii: InteriorInstance,
  opts: Pick<InteriorParams, 'lightmaps' | 'props'>,
): Promise<{ interiors: number; props: number; missing: number }> {
  const ip = await iprf(ctx, ii.rid);
  if (!ip) return { interiors: 0, props: 0, missing: 1 };
  let props = 0, missing = 0;
  const m = interiorMatrix(ii, s.min as Vec3);
  for (const mesh of ip.meshes) {
    const look = await materialLook(ctx, interiorToken(ii, mesh.room, mesh.slot));
    const room = ip.rooms[mesh.room];
    const lit = opts.lightmaps && mesh.lightmapUv && room && room.lightmaps.length;
    const lm = lit ? `${ii.rid >>> 0}:${mesh.room}` : '';
    groups.add(lit ? LAYOUT_PNTL : LAYOUT_PNT, look.texture, look.env, lm, look.style, { mesh, matrix: m, lightmapUv: mesh.lightmapUv }, look.bump);
  }
  if (opts.props) {
    for (const pi of ii.props) {
      const r = await addProp(ctx, groups, pi, m, 0);
      if (r > 0) props++; else if (r < 0) missing++;
    }
  }
  return { interiors: 1, props, missing };
}

export async function buildInterior(ctx: BuildContext, s: SectorInfo, opts: InteriorParams = { lightmaps: true, props: true }): Promise<SectorBundle> {
  const t0 = performance.now();
  const bytes0 = ctx.store.bytesRead;
  const groups = new Groups();
  let interiors = 0, props = 0, missing = 0, picks = interiorPicks([], opts);
  if (s.sidi && ctx.store.has(s.sidi)) {
    const insts = await sidi(ctx, s.sidi);
    if (insts) {
      // docs/PERF.md: the selected interiors and their props read in parallel first (then found cached below)
      const near = insts.map((ii) => !opts.centre || interiorNear(ii, s, opts.centre, opts.radius ?? Infinity, opts.vradius ?? Infinity));
      picks = interiorPicks(near, opts);
      await Promise.all(insts.filter((_, i) => near[i]).flatMap((ii) => [iprf(ctx, ii.rid), ...(opts.props ? ii.props.map((pi) => prop(ctx, pi.rid)) : [])]));
      for (let i = 0; i < insts.length; i++) {
        if (!near[i]) continue;
        const r = await appendInteriorPlacement(ctx, groups, s, insts[i], opts);
        interiors += r.interiors; props += r.props; missing += r.missing;
      }
    }
  }
  const a = assemble(s.index, 'int', 0, groups, ctx.wasm);
  const b = finish(a, { prefabs: 0, props, interiors, missing }, t0, ctx.store.bytesRead - bytes0);
  b.stats.picks = picks;
  return b;
}

/**
 * docs/PERF.md frame round 16: pack a sector's interior placement boxes into a flat Float32Array (6 floats per placement:
 * boxMin[0..2], boxMax[0..2], sector-local) so World can test reach on the main thread without rebuilding the sector.
 */
export function packInteriorBoxes(insts: readonly { boxMin: Vec3; boxMax: Vec3 }[]): Float32Array {
  const out = new Float32Array(insts.length * 6);
  for (let i = 0; i < insts.length; i++) {
    const o = i * 6, ii = insts[i];
    out[o] = ii.boxMin[0]; out[o + 1] = ii.boxMin[1]; out[o + 2] = ii.boxMin[2];
    out[o + 3] = ii.boxMax[0]; out[o + 4] = ii.boxMax[1]; out[o + 5] = ii.boxMax[2];
  }
  return out;
}

/** docs/PERF.md frame round 16: read a sector's .sidi and return its packed placement AABBs (empty if none). */
export async function buildInteriorIndex(ctx: BuildContext, s: SectorInfo): Promise<Float32Array> {
  if (!s.sidi || !ctx.store.has(s.sidi)) return new Float32Array(0);
  const insts = await sidi(ctx, s.sidi);
  return insts ? packInteriorBoxes(insts) : new Float32Array(0);
}

/** docs/PERF.md frame round 16: build a single interior placement (`index`) of a sector into its own SectorBundle. */
export async function buildInteriorPart(
  ctx: BuildContext,
  s: SectorInfo,
  index: number,
  opts: Pick<InteriorParams, 'lightmaps' | 'props'> = { lightmaps: true, props: true },
): Promise<SectorBundle> {
  const t0 = performance.now();
  const bytes0 = ctx.store.bytesRead;
  const groups = new Groups();
  let interiors = 0, props = 0, missing = 0;
  if (s.sidi && ctx.store.has(s.sidi)) {
    const insts = await sidi(ctx, s.sidi);
    const ii = insts?.[index];
    if (ii) {
      await Promise.all([iprf(ctx, ii.rid), ...(opts.props ? ii.props.map((pi) => prop(ctx, pi.rid)) : [])]);
      const r = await appendInteriorPlacement(ctx, groups, s, ii, opts);
      interiors += r.interiors; props += r.props; missing += r.missing;
    }
  }
  const a = assemble(s.index, 'int', 0, groups, ctx.wasm);
  return finish(a, { prefabs: 0, props, interiors, missing }, t0, ctx.store.bytesRead - bytes0);
}

/**
 * docs/PERF.md frame round 12: what an interior bundle holds, as a string: the build options that change its geometry and
 * the indices of the sector's placements it took (`near[i]`). Equal picks, equal bundles.
 */
export function interiorPicks(near: readonly boolean[], opts: Pick<InteriorParams, 'lightmaps' | 'props'>): string {
  let out = `${opts.lightmaps ? 1 : 0}${opts.props ? 1 : 0}:`;
  for (let i = 0; i < near.length; i++) if (near[i]) out += i + ',';
  return out;
}

/** Is an interior placement's (sector-local) box within r (XZ) and vr (Y) of a world point? */
export function interiorNear(ii: { boxMin: Vec3; boxMax: Vec3 }, s: SectorInfo, c: [number, number, number], r: number, vr: number): boolean {
  const ox = s.min[0], oz = s.min[2];
  const dx = Math.max(ii.boxMin[0] + ox - c[0], 0, c[0] - (ii.boxMax[0] + ox));
  const dz = Math.max(ii.boxMin[2] + oz - c[2], 0, c[2] - (ii.boxMax[2] + oz));
  const dy = Math.max(ii.boxMin[1] - c[1], 0, c[1] - ii.boxMax[1]);
  return Math.hypot(dx, dz) <= r && dy <= vr;
}

/** Same reach test as `interiorNear`, reading one packed box at `boxes[offset..offset+5]`. */
export function interiorNearBox(
  boxes: ArrayLike<number>,
  offset: number,
  s: Pick<SectorInfo, 'min'>,
  c: [number, number, number],
  r: number,
  vr: number,
): boolean {
  const ox = s.min[0], oz = s.min[2];
  const dx = Math.max(boxes[offset] + ox - c[0], 0, c[0] - (boxes[offset + 3] + ox));
  const dz = Math.max(boxes[offset + 2] + oz - c[2], 0, c[2] - (boxes[offset + 5] + oz));
  const dy = Math.max(boxes[offset + 1] - c[1], 0, c[1] - boxes[offset + 4]);
  return Math.hypot(dx, dz) <= r && dy <= vr;
}

/** The sector's far-LOD silhouette (.slod), untextured. */
export async function buildSlod(ctx: BuildContext, s: SectorInfo, slodRid: number): Promise<SectorBundle> {
  const t0 = performance.now();
  const bytes0 = ctx.store.bytesRead;
  const groups = new Groups();
  let missing = 0;
  if (slodRid && ctx.store.has(slodRid)) {
    const sl = parseSlod(await ctx.store.read(slodRid));
    const m = quarterTurnMatrix(0, corner(s));
    for (const mesh of sl.meshes) groups.add(LAYOUT_PNT, 0, 0, '', FLAT_STYLE, { mesh, matrix: m });
  } else missing++;
  const a = assemble(s.index, 'slod', 0, groups, ctx.wasm);
  return finish(a, { prefabs: 0, props: 0, interiors: 0, missing }, t0, ctx.store.bytesRead - bytes0);
}

function finish(a: ReturnType<typeof assemble>, counts: { prefabs: number; props: number; interiors: number; missing: number }, t0: number, bytesRead: number): SectorBundle {
  const { nv, ni, ...b } = a;
  return { ...b, stats: { ...counts, triangles: ni / 3, vertices: nv, buildMs: performance.now() - t0, bytesRead } };
}

/** Textures (and lightmaps) a bundle needs. */
export function bundleTextures(b: SectorBundle): { textures: number[]; lightmaps: string[] } {
  const t = new Set<number>(), l = new Set<string>();
  for (const x of b.batches) { if (x.texture) t.add(x.texture); if (x.env) t.add(x.env); if (x.bump) t.add(x.bump); if (x.lightmap) l.add(x.lightmap); }
  return { textures: [...t], lightmaps: [...l] };
}
