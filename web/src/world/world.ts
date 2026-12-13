/**
 * A streaming world: sectors of a .metr load and unload around the camera, built in asset workers and uploaded
 * GPU-ready. The one API the client needs:
 *
 *   const world = await World.create(renderer, fs, metrPath, { env: 'bluesky2', quality: 'medium' });
 *   await world.ready(spawnPos);           // optional: wait until the neighbourhood is resident
 *   // each frame:
 *   world.update(camera.pos);              // streaming decisions + uploads (budgeted)
 *   renderer.render(camera, canvas);       // the world (and its sky) draw as renderer drawables
 *   world.dispose();                       // frees GPU memory and workers
 *
 * Per sector there are three layers (bundle.ts): exterior at a detail tier, interiors, and the far-LOD silhouette.
 * Which ones are wanted follows quality.ts. Old content stays visible until its replacement and its textures are
 * resident, so nothing pops to holes. CPU copies are dropped as soon as the buffers are written.
 */
import type { SectorInfo } from '../formats/metr';
import { parseMetr } from '../formats/metr';
import { AssetStore } from '../assets';
import { isCompactRezMapEnabled } from '../formats/rezmap';
import { buildCacheByCount } from './sector-build';
import { aabbClassify, aabbVisible } from '../render/math';
import { readDeviceMemoryGB, worldCacheBudgets, type WorldCacheBudgets, type WorldCacheTier } from '../render/gpu-class';
import type { ComputeContext, Drawable, FrameContext, Renderer } from '../render/renderer';
import { GpuCuller } from '../render/cull/gpu-cull';
import { clusterOf, placeBundle, type Placement } from './hlod';
import { otherDistricts } from './districts';
import { FarAtlas } from './far-atlas';
import { FLAT_STYLE } from './sector-build';
import { SHADOW_FORMAT, type ShadowContext } from '../render/post/shadows';
import { DirectoryHandleFS, HostedFS, HttpRangeFS, InstallFS, getBlockIdleMs } from '../vfs';
import { CancelledError, Executor, LocalExecutor, WorkerPool } from '../workers/pool';
import type { InstallSource, Job } from '../workers/protocol';
import { BundleBatch, DecodedTexture, LAYOUT_PNTL, Layer, SectorBundle, StyleDesc, bundleBytes } from './bundle';
import { Quality, boxDistanceXZ, desiredTier, planBand, planBreaks, quality as resolveQuality } from './quality';
import { DEFAULT_TIERS, TierParams, bundleTextures, interiorNearBox, tierParams } from './sector-build';
import { Sky } from './sky';
import { MxoWasm } from '../wasm';
import { FileListFS } from '../platform/filelist-fs';

export interface WorldOptions {
  /** Environment name from RPC 06 (e.g. 'bluesky2'), a tsec rid in hex, or '' for the default sky. */
  env?: string;
  quality?: string | Partial<Quality>;
  /** Local OPFS cache of built sectors (default on). */
  cache?: boolean;
  /** docs/PERF.md "Hosted load": URL of the hosted prebuilt derived data (tools/prebuild.ts), read after OPFS. */
  derived?: string;
  /** Asset workers (default: hardwareConcurrency - 1, 2..6). */
  workers?: number;
  /** Disable workers (runs jobs on the main thread). */
  inThread?: boolean;
  /**
   * docs/PERF.md: a pool made once for the install (openExecutor) instead of one per world. Its workers have already read
   * the rezmap and the material libraries, and their prefab caches carry over. The world doesn't dispose it.
   */
  executor?: Executor;
  /** The page's AssetStore over the same install (saves reading and parsing rezmap.ltb again). */
  store?: AssetStore;
  /** The world's sectors when the caller has parsed the .metr already. */
  infos?: SectorInfo[];
  log?: (s: string) => void;
}

export interface GpuBatch extends BundleBatch {
  /** Undefined while the pipeline compiles (the bundle stays staged until then). */
  pipeline?: GPURenderPipeline;
  blended: boolean;
  centre: [number, number, number];
  /** [render] the batch's render style (shadow casters need alpha test) */
  desc: StyleDesc;
  /** Its shadow-caster pipeline (fixed by layout and style). */
  caster?: GPURenderPipeline;
  mg?: GPUBindGroup; mgOk?: boolean; mgEpoch?: number; mgVer?: number;
  lg?: GPUBindGroup; lgOk?: boolean; lgEpoch?: number; lgVer?: number;
}

interface GpuBundle {
  layer: Layer;
  tier: number;
  /** What was asked for: the tier for 'ext', the camera cell for 'int'. */
  variant: string;
  vbuf?: GPUBuffer; ibuf?: GPUBuffer; lvbuf?: GPUBuffer; libuf?: GPUBuffer;
  batches: GpuBatch[];
  bytes: number;
  keys: (number | string)[];
  min: number[]; max: number[];
  triangles: number;
  /** Uploaded, waiting for its textures before replacing what is shown. */
  stagedAt?: number;
  /** Pipelines still compiling. */
  compiling?: number;
  /** docs/PERF.md: the opaque batches recorded as a render bundle for the scene pass, and what it was recorded against. */
  rb?: RecordedBundle;
  /** The same per shadow cascade (depth only, caster pipelines). */
  sb?: (RecordedBundle | undefined)[];
  /** Blended and decal batches: drawn per frame (sorted / after the ground), not in the bundle. */
  special?: GpuBatch[];
  /** [lod] Cross-fade: when it started fading in (ms), and its fade uniform. */
  fadeIn?: number;
  fadeBuf?: GPUBuffer; fadeGroup?: GPUBindGroup;
  /** [lod] First GPU-culling record of its batches (one per batch, in batch order), when culling is on. */
  slot0?: number;
  cullCount?: number;
  /** When its load was asked for (ms; the request -> visible latency). */
  requestedAt?: number;
  /** Interiors: the placements it holds (BundleStats.picks). */
  picks?: string;
  /** docs/PERF.md frame round 18: 64-bit content fingerprint of an exterior bundle. */
  hash?: string;
}

interface Cluster { id: string; min: number[]; max: number[]; sectors: SectorState[]; g?: GpuBundle; pending?: boolean; active: boolean }

/** docs/PERF.md frame round 17: side length (in sectors) of spatial draw-culling clusters (2x2 sectors). */
export const DRAW_CLUSTER_SIDE = 2;

interface DrawCluster {
  sectors: SectorState[];
  infoMin: [number, number, number];
  infoMax: [number, number, number];
  sceneMin: [number, number, number];
  sceneMax: [number, number, number];
  sceneSectors: SectorState[];
  sceneBundles: GpuBundle[];
  hasFadeIn: boolean;
  extMin: [number, number, number];
  extMax: [number, number, number];
  extBundles: GpuBundle[];
  activeSceneIdx: number;
  activeExtIdx: number;
}

/** Upper bound on XZ distance from `p` to any point in [min..max] (conservative dual of boxDistanceXZ). */
export function maxBoxDistanceXZ(p: ArrayLike<number>, min: ArrayLike<number>, max: ArrayLike<number>): number {
  const dx = Math.max(Math.abs(p[0] - min[0]), Math.abs(p[0] - max[0]));
  const dz = Math.max(Math.abs(p[2] - min[2]), Math.abs(p[2] - max[2]));
  return Math.hypot(dx, dz);
}

/** docs/PERF.md frame round 17: group sectors into `side x side` spatial clusters with static info AABBs. */
export function groupIntoClusters<S extends { info: Pick<SectorInfo, 'min' | 'max'> }>(
  sectors: readonly S[],
  side = DRAW_CLUSTER_SIDE,
): { sectors: S[]; infoMin: [number, number, number]; infoMax: [number, number, number] }[] {
  if (!sectors.length) return [];
  const size = sectors[0].info.max[0] - sectors[0].info.min[0] || 10000;
  const span = size * side;
  const by = new Map<string, { sectors: S[]; infoMin: [number, number, number]; infoMax: [number, number, number] }>();
  for (let i = 0; i < sectors.length; i++) {
    const s = sectors[i];
    const key = `${Math.floor(s.info.min[0] / span)},${Math.floor(s.info.min[2] / span)}`;
    let cl = by.get(key);
    if (!cl) {
      cl = {
        sectors: [],
        infoMin: [Infinity, Infinity, Infinity],
        infoMax: [-Infinity, -Infinity, -Infinity],
      };
      by.set(key, cl);
    }
    cl.sectors.push(s);
    for (let a = 0; a < 3; a++) {
      if (s.info.min[a] < cl.infoMin[a]) cl.infoMin[a] = s.info.min[a];
      if (s.info.max[a] > cl.infoMax[a]) cl.infoMax[a] = s.info.max[a];
    }
  }
  return [...by.values()];
}

/** [lod] How far the fog ends with the city to the horizon on (world units; ~4 km). */
export const HORIZON = 400000;
/** [lod] The far-LOD silhouettes' style: the flat one, but textured (the cluster atlas) and lit. */
const FAR_STYLE = { ...FLAT_STYLE, flat: false, far: true };
/** [lod] ... with the window glow added unlit (settings.farGlow). */
const FAR_GLOW_STYLE = { ...FAR_STYLE, farGlow: true };
const CLUSTER_SIDE = 4;
/** [lod] Cross-fade length (ms). */
const FADE_MS = 500;
/** Far tiers fetched at once for background bakes. */
const BG_BAKES = 3;
/** With the other districts shown: far enough for International (~11 km off in district-offsets.json). */
export const HORIZON_OTHERS = 1400000;
/** [lod] Skyline stand-ins per other district (settings.skylineMeshes): its sectors with the tallest buildings. */
const LANDMARKS = 24;

/** docs/PERF.md frame round 5: how far the eye moves before the merged recordings are made again (world units). */
const MERGE_MOVE = 2000;
/** The eye counts as still while it stays within this of where it settled; recordings start MERGE_SETTLE_MS after. */
const MERGE_STILL = 100;
const MERGE_SETTLE_MS = 500;
/** Sectors encoded into a merged recording per cascade per frame (spreads the cost: ~110 shown at Mara). */
const MERGE_STEP = 12;
/** docs/PERF.md frame round 14: how long (ms) a draw memo must stay unchanged before starting a merged scene recording. */
export const SCENE_MERGE_SETTLE_MS = 500;
/** Visible sector bundles encoded into the merged scene recording per frame (spreads the cost: ~220 shown at Mara). */
export const SCENE_MERGE_STEP = 12;

/** True once a draw memo populated at `sinceMs` has held unchanged long enough to start merging. */
export function sceneMergeReady(sinceMs: number, nowMs: number, settleMs = SCENE_MERGE_SETTLE_MS): boolean {
  return nowMs - sinceMs >= settleMs;
}

/** docs/PERF.md frame round 15: clip-space padding on each shadow cascade's cached frustum (covers slow sun drift). */
export const SHADOW_CULL_PAD = 0.05;
/** How long (ms) the camera and cascade must stay settled before starting a per-cascade merged shadow recording. */
export const SHADOW_MERGE_SETTLE_MS = 500;
/** Visible exterior caster bundles encoded per cascade draw into its merged shadow recording. */
export const SHADOW_MERGE_STEP = 12;

export interface ShadowMergeState {
  pipe: GPURenderPipeline | undefined;
  mg: GPUBindGroup | undefined;
}

/**
 * docs/PERF.md frame round 15: true when the orthographic shadow cascade frustum `current` (clip [-1,1]^2 x [0,1])
 * lies wholly inside `cached` padded by `pad` in clip space. Because `cached` culled casters against those padded
 * planes, every caster visible in `current` is guaranteed to be in `cached`'s list.
 */
export function orthoFrustumInside(cached: ArrayLike<number>, current: ArrayLike<number>, pad: number): boolean {
  const r0x = current[0], r0y = current[4], r0z = current[8];
  const r1x = current[1], r1y = current[5], r1z = current[9];
  const r2x = current[2], r2y = current[6], r2z = current[10];
  const s0 = r0x * r0x + r0y * r0y + r0z * r0z;
  const s1 = r1x * r1x + r1y * r1y + r1z * r1z;
  const s2 = r2x * r2x + r2y * r2y + r2z * r2z;
  if (s0 === 0 || s1 === 0 || s2 === 0) return false;
  const i0 = 1 / s0, i1 = 1 / s1, i2 = 1 / s2;
  const eXx = r0x * i0, eXy = r0y * i0, eXz = r0z * i0;
  const eYx = r1x * i1, eYy = r1y * i1, eYz = r1z * i1;
  const eZx = r2x * (0.5 * i2), eZy = r2y * (0.5 * i2), eZz = r2z * (0.5 * i2);
  const k0 = -current[12] * i0, k1 = -current[13] * i1, k2 = (0.5 - current[14]) * i2;
  const cx = k0 * r0x + k1 * r1x + k2 * r2x;
  const cy = k0 * r0y + k1 * r1y + k2 * r2y;
  const cz = k0 * r0z + k1 * r1z + k2 * r2z;
  for (let row = 0; row < 3; row++) {
    const a = cached[row], b = cached[4 + row], c = cached[8 + row], d = cached[12 + row];
    const mid = a * cx + b * cy + c * cz + d;
    const rad = Math.abs(a * eXx + b * eXy + c * eXz) + Math.abs(a * eYx + b * eYy + c * eYz) + Math.abs(a * eZx + b * eZy + c * eZz);
    const lo = row === 2 ? -pad : -1 - pad;
    const hi = 1 + pad;
    if (mid - rad < lo || mid + rad > hi) return false;
  }
  return true;
}

/**
 * docs/PERF.md frame round 15: encodes the shadow-casting batches of `visible[start..stop)` into one depth-only render
 * bundle encoder, skipping redundant caster pipeline and material bind-group switches across bundles while rebinding
 * each bundle's vertex/index buffers.
 */
export function recordShadowRange(
  enc: GPURenderBundleEncoder,
  visible: readonly GpuBundle[],
  start: number,
  stop: number,
  state: ShadowMergeState,
  casterPipeline: (b: GpuBatch) => GPURenderPipeline,
  bindBuffers: (pass: GPURenderBundleEncoder, g: GpuBundle, layout: number) => void,
  resolveMaterial: (b: GpuBatch) => GPUBindGroup,
): void {
  let { pipe, mg } = state;
  for (let i = start; i < stop; i++) {
    const g = visible[i];
    const batches = g.batches;
    let boundV = -1;
    for (let k = 0; k < batches.length; k++) {
      const b = batches[k];
      if (b.blended || b.desc.flat || !b.desc.depthWrite) continue;
      const p = casterPipeline(b);
      if (p !== pipe) { enc.setPipeline(p); pipe = p; }
      if (boundV !== b.layout) { bindBuffers(enc, g, b.layout); boundV = b.layout; }
      const m = resolveMaterial(b);
      if (m !== mg) { enc.setBindGroup(1, m); mg = m; }
      enc.drawIndexed(b.indexCount, 1, b.firstIndex, b.baseVertex);
    }
  }
  state.pipe = pipe; state.mg = mg;
}

export interface SceneMergeState {
  pipe: GPURenderPipeline | undefined;
  mg: GPUBindGroup | undefined;
  lg: GPUBindGroup | undefined;
}

/**
 * docs/PERF.md frame round 14: encodes the opaque batches of `visible[start..stop)` into one render bundle encoder,
 * skipping redundant pipeline and bind-group switches across bundles while rebinding each bundle's vertex/index buffers
 * and resetting group 2 whenever leaving a lightmapped layout.
 */
export function recordSceneRange(
  enc: GPURenderBundleEncoder,
  visible: readonly GpuBundle[],
  start: number,
  stop: number,
  state: SceneMergeState,
  cull: { args: GPUBuffer } | null,
  bindBuffers: (pass: GPURenderBundleEncoder, g: GpuBundle, layout: number) => void,
  resolveMaterial: (b: GpuBatch) => void,
): void {
  let { pipe, mg, lg } = state;
  for (let i = start; i < stop; i++) {
    const g = visible[i];
    const useCull = cull !== null && g.slot0 !== undefined;
    const batches = g.batches;
    let boundV = -1;
    for (let k = 0; k < batches.length; k++) {
      const b = batches[k];
      if (b.blended || b.desc.decal || !b.pipeline) continue;
      if (b.pipeline !== pipe) { enc.setPipeline(b.pipeline); pipe = b.pipeline; }
      if (boundV !== b.layout) { bindBuffers(enc, g, b.layout); boundV = b.layout; }
      resolveMaterial(b);
      if (b.mg !== mg) { enc.setBindGroup(1, b.mg!); mg = b.mg; }
      if (b.layout === LAYOUT_PNTL) {
        if (b.lg !== lg) { enc.setBindGroup(2, b.lg!); lg = b.lg; }
      } else {
        lg = undefined;
      }
      if (useCull) enc.drawIndexedIndirect(cull!.args, (g.slot0! + k) * 20);
      else enc.drawIndexed(b.indexCount, 1, b.firstIndex, b.baseVertex);
    }
  }
  state.pipe = pipe; state.mg = mg; state.lg = lg;
}

function bindBundleBuffers(pass: GPURenderPassEncoder | GPURenderBundleEncoder, g: GpuBundle, layout: number) {
  if (layout === LAYOUT_PNTL) { pass.setVertexBuffer(0, g.lvbuf!); pass.setIndexBuffer(g.libuf!, 'uint32'); }
  else { pass.setVertexBuffer(0, g.vbuf!); pass.setIndexBuffer(g.ibuf!, 'uint32'); }
}

/**
 * docs/PERF.md frame round 14: appends the visible sectors' prop shadow decals into the merged scene recording
 * (drawn after the opaque ground, depth-tested, no depth write) so still frames don't re-encode decals every frame.
 */
export function recordDecalList(
  enc: GPURenderBundleEncoder,
  decals: readonly { b: GpuBatch; g: GpuBundle }[],
  state: SceneMergeState,
  bindBuffers: (pass: GPURenderBundleEncoder, g: GpuBundle, layout: number) => void,
  resolveMaterial: (b: GpuBatch) => void,
): { draws: number; tris: number } {
  let { pipe, mg, lg } = state;
  let curG: GpuBundle | undefined;
  let curLayout = -1;
  let draws = 0, tris = 0;
  for (let i = 0; i < decals.length; i++) {
    const { b, g } = decals[i];
    if (!b.pipeline) continue;
    if (b.pipeline !== pipe) { enc.setPipeline(b.pipeline); pipe = b.pipeline; }
    if (g !== curG || b.layout !== curLayout) { bindBuffers(enc, g, b.layout); curG = g; curLayout = b.layout; }
    resolveMaterial(b);
    if (b.mg !== mg) { enc.setBindGroup(1, b.mg!); mg = b.mg; }
    if (b.layout === LAYOUT_PNTL) {
      if (b.lg !== lg) { enc.setBindGroup(2, b.lg!); lg = b.lg; }
    } else {
      lg = undefined;
    }
    enc.drawIndexed(b.indexCount, 1, b.firstIndex, b.baseVertex);
    draws++; tris += b.indexCount / 3;
  }
  state.pipe = pipe; state.mg = mg; state.lg = lg;
  return { draws, tris };
}

interface RecordedBundle { bundle: GPURenderBundle; key: string; group: GPUBindGroup; epoch: number; ver: number; complete: boolean; draws: number; tris: number }

interface LayerState { shown?: GpuBundle; staged?: GpuBundle; pending?: { variant: string; key: string; at: number } }

interface SectorState {
  info: SectorInfo;
  d: number;
  ext: LayerState; int: LayerState; slod: LayerState;
  extWant: number; intWant: string | null; slodWant: boolean;
  /** docs/PERF.md frame round 16: cached .sidi placement AABBs (6 floats/placement) and per-placement LayerStates. */
  intBoxes?: Float32Array;
  intIndexPending?: boolean;
  intParts?: Map<number, LayerState>;
  intPlanKey?: string;
  /**
   * docs/PERF.md frame round 8: the distance band (planBand) and plan epoch of this sector's last full plan, and its
   * cluster's state then (-1 none, 0 not built, 1 active, 2 built and not active); plan() skips it while all hold and it is settled.
   */
  band?: [number, number]; planEpoch?: number; planCl?: number;
  /** [lod] Bundles fading out (cross-fade); `keep`: still the sector's (a silhouette under an exterior), not destroyed. */
  outs?: { g: GpuBundle; start: number; keep: boolean }[];
  /** docs/PERF.md frame round 17: owning 2x2 draw cluster for O(1) incremental updates. */
  drawCluster?: DrawCluster;
}

export interface WorldStats {
  /** docs/PERF.md frame round 5: merged shadow recordings made (settings.worldBundles). */
  merged?: { shadowRecords: number; shadowRecordMs: number; shadowRecordMaxMs: number; recordMs: number; encodeMs: number };
  sectors: number;
  resident: { ext: number[]; int: number; slod: number };
  pending: number; queued: number; running: number;
  triangles: number; drawCalls: number;
  gpuBytes: number; bufferBytes: number; textureBytes: number; textures: number;
  built: number; cached: number; buildMsAvg: number;
  /** docs/PERF.md frame round 12: interior bundles kept instead of uploaded (same placements). */
  interiorsKept?: number;
  /** docs/PERF.md frame round 18: exterior re-uploads avoided via identical-tier reuse or GPU LRU cache. */
  exteriorsKept?: number;
  extReuse?: { tierSame: number; cacheHit: number; parked: number; evicted: number; cached: number; cacheBytes: number; capBytes: number; bytesSaved: number };
  /** docs/PERF.md frame round 16: cumulative streaming GPU geometry uploads by layer. */
  uploads?: { extCount: number; extBytes: number; intCount: number; intBytes: number; slodCount: number; slodBytes: number };
  /** docs/PERF.md frame round 16 & 20: per-placement interior streaming + GPU LRU cache counters. */
  intParts?: { resident: number; kept: number; uploaded: number; unloaded: number; indexReads: number; cacheHit: number; parked: number; evicted: number; cached: number; cacheBytes: number; capBytes: number; bytesSaved: number };
  /** docs/PERF.md frame round 21: device-aware GPU LRU cache budget breakdown. */
  cacheBudget?: { tier: WorldCacheTier; gpuClass: string; deviceMemoryGB: number | null; extCapBytes: number; intCapBytes: number; totalCapBytes: number; totalCacheBytes: number };
  /** docs/PERF.md frame rounds 13-14: draw-list reuse and merged scene recording counters (cumulative). */
  drawReuse?: { reused: number; walked: number; merged: number; mergeRecords: number; mergeStarted: number; mergeDiscarded: number; mergeMs: number; mergeMaxMs: number };
  /** docs/PERF.md frame round 15: per-cascade shadow memo reuse and merged shadow recording counters (cumulative). */
  shadowReuse?: { reused: number; walked: number; merged: number; mergeRecords: number; mergeStarted: number; mergeDiscarded: number; mergeMs: number; mergeMaxMs: number };
  /** docs/PERF.md frame round 17: spatial sector cluster culling counters (cumulative). */
  clusterCull?: { activeScene: number; activeShadow: number; sceneCulled: number; sceneInside: number; sceneIntersect: number; shadowCulled: number; shadowInside: number; shadowIntersect: number; rebuilds: number };
  /** Request -> visible latency of recent loads (ms). */
  latency: { p50: number; p95: number; max: number; n: number };
  uploadMsLastFrame: number; updateMs: number;
  nearMissing: number;
}

/**
 * docs/PERF.md frame round 8: a layer that needs nothing from a plan wanting `want`: no job in flight, nothing staged,
 * and it shows `want` (or nothing, when it wants nothing). planLayer returns at once for such a layer.
 */
export function layerSettled(L: { pending?: unknown; staged?: unknown; shown?: { variant: string } }, want: string | null): boolean {
  return !L.pending && !L.staged && (want === null ? !L.shown : L.shown?.variant === want);
}

/**
 * docs/PERF.md frame round 12: the layer's bundle that holds the same interior placements as an incoming one (so the
 * same geometry) and can stand for it: the staged one if there is one (it is the newer), else the shown one.
 */
export function sameInterior<G extends { picks?: string }>(L: { shown?: G; staged?: G }, picks: string | undefined): G | undefined {
  if (picks === undefined) return undefined;
  if (L.staged) return L.staged.picks === picks ? L.staged : undefined;
  return L.shown?.picks === picks ? L.shown : undefined;
}

/**
 * docs/PERF.md frame round 18: the exterior layer's bundle that holds the exact same geometry as an incoming tier
 * bundle (identical 64-bit content hash, byte size, and batch count), so a tier flip needn't re-upload it.
 */
export function sameExterior<G extends { hash?: string; bytes: number; batches: readonly unknown[] }>(
  L: { shown?: G; staged?: G },
  hash: string | undefined,
  bytes: number,
  batchCount: number,
): G | undefined {
  if (!hash) return undefined;
  if (L.staged) return L.staged.hash === hash && L.staged.bytes === bytes && L.staged.batches.length === batchCount ? L.staged : undefined;
  return L.shown && L.shown.hash === hash && L.shown.bytes === bytes && L.shown.batches.length === batchCount ? L.shown : undefined;
}

/** docs/PERF.md frame round 18: max GPU buffer bytes held in the recently-unloaded exterior LRU cache. */
export const EXT_CACHE_MAX_BYTES = 48 * 2 ** 20;
const EXT_CACHE_MAX_ENTRIES = 256;
/** docs/PERF.md frame round 20: max GPU buffer bytes held in the recently-unloaded interior placement LRU cache. */
export const INT_CACHE_MAX_BYTES = 64 * 2 ** 20;
const INT_CACHE_MAX_ENTRIES = 256;

/** docs/PERF.md frame round 13: two 4x4 matrices exactly equal (the view hasn't moved). */
export function sameMatrix(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  for (let i = 0; i < 16; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Exterior tier variants ('0', '1', …) without a string per sector per plan. */
const TIER_NAMES = ['0', '1', '2', '3', '4', '5'];

/**
 * docs/PERF.md frame round 11: a GPU batch with every field it gets later already there, in one order (one object
 * shape for all batches: the per-frame loops read them monomorphically).
 */
export function newGpuBatch(x: BundleBatch, style: StyleDesc, blended: boolean): GpuBatch {
  return {
    layout: x.layout, texture: x.texture, env: x.env, bump: x.bump, lightmap: x.lightmap, style: x.style,
    firstIndex: x.firstIndex, indexCount: x.indexCount, baseVertex: x.baseVertex, min: x.min, max: x.max,
    pipeline: undefined, blended, desc: style,
    centre: [(x.min[0] + x.max[0]) / 2, (x.min[1] + x.max[1]) / 2, (x.min[2] + x.max[2]) / 2],
    caster: undefined, mg: undefined, mgOk: undefined, mgEpoch: undefined, mgVer: undefined,
    lg: undefined, lgOk: undefined, lgEpoch: undefined, lgVer: undefined,
  };
}

const TEX_BATCH = 12;
/** Interior streaming cell (world units) and storey height, and the vertical window around the camera. */
const INTERIOR_CELL = 1500;
const INTERIOR_STOREY = 400;
const INTERIOR_VRADIUS = 1200;
const STAGE_TIMEOUT_MS = 2500;
const EMPTY_F32 = new Float32Array(0);

export class World implements Drawable {
  readonly order = 0;
  sectors: SectorState[] = [];
  sky?: Sky;
  q: Quality;
  tiers: TierParams[];
  private exec!: Executor;
  private camera: [number, number, number] = [0, 0, 0];
  private lastPlan: [number, number, number] = [Infinity, 0, 0];
  /** Exact camera position `s.d` was computed against in the last `plan()` (never reset to Infinity). */
  private plannedAt: [number, number, number] = [0, 0, 0];
  private lastPlanAt = 0;
  private readyBundles: { s: SectorState; b: SectorBundle; at: number; variant: string; partIndex?: number }[] = [];
  private readyTextures: DecodedTexture[] = [];
  private texRequested = new Set<number | string>();
  private texWant = new Map<number | string, number>(); // key -> best priority
  private slodRids = new Map<number, number>();
  private blendedList: { b: GpuBatch; g: GpuBundle; d: number }[] = [];
  /** [world8] prop shadow decals of the visible bundles, drawn after the opaque geometry */
  private decalList: { b: GpuBatch; g: GpuBundle }[] = [];
  /** [world8] decal batches / triangles drawn last frame (checks) */
  decalStats = { batches: 0, triangles: 0 };
  private latencies: number[] = [];
  private built = 0; private cachedN = 0; private buildMs = 0;
  /** docs/PERF.md frame round 12: false uploads every interior bundle that arrives (before that round); a test switch for A/B. */
  reuseInteriors = true;
  /** docs/PERF.md frame round 12: interior bundles not uploaded because the sector already had the same placements (cumulative). */
  interiorsKept = 0;
  /** docs/PERF.md frame round 18: reuse identical-content exterior bundles across tier flips and keep recently unloaded exteriors in a bounded GPU LRU (&extreuse=0 disables for A/B). */
  reuseExteriors = true;
  /** docs/PERF.md frame round 18: exterior re-uploads avoided (identical tier + GPU LRU hits). */
  exteriorsKept = 0;
  readonly extReuseStats = { tierSame: 0, cacheHit: 0, parked: 0, evicted: 0, bytesSaved: 0 };
  private extCache = new Map<string, GpuBundle>();
  private extCacheBytes = 0;
  /** docs/PERF.md frame round 16: true builds and uploads each interior placement independently (&intparts=0 restores per-sector combined interior bundles). */
  perPlacementInteriors = true;
  /** docs/PERF.md frame round 20: park recently-unloaded per-placement interior GPU bundles in a bounded LRU so re-entry needs zero worker/upload work (&intcache=0 disables for A/B). */
  reuseInteriorParts = true;
  /** docs/PERF.md frame round 16: cumulative streaming GPU geometry uploads by layer. */
  readonly uploadStats = { extCount: 0, extBytes: 0, intCount: 0, intBytes: 0, slodCount: 0, slodBytes: 0 };
  /** docs/PERF.md frame round 16: per-placement interior streaming counters. */
  readonly intPartStats = { kept: 0, uploaded: 0, unloaded: 0, indexReads: 0 };
  /** docs/PERF.md frame round 20: recently-unloaded interior placement GPU LRU cache and counters. */
  readonly intPartCacheStats = { cacheHit: 0, parked: 0, evicted: 0, bytesSaved: 0 };
  private intPartCache = new Map<string, GpuBundle>();
  private intPartCacheBytes = 0;
  /** docs/PERF.md frame round 21: active device-aware LRU byte caps (overridable via setCacheTier / &cachetier= / &cachebudget=0). */
  private cacheTierOverride: WorldCacheTier | null = null;
  private cacheBudgetInfo: WorldCacheBudgets = { extBytes: EXT_CACHE_MAX_BYTES, intBytes: INT_CACHE_MAX_BYTES, tier: 'discrete', gpuClass: 'unknown', deviceMemoryGB: null };
  private extCacheMaxBytes = EXT_CACHE_MAX_BYTES;
  private intPartCacheMaxBytes = INT_CACHE_MAX_BYTES;
  /** docs/PERF.md frame round 16: sectors that currently have at least one staged per-placement interior bundle. */
  private stagedIntSectors = new Set<SectorState>();
  /** docs/PERF.md frame round 17: cull 2x2 sector clusters before testing individual bundles (&clustercull=0 disables for A/B). */
  clusterCull = true;
  /** docs/PERF.md frame round 17: spatial draw clusters, updated incrementally per dirty cluster. */
  private drawClusters: DrawCluster[] = [];
  private activeClusters: DrawCluster[] = [];
  private activeExtClusters: DrawCluster[] = [];
  private dirtyClusters = new Set<DrawCluster>();
  private outsSectors = new Set<SectorState>();
  readonly clusterCullStats = { sceneCulled: 0, sceneInside: 0, sceneIntersect: 0, shadowCulled: 0, shadowInside: 0, shadowIntersect: 0, rebuilds: 0 };
  private lastUploadMs = 0; private lastUpdateMs = 0;
  private drawn = { drawCalls: 0, triangles: 0 };
  /** docs/PERF.md: replay each sector's opaque and shadow batches from GPU render bundles (false: encode them each frame). */
  useBundles = true;
  /**
   * docs/PERF.md frame round 5: bumped whenever a shown bundle comes, goes or is destroyed, so merged recordings
   * (settings.worldBundles) know to record again.
   */
  private shownVersion = 0;
  /** Bumped on any change of a shown exterior (the cached list the shadow pass walks). */
  private extVersion = 0;
  /** The merged shadow recording per cascade (settings.worldBundles) and where / for what it was recorded. */
  private mergedShadow: ({ bundle: GPURenderBundle; group: GPUBindGroup; version: number; epoch: number; ver: number; complete: boolean; at: number[]; radius: number; draws: number; tris: number } | undefined)[] = [];
  /** Merged recordings made (perf runs and checks): count, total and longest ms. */
  readonly mergedStats = { shadowRecords: 0, shadowRecordMs: 0, shadowRecordMaxMs: 0, encodeMs: 0 };
  /** The bundles some merged recording draws (destroying one of them, or a change within reach, records again). */
  private inMerged = new Set<GpuBundle>();
  /** The shadows' reach around the eye last used (world units). */
  private mergedReach = 0;
  private inReach(g: GpuBundle): boolean {
    return this.mergedShadow.length > 0 && boxDistanceXZ(this.camera, g.min, g.max) <= this.mergedReach + MERGE_MOVE;
  }
  /** docs/PERF.md: read / write the near-ring cache file in ready() (false: the sectors load one by one). */
  useRing = true;
  /** [lod] GPU frustum + Hi-Z occlusion culling of the batches (settings.gpuCulling); made when first switched on. */
  culler: GpuCuller | null = null;
  private culling = false;
  /** [lod] Hi-Z occlusion on top of the frustum test (false: frustum only; &occlusion=0). */
  occlusion = true;
  private lastEye: number[] | null = null;
  private lastFwd: number[] | null = null;
  /**
   * [lod] HLOD clusters of this district (settings.cityHorizon): each the merged silhouettes of CLUSTER x CLUSTER
   * sectors, drawn when all of it lies past the far exterior tier (its sectors then draw nothing of their own).
   */
  clusters: Cluster[] = [];
  private clusterOfSector = new Map<number, Cluster>();
  private horizon = false;
  /** [lod] Scenery from elsewhere (other districts' clusters, src/world/districts.ts): drawn past everything, never streamed. */
  readonly scenery: GpuBundle[] = [];
  /** [lod] Textured far LOD (settings.farTextures): the per-cluster top-down atlases and what waits to be baked. */
  far: FarAtlas | null = null;
  private farOn = false;
  /** [lod] Façades on the silhouettes' walls (settings.farFacades): the silhouettes are made with it. */
  private facOn = false;
  /** [lod] Window glow on the silhouettes (settings.farGlow). */
  private glowOn = false;
  /** [lod] The skyline bake (settings.skylineBake): far atlases for the other districts' silhouettes. */
  private skyOn = false;
  private otherFar: { metr: string; place: Placement; infos: SectorInfo[]; withSlod: Set<number>; far: FarAtlas }[] = [];
  /** [lod] Real-mesh skyline stand-ins (settings.skylineMeshes): the other districts' tallest sectors, as built. */
  private meshOn = false;
  readonly landmarks = { wanted: 0, loaded: 0, triangles: 0, bytes: 0, startedMs: 0, lastMs: 0 };
  private bakeQueue: { s: SectorState; g: GpuBundle; tries: number }[] = [];
  /** Background bakes in flight: a sector of this district (`s`) or of another one (`far` its atlas). */
  private bgBakes: { s?: SectorState; info: SectorInfo; far: FarAtlas; g?: GpuBundle; since: number }[] = [];
  private bgAt = 0;
  /** Something new is shown: give it culling records before the next pass. */
  private cullScan = true;
  private ringLoading = false;
  private disposed = false;
  private log: (s: string) => void;

  private constructor(private r: Renderer, readonly metr: string, private opts: WorldOptions) {
    this.q = resolveQuality(opts.quality);
    this.tiers = tierParams(this.q);
    this.log = opts.log ?? (() => {});
    this.updateCacheBudgets();
  }

  /** docs/PERF.md frame round 21: recompute device-aware GPU LRU caps from adapter, deviceMemory, quality, and any override. */
  private updateCacheBudgets(): void {
    const b = worldCacheBudgets(this.r.adapter, readDeviceMemoryGB(), this.q.name, this.cacheTierOverride);
    this.cacheBudgetInfo = b;
    this.extCacheMaxBytes = b.extBytes;
    this.intPartCacheMaxBytes = b.intBytes;
    this.trimExtCache();
    this.trimIntPartCache();
  }

  /** docs/PERF.md frame round 21: override the GPU LRU cache tier (`&cachetier=` / `&cachebudget=0` A/B; null restores device sizing). */
  setCacheTier(tier: WorldCacheTier | null): void {
    this.cacheTierOverride = tier;
    this.updateCacheBudgets();
  }

  /** Open a world: parse the .metr, start the workers, load the sky. Call update() every frame. */
  static async create(r: Renderer, fs: InstallFS, metrPath: string, opts: WorldOptions = {}): Promise<World> {
    const w = new World(r, metrPath, opts);
    const t0 = performance.now();
    const [infos, exec] = await Promise.all([
      opts.infos ?? (opts.store ? Promise.resolve(opts.store) : AssetStore.open(fs)).then(async (store) => parseMetr(await store.readPath(metrPath))),
      opts.executor ?? createExecutor(fs, r.supportsBC, opts),
    ]);
    w.sectors = infos.map((info) => ({
      info, d: Infinity, ext: {}, int: {}, slod: {}, extWant: -1, intWant: null, slodWant: false,
      intBoxes: undefined, intIndexPending: false, intParts: undefined, intPlanKey: undefined,
      band: undefined, planEpoch: undefined, planCl: undefined, outs: undefined, drawCluster: undefined,
    }));
    w.drawClusters = groupIntoClusters(w.sectors, DRAW_CLUSTER_SIDE).map((g) => {
      const cl: DrawCluster = {
        sectors: g.sectors,
        infoMin: g.infoMin,
        infoMax: g.infoMax,
        sceneMin: [0, 0, 0],
        sceneMax: [0, 0, 0],
        sceneSectors: [],
        sceneBundles: [],
        hasFadeIn: false,
        extMin: [0, 0, 0],
        extMax: [0, 0, 0],
        extBundles: [],
        activeSceneIdx: -1,
        activeExtIdx: -1,
      };
      for (const s of g.sectors) s.drawCluster = cl;
      return cl;
    });
    w.exec = exec;
    const [sky, slod] = await Promise.all([
      Sky.create(r, w.exec, opts.env ?? '').catch((e) => { w.log('sky: ' + (e as Error).message); return undefined; }),
      w.exec.submit('slodIndex', { type: 'slodIndex', paths: infos.map((s) => s.path.toLowerCase()) }, -1),
    ]);
    w.sky = sky;
    if (sky) { sky.fogDistance = w.q.slod; r.addDrawable(sky); }
    if (slod.type === 'slodIndex') {
      const byPath = new Map(slod.index);
      for (const s of infos) { const rid = byPath.get(s.path.toLowerCase()); if (rid !== undefined) w.slodRids.set(s.index, rid); }
    }
    r.addDrawable(w);
    w.log(`world ${metrPath.split('/').pop()}: ${infos.length} sectors, ${w.exec.size} ${w.exec instanceof WorkerPool ? 'workers' : 'in-thread executor'}, ` +
      `${w.slodRids.size} slods, sky ${sky?.tsecRid.toString(16) ?? 'none'} (${(performance.now() - t0).toFixed(0)} ms)`);
    return w;
  }

  setQuality(q: string | Partial<Quality>): void {
    this.q = resolveQuality(q);
    this.tiers = tierParams(this.q);
    this.clearExtCache();
    this.clearIntPartCache();
    this.updateCacheBudgets();
    if (this.sky) this.sky.fogDistance = this.fogFor();
    this.lastPlan = [Infinity, 0, 0];
    this.planEpoch++;
  }

  /**
   * Resolves when every sector within the near radius of `pos` shows tier 0 (or after timeoutMs). With `radius`, only
   * the near sectors within that distance of `pos` must show (docs/PERF.md: the player can move once the ground around
   * them is drawn; the rest of the near ring streams in after).
   */
  async ready(pos: ArrayLike<number>, timeoutMs = 20000, radius = Infinity): Promise<boolean> {
    const t0 = performance.now();
    const ring = Number.isFinite(radius) && this.useRing ? await this.readRing(pos, radius) : null;
    this.update(pos);
    this.readyTrace = { built: -1, staged: -1, shown: -1, samples: [], near: [], ring: this.readyTrace?.ring ?? null };
    while (performance.now() - t0 < timeoutMs) {
      const near = this.sectors.filter((s) => s.extWant === 0 && s.d <= radius);
      const t = Math.round(performance.now() - t0);
      if (this.readyTrace.built < 0 && near.every((s) => !s.ext.pending)) this.readyTrace.built = t;
      if (this.readyTrace.staged < 0 && near.every((s) => !s.ext.pending && (s.ext.staged || s.ext.shown?.tier === 0))) this.readyTrace.staged = t;
      if (this.readyTrace.staged >= 0 && this.readyTrace.samples.length < 40 && t - (this.readyTrace.samples.at(-1)?.t ?? -1e9) >= 100) {
        // docs/PERF.md: what the near sectors wait for between staged and shown (their textures)
        const keys = new Set<number | string>();
        for (const s of near) for (const k of s.ext.staged?.keys ?? []) if (!this.r.textures.has(k) && !this.missingTextures.has(k)) keys.add(k);
        let requested = 0, arrived = 0;
        for (const k of keys) { if (this.texRequested.has(k)) requested++; if (this.readyTextures.some((x) => x.key === k)) arrived++; }
        this.readyTrace.samples.push({ t, waiting: keys.size, requested, arrived, queued: this.exec.queued, running: this.exec.running, lightmaps: [...keys].filter((k) => typeof k === 'string').length, keys: keys.size <= 6 ? [...keys].map(String) : undefined } as any);
      }
      if (this.nearMissing(radius) === 0) {
        this.readyTrace.shown = t;
        if (ring && !ring.complete) setTimeout(() => this.writeRing(ring.key, radius), 3000); // after the cache writes land
        return true;
      }
      await new Promise((r) => setTimeout(r, 30));
      this.update(pos);
    }
    return false;
  }

  /**
   * docs/PERF.md: the near ring around a spawn (the sectors ready() waits for, and their textures) is one cache file,
   * read in one go and staged before the first plan; a warm load otherwise read ~6 bundles and ~100 textures as separate
   * OPFS files with everything else in flight. Written after a load that had to fetch any of it separately.
   */
  private ringKeyFor(pos: ArrayLike<number>, radius: number): string | null {
    const s = this.sectorAt(pos);
    if (!s) return null;
    const t = this.tiers[0];
    return `${this.metr.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(-40)}-${s.index}-${this.q.name}-${radius}-${t.lodDistance}-${t.propMinSize}`;
  }

  private async readRing(pos: ArrayLike<number>, radius: number): Promise<{ key: string; complete: boolean } | null> {
    const key = this.ringKeyFor(pos, radius);
    if (!key) return null;
    const t0 = performance.now();
    let res;
    // frames keep drawing meanwhile; they don't plan until the file is in (its sectors would be asked for again)
    this.ringLoading = true;
    try { res = await this.exec.submit('ringRead:' + key, { type: 'ringRead', key }, -2); } catch { return { key, complete: false }; } finally { this.ringLoading = false; }
    if (res.type !== 'ring' || this.disposed) return { key, complete: false };
    for (const t of res.textures) { this.r.textures.add(t); }
    const c = [pos[0], pos[1], pos[2]];
    let staged = 0;
    const skipped: string[] = [];
    for (const b of res.bundles) {
      const s = this.sectors.find((x) => x.info.index === b.sector);
      if (!s || b.layer !== 'ext' || b.tier !== 0) { skipped.push(`${b.sector}:${b.layer}${b.tier}:${!!s}`); continue; }
      s.d = boxDistanceXZ(c, s.info.min, s.info.max);
      if (desiredTier(s.d, this.q, -1) !== 0 || s.ext.shown?.tier === 0) { skipped.push(`${b.sector}:d${Math.round(s.d)}:${!!s.ext.shown}`); continue; }
      // a job for it (planned by a frame while the file was read) is no longer needed
      if (s.ext.pending) { this.exec.cancel(s.ext.pending.key); s.ext.pending = undefined; }
      if (s.ext.staged) { this.destroy(s.ext.staged); s.ext.staged = undefined; }
      const g = this.createGpu(b, '0');
      g.stagedAt = performance.now();
      s.ext.staged = g;
      this.built++; this.cachedN++;
      staged++;
    }
    // complete when every near sector within the radius came from the file
    let need = 0;
    for (const s of this.sectors) {
      const d = boxDistanceXZ(c, s.info.min, s.info.max);
      if (d <= radius && desiredTier(d, this.q, -1) === 0) need++;
    }
    this.readyTrace.ring = { ms: Math.round(performance.now() - t0), bundles: staged, decoded: res.bundles.length, textures: res.textures.length, need, skipped: skipped.join(' ') } as any;
    return { key, complete: need > 0 && staged >= need };
  }

  private writeRing(key: string, radius: number): void {
    if (this.disposed) return;
    const sectors: { index: number; tier: number; params: TierParams }[] = [];
    const textures = new Set<number>();
    for (const s of this.sectors) {
      const g = s.ext.shown;
      if (!g || g.tier !== 0 || s.d > radius) continue;
      sectors.push({ index: s.info.index, tier: 0, params: this.tiers[0] });
      for (const k of g.keys) if (typeof k === 'number') textures.add(k);
    }
    if (!sectors.length) return;
    this.exec.submit('ringWrite:' + key, { type: 'ringWrite', key, metr: this.metr, sectors, textures: [...textures] }, 1e9)
      .then((r) => { if (r.type === 'ring') this.log(`near-ring cache: ${r.written} parts written (${sectors.length} sectors)`); }, () => {});
  }

  /** When ready() saw the near sectors built, uploaded (staged) and shown (ms after the call). */
  readyTrace = { built: -1, staged: -1, shown: -1, samples: [] as { t: number; waiting: number; requested: number; arrived: number; queued: number; running: number }[],
    near: [] as Record<string, number | undefined>[], ring: null as null | Record<string, number> };

  /** Sectors within the near radius not yet showing tier 0 (interiors not counted). */
  nearMissing(radius = Infinity): number {
    let n = 0;
    for (const s of this.sectors) if (s.extWant === 0 && s.d <= radius && s.ext.shown?.tier !== 0) n++;
    return n;
  }

  /** Streaming: re-plan when the camera moved (or every 250 ms), upload finished work within the frame budget. */
  update(pos: ArrayLike<number>): void {
    if (this.disposed) return;
    const t0 = performance.now();
    this.camera = [pos[0], pos[1], pos[2]];
    const moved = Math.hypot(pos[0] - this.lastPlan[0], pos[2] - this.lastPlan[2]);
    const others = this.othersOn() && this.horizonOn();
    if (others && this.sceneryState === 'none') void this.loadScenery();
    if (!others && this.sceneryState !== 'none') {
      this.sceneryState = 'none';
      for (const g of this.scenery) this.destroy(g);
      this.scenery.length = 0;
    }
    this.farUpdate();
    const hz = this.horizonOn();
    if (hz !== this.horizon) {
      this.horizon = hz;
      if (!hz) for (const cl of this.clusters) cl.active = false;
      this.lastPlan = [Infinity, 0, 0];
      this.planEpoch++;
    }
    if (this.sky) this.sky.fogDistance = this.fogFor();
    if (!this.ringLoading && (moved > 150 || t0 - this.lastPlanAt > 250)) { this.plan(); this.lastPlan = [...this.camera]; this.lastPlanAt = t0; }
    this.upload();
    this.sky?.update();
    if (this.sky) for (const t of this.sky.neededTextures()) this.wantTexture(t, -1);
    this.flushTextureRequests();
    this.lastUpdateMs = performance.now() - t0;
  }

  // ------------------------------------------------------------ planning

  private plan(): void {
    const q = this.q, c = this.camera;
    this.plannedAt[0] = c[0]; this.plannedAt[1] = c[1]; this.plannedAt[2] = c[2];
    if (!this.reuseExteriors && this.extCache.size > 0) this.clearExtCache();
    if ((!this.reuseInteriorParts || !this.perPlacementInteriors) && this.intPartCache.size > 0) this.clearIntPartCache();
    // Interiors follow a camera cell (INTERIOR_CELL wide, a storey high): only placements near the camera load.
    const cell = [Math.round(c[0] / INTERIOR_CELL), Math.round(c[1] / INTERIOR_STOREY), Math.round(c[2] / INTERIOR_CELL)];
    const cellKey = cell.join('_');
    this.interiorCentre = [cell[0] * INTERIOR_CELL, cell[1] * INTERIOR_STOREY, cell[2] * INTERIOR_CELL];
    const hl = this.horizonOn();
    if (hl) this.planClusters();
    if (this.breaksFor !== q) { this.breaks = planBreaks(q, q.interior + INTERIOR_CELL); this.breaksFor = q; this.planEpoch++; }
    const epoch = this.planEpoch, skip = this.planSkip;
    let skipped = 0;
    for (const s of this.sectors) {
      const d = boxDistanceXZ(c, s.info.min, s.info.max);
      s.d = d;
      const cl = hl ? this.clusterOfSector.get(s.info.index) : undefined;
      const clState = !cl ? -1 : !cl.g ? 0 : cl.active ? 1 : 2;
      // docs/PERF.md frame round 8: a settled sector whose distance hasn't crossed a break since its last full plan
      // would plan the same wants, which it already shows: nothing to do (planLayer would return at once). Interiors
      // follow the camera's cell, so a sector within their reach is always planned.
      if (skip && s.planEpoch === epoch && s.intWant === null && s.band && d > s.band[0] && d < s.band[1] && s.planCl === clState && this.settled(s)) { skipped++; continue; }
      s.extWant = desiredTier(d, q, s.ext.shown?.tier ?? -1);
      s.intWant = q.interior > 0 && d < q.interior + INTERIOR_CELL ? cellKey : null;
      // [lod] with HLOD: every sector of a cluster that isn't drawn as one keeps its own silhouette (no gap at the edge)
      s.slodWant = this.slodRids.has(s.info.index) && (cl?.g ? !cl.active : d < (s.slod.shown ? q.slod * 1.1 : q.slod));
      this.planLayer(s, 'ext', s.extWant >= 0 ? String(s.extWant) : null, d * (1 + s.extWant));
      if (this.perPlacementInteriors) {
        this.planInteriorParts(s, d, s.intWant);
      } else {
        if (s.intParts?.size) { this.clearInteriorParts(s); s.intPlanKey = undefined; }
        this.planLayer(s, 'int', s.intWant, d + 2000);
      }
      this.planLayer(s, 'slod', s.slodWant ? '0' : null, 6000 + d * 0.3); // after the near detail, before mid tiers
      s.band = planBand(this.breaks, d); s.planEpoch = epoch; s.planCl = clState;
    }
    this.planStats.plans++; this.planStats.skipped += skipped; this.planStats.sectors += this.sectors.length;
  }

  /** docs/PERF.md frame round 8: false plans every sector every time (before that round); a test switch for A/B. */
  planSkip = true;
  /** Plans, sectors looked at and sectors skipped as settled (cumulative). */
  readonly planStats = { plans: 0, sectors: 0, skipped: 0 };
  /** Bumped when every sector must be planned again (quality, the horizon, the far atlases, a cluster built). */
  private planEpoch = 0;
  private breaks: number[] = [];
  private breaksFor: Quality | null = null;

  /** Nothing in flight, nothing staged, and each layer shows what the last plan wanted (or nothing, if nothing). */
  private settled(s: SectorState): boolean {
    const intOk = this.perPlacementInteriors
      ? (s.intWant === null && !s.intParts?.size && !s.int.shown && !s.int.staged && !s.int.pending)
      : (layerSettled(s.int, s.intWant) && !s.intParts?.size);
    return layerSettled(s.ext, s.extWant >= 0 ? TIER_NAMES[s.extWant] ?? String(s.extWant) : null) && intOk && layerSettled(s.slod, s.slodWant ? '0' : null);
  }
  private interiorCentre: [number, number, number] = [0, 0, 0];

  /** Fog end distance: the original's (the silhouette radius), the horizon, or past the other districts. */
  private fogFor(): number {
    if (!this.horizonOn()) return this.q.slod;
    return Math.max(this.q.slod, this.othersOn() ? HORIZON_OTHERS : HORIZON);
  }

  private horizonOn(): boolean { return !!this.r.settings?.settings.cityHorizon; }

  private fadeOn(): boolean { return !!this.r.settings?.settings.lodFade; }

  /** [lod] A bundle leaving: drawn fading out for FADE_MS (`keep`: it stays the sector's, just not drawn after). */
  private fadeOut(s: SectorState, g: GpuBundle, keep: boolean): void {
    (s.outs ??= []).push({ g, start: performance.now(), keep });
    this.outsSectors.add(s);
    this.extVersion++;
  }

  /** [lod] Draws a bundle dithered (fading in or out at `t`); false when its dithered pipelines aren't ready. */
  private drawFading(pass: GPURenderPassEncoder, g: GpuBundle, t: number, incoming: boolean, f: FrameContext): boolean {
    const d = this.r.device;
    if (!g.fadeBuf) {
      g.fadeBuf = d.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      g.fadeGroup = d.createBindGroup({ layout: this.r.fadeLayout, entries: [{ binding: 0, resource: { buffer: g.fadeBuf } }] });
    }
    const pipes: GPURenderPipeline[] = [];
    for (const b of g.batches) {
      if (b.blended || b.desc.decal) { pipes.push(undefined as never); continue; }
      const p = this.r.worldPipelineAsync(b.layout, b.desc, true);
      if (p instanceof Promise) return false;
      pipes.push(p);
    }
    d.queue.writeBuffer(g.fadeBuf, 0, new Float32Array([t, incoming ? 1 : 0, 0, 0]));
    pass.setBindGroup(0, f.frameGroup);
    let boundV = -1;
    g.batches.forEach((b, k) => {
      if (b.blended || b.desc.decal) return;
      pass.setPipeline(pipes[k]);
      if (boundV !== b.layout) { this.bindBuffers(pass, g, b.layout); boundV = b.layout; }
      this.bindMaterial(pass, b);
      pass.setBindGroup(b.layout === LAYOUT_PNTL ? 3 : 2, g.fadeGroup!);
      pass.drawIndexed(b.indexCount, 1, b.firstIndex, b.baseVertex);
    });
    return true;
  }

  /**
   * [lod] Textured far LOD: switching it reloads the silhouettes (they're made with or without atlas uvs); bakes two
   * queued sectors a frame, and in the background brings in the far tier of one never-baked sector at a time.
   */
  private farUpdate(): void {
    const on = !!this.r.settings?.settings.farTextures && this.sectors.length > 0;
    const fac = on && !!this.r.settings?.settings.farFacades;
    const glow = on && !!this.r.settings?.settings.farGlow;
    const sky = on && !!this.r.settings?.settings.skylineBake;
    const mesh = !!this.r.settings?.settings.skylineMeshes;
    if (mesh !== this.meshOn) {
      // the stand-ins replace silhouettes: the other districts reload with or without them
      this.meshOn = mesh;
      Object.assign(this.landmarks, { wanted: 0, loaded: 0, triangles: 0, bytes: 0, startedMs: 0, lastMs: 0 });
      if (this.sceneryState !== 'none') { this.sceneryState = 'none'; for (const g of this.scenery) this.destroy(g); this.scenery.length = 0; }
    }
    if (on !== this.farOn || fac !== this.facOn || glow !== this.glowOn || sky !== this.skyOn) {
      this.farOn = on;
      this.facOn = fac;
      this.glowOn = glow;
      this.skyOn = sky;
      // the other districts' silhouettes are made with or without their atlases: reload them
      for (const o of this.otherFar) o.far.dispose();
      this.otherFar = [];
      if (this.sceneryState !== 'none') { this.sceneryState = 'none'; for (const g of this.scenery) this.destroy(g); this.scenery.length = 0; }
      if (on && !this.far) {
        const size = this.sectors[0].info.max[0] - this.sectors[0].info.min[0] || 10000;
        const key = this.metr.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(-40);
        this.far = new FarAtlas(this.r, this.exec, key, size * CLUSTER_SIDE, this.r.lighting.flatColor);
        for (const s of this.sectors) this.far.addSector(s.info.min, s.info.max);
      }
      if (!on && this.far) { this.far.dispose(); this.far = null; }
      this.bakeQueue.length = 0;
      for (const b of this.bgBakes) if (b.g) this.destroy(b.g);
      this.bgBakes.length = 0;
      for (const s of this.sectors) {
        if (s.slod.shown) { this.destroy(s.slod.shown); s.slod.shown = undefined; this.markClusterDirty(s); }
        if (s.slod.staged) { this.destroy(s.slod.staged); s.slod.staged = undefined; }
        if (s.ext.shown && on) this.bakeQueue.push({ s, g: s.ext.shown, tries: 0 });
      }
      for (const cl of this.clusters) { if (cl.g) this.destroy(cl.g); cl.g = undefined; cl.pending = false; cl.active = false; }
      this.lastPlan = [Infinity, 0, 0];
      this.planEpoch++;
    }
    const far = this.far;
    if (!far) return;
    for (let n = 0; n < 2 && this.bakeQueue.length; n++) {
      const q = this.bakeQueue.shift()!;
      if (q.s.ext.shown !== q.g) continue; // replaced or gone
      if (!far.bake(q.g, q.s.info.min, q.s.info.max, q.g.tier, q.tries >= 60)) { q.tries++; this.bakeQueue.push(q); }
    }
    // background: the far tier of the nearest sectors never baked, BG_BAKES at a time
    const now = performance.now();
    for (const bg of [...this.bgBakes]) {
      if (!bg.g) continue;
      if (bg.far.bake(bg.g, bg.info.min, bg.info.max, 2, now - bg.since > 4000)) { this.destroy(bg.g); this.bgBakes.splice(this.bgBakes.indexOf(bg), 1); }
    }
    if (this.bgBakes.length < BG_BAKES && now - this.bgAt > 100 && this.bakeQueue.length < 4 && this.exec.queued < 32) {
      this.bgAt = now;
      // the nearest never-baked sector: of this district, or (the skyline bake) of another one, where it is placed
      let best: { s?: SectorState; info: SectorInfo; far: FarAtlas; metr: string; d: number } | null = null;
      const busy = new Set(this.bgBakes.map((b) => b.info));
      for (const s of this.sectors) {
        if (s.ext.shown || busy.has(s.info) || !this.slodRids.has(s.info.index) || far.tierOf(s.info.min[0], s.info.min[2], s.info.max[0] - s.info.min[0]) >= 0) continue;
        if (!best || s.d < best.d) best = { s, info: s.info, far, metr: this.metr, d: s.d };
      }
      const c = this.camera;
      for (const o of this.otherFar) {
        const cos = Math.cos(o.place.yaw), sin = Math.sin(o.place.yaw);
        for (const info of o.infos) {
          if (!o.withSlod.has(info.index) || busy.has(info)) continue;
          const x = (info.min[0] + info.max[0]) / 2, z = (info.min[2] + info.max[2]) / 2;
          const d = Math.hypot(x * cos - z * sin + o.place.x - c[0], x * sin + z * cos + o.place.z - c[2]);
          if (best && d >= best.d) continue;
          if (o.far.tierOf(info.min[0], info.min[2], info.max[0] - info.min[0]) >= 0) continue;
          best = { info, far: o.far, metr: o.metr, d };
        }
      }
      if (best) {
        const { s, info, metr } = best;
        const job: Job = { type: 'ext', sector: info, tier: 2, params: this.tiers[2], metr };
        const entry: World['bgBakes'][number] = { s, info, far: best.far, since: now };
        this.bgBakes.push(entry);
        const drop = () => { const i = this.bgBakes.indexOf(entry); if (i >= 0) this.bgBakes.splice(i, 1); };
        this.exec.submit('farbake:' + metr + ':' + info.index, job, 4e6).then((res) => {
          if (this.disposed || !this.bgBakes.includes(entry) || res.type !== 'bundle') { drop(); return; }
          entry.g = this.createGpu(res.bundle, 'bake');
          entry.since = performance.now();
        }, drop);
      }
    }
  }
  private othersOn(): boolean { return !!this.r.settings?.settings.otherDistricts; }
  private sceneryState: 'none' | 'loading' | 'loaded' = 'none';
  /** Bumped by every scenery load: results of an earlier one (made with other far settings) are dropped. */
  private sceneryGen = 0;

  /**
   * [lod] The other districts' silhouettes as scenery (src/world/districts.ts): their sector lists and silhouette rids
   * read once, then clustered and built in the workers at the lowest priority, moved into this district's frame.
   */
  private async loadScenery(): Promise<void> {
    this.sceneryState = 'loading';
    const gen = ++this.sceneryGen;
    const store = this.opts.store;
    if (!store) return;
    for (const o of otherDistricts(this.metr)) {
      if (this.disposed || this.sceneryState !== 'loading' || gen !== this.sceneryGen) return;
      let infos: SectorInfo[];
      try { infos = parseMetr(await store.readPath(o.metr)); } catch { continue; }
      const idx = await this.exec.submit('slodIndex:' + o.key, { type: 'slodIndex', paths: infos.map((s) => s.path.toLowerCase()) }, 2e6).catch(() => null);
      if (!idx || idx.type !== 'slodIndex' || this.disposed) continue;
      const rids = new Map(idx.index);
      const size = infos[0] ? infos[0].max[0] - infos[0].min[0] : 16000;
      // [lod] the skyline stand-ins: the LANDMARKS sectors with the tallest buildings draw their real far-tier meshes
      // (original uvs and textures) instead of silhouettes
      const tall = this.meshOn ? new Set([...infos].filter((i) => rids.has(i.path.toLowerCase())).sort((a, b) => b.max[1] - a.max[1]).slice(0, LANDMARKS)) : new Set<SectorInfo>();
      for (const info of tall) this.loadLandmark(o.metr, info, o.place, gen);
      const by = new Map<string, { info: SectorInfo; rid: number }[]>();
      for (const info of infos) {
        const rid = rids.get(info.path.toLowerCase());
        if (rid === undefined || tall.has(info)) continue;
        const id = clusterOf(info.min, size);
        (by.get(id) ?? by.set(id, []).get(id)!).push({ info, rid });
      }
      const p = o.place;
      const tag = `${Math.round(p.x)}_${Math.round(p.z)}_${Math.round((p.yaw * 180) / Math.PI)}`;
      // [lod] the skyline bake: this district's own far atlas (smaller tiles: it is always a kilometre or more away)
      let of: World['otherFar'][number] | undefined;
      if (this.skyOn) {
        const key = o.metr.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(-40);
        const far = new FarAtlas(this.r, this.exec, key, size * CLUSTER_SIDE, this.r.lighting.flatColor, { tile: 32 });
        for (const info of infos) far.addSector(info.min, info.max);
        of = { metr: o.metr, place: p, infos, withSlod: new Set(infos.filter((i) => rids.has(i.path.toLowerCase())).map((i) => i.index)), far };
        this.otherFar.push(of);
      }
      for (const [id, sectors] of by) {
        const key = `hlod-${o.metr.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(-40)}-${id}-at${tag}-v1`;
        this.exec.submit('scenery:' + o.key + id, { type: 'hlod', metr: o.metr, id: -2, key, sectors, place: p }, 2e6).then((res) => {
          if (this.disposed || this.sceneryState === 'none' || gen !== this.sceneryGen || res.type !== 'bundle' || !res.bundle.batches.length) return;
          if (of && this.otherFar.includes(of)) this.applyFar(res.bundle, of.far, p);
          this.scenery.push(this.createGpu(res.bundle, 's'));
          this.cullScan = true;
        }, () => {});
      }
    }
    if (gen === this.sceneryGen) this.sceneryState = 'loaded';
  }

  /** [lod] One skyline stand-in: the sector's far tier built in the workers, moved into this frame, drawn as scenery. */
  private loadLandmark(metr: string, info: SectorInfo, place: Placement, gen: number): void {
    const L = this.landmarks;
    if (!L.wanted) L.startedMs = performance.now();
    L.wanted++;
    const job: Job = { type: 'ext', sector: info, tier: 2, params: this.tiers[2], metr };
    this.exec.submit('landmark:' + metr + ':' + info.index, job, 1.5e6).then((res) => {
      if (this.disposed || this.sceneryState === 'none' || gen !== this.sceneryGen || res.type !== 'bundle' || !res.bundle.batches.length) return;
      const b = placeBundle(res.bundle, place);
      L.triangles += b.indices.length / 3 + b.lmIndices.length / 3;
      const g = this.createGpu(b, 'lm');
      L.bytes += (g.vbuf?.size ?? 0) + (g.ibuf?.size ?? 0) + (g.lvbuf?.size ?? 0) + (g.libuf?.size ?? 0);
      L.loaded++; L.lastMs = performance.now();
      this.scenery.push(g);
      this.cullScan = true;
    }, () => {});
  }

  /** [lod] Clusters made once, their meshes asked for at low priority; a cluster is active past the silhouette radius. */
  private planClusters(): void {
    if (!this.clusters.length && this.sectors.length) {
      const size = this.sectors[0].info.max[0] - this.sectors[0].info.min[0] || 10000;
      const by = new Map<string, Cluster>();
      for (const s of this.sectors) {
        if (!this.slodRids.has(s.info.index)) continue;
        const id = clusterOf(s.info.min, size);
        let cl = by.get(id);
        if (!cl) { cl = { id, min: [Infinity, 0, Infinity], max: [-Infinity, 0, -Infinity], sectors: [], active: false }; by.set(id, cl); }
        cl.sectors.push(s);
        for (const a of [0, 1, 2]) { cl.min[a] = Math.min(cl.min[a], s.info.min[a]); cl.max[a] = Math.max(cl.max[a], s.info.max[a]); }
        this.clusterOfSector.set(s.info.index, cl);
      }
      this.clusters = [...by.values()];
    }
    const c = this.camera, q = this.q;
    // active just past the far exterior tier: the clusters replace the per-sector silhouettes (and their streaming)
    // for everything beyond, which at 4x draw distance is most of the district
    const T = q.far * 1.1;
    for (const cl of this.clusters) {
      const d = boxDistanceXZ(c, cl.min, cl.max);
      cl.active = !!cl.g && !cl.g.compiling && d > (cl.active ? T * 0.95 : T);
      if (!cl.g && !cl.pending) {
        cl.pending = true;
        const key = `hlod-${this.metr.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(-40)}-${cl.id}-v1`;
        this.exec.submit('hlod:' + cl.id, { type: 'hlod', metr: this.metr, id: -1, key, sectors: cl.sectors.map((s) => ({ info: s.info, rid: this.slodRids.get(s.info.index)! })) }, 1e6 + d * 0.01)
          .then((res) => {
            if (this.disposed || res.type !== 'bundle') return;
            cl.g = this.createGpu(res.bundle, 'h');
            this.cullScan = true;
            this.lastPlan = [Infinity, 0, 0]; // re-plan: the cluster can take over now
            this.planEpoch++;
          }, () => { cl.pending = false; });
      }
    }
  }

  private planLayer(s: SectorState, layer: Layer, want: string | null, priority: number): void {
    const L = s[layer];
    if (want === null) {
      if (L.pending) { this.exec.cancel(L.pending.key); L.pending = undefined; }
      if (L.staged) { this.destroy(L.staged); L.staged = undefined; }
      if (L.shown) {
        // [lod] the exterior leaving: it fades out while the silhouette under it fades in
        if (layer === 'ext' && this.fadeOn()) { this.fadeOut(s, L.shown, false); if (s.slod.shown) s.slod.shown.fadeIn = performance.now(); }
        else if (layer === 'ext' && this.reuseExteriors) this.parkExterior(s.info.index, L.shown);
        else this.destroy(L.shown);
        if (L.shown && this.inMerged.has(L.shown)) this.shownVersion++;
        this.extVersion++;
        L.shown = undefined;
        this.markClusterDirty(s);
      }
      return;
    }
    if (L.shown?.variant === want && !L.staged) { if (L.pending) { this.exec.cancel(L.pending.key); L.pending = undefined; } return; }
    if (L.staged?.variant === want) return;
    if (L.pending?.variant === want) { this.exec.reprioritise(L.pending.key, priority); return; }
    if (L.pending) { this.exec.cancel(L.pending.key); L.pending = undefined; }
    const key = `${layer}:${s.info.index}`;
    const tier = layer === 'ext' ? Number(want) : 0;
    // docs/PERF.md frame round 18: if this exterior (sector, tier) was recently unloaded, restore its GPU buffers directly
    if (layer === 'ext' && this.reuseExteriors) {
      const hit = this.takeExterior(s.info.index, tier);
      if (hit) {
        if (L.staged) this.destroy(L.staged);
        hit.variant = want; hit.tier = tier; hit.fadeIn = undefined;
        hit.stagedAt = performance.now(); hit.requestedAt = undefined;
        L.staged = hit;
        this.exteriorsKept++; this.extReuseStats.cacheHit++; this.extReuseStats.bytesSaved += hit.bytes;
        return;
      }
    }
    const job: Job = layer === 'ext'
      ? { type: 'ext', sector: s.info, tier, params: this.tiers[tier], metr: this.metr }
      : layer === 'int'
        ? { type: 'int', sector: s.info, lightmaps: this.q.lightmaps, metr: this.metr, centre: this.interiorCentre,
            radius: this.q.interior, vradius: INTERIOR_VRADIUS, cell: want }
        : { type: 'slod', sector: s.info, rid: this.slodRids.get(s.info.index) ?? 0, metr: this.metr };
    const pend = { variant: want, key, at: performance.now() };
    L.pending = pend;
    this.exec.submit(key, job, priority).then((res) => {
      if (L.pending !== pend || this.disposed) return;
      L.pending = undefined;
      if (res.type === 'bundle') {
        this.readyBundles.push({ s, b: res.bundle, at: pend.at, variant: want });
        if (layer === 'ext' && want === '0' && this.readyTrace.near.length < 30) {
          const st = res.bundle.stats as unknown as Record<string, number>;
          this.readyTrace.near.push({ sector: s.info.index, ms: Math.round(performance.now() - pend.at), readMs: st.readMs, decodeMs: st.decodeMs, buildMs: Math.round(st.buildMs), bytes: st.bytes });
        }
      }
    }, (e) => {
      if (L.pending === pend) L.pending = undefined;
      if (!(e instanceof CancelledError)) this.log(`sector ${s.info.name} ${layer}: ${(e as Error).message}`);
    });
  }

  /**
   * docs/PERF.md frame round 16: stream each interior placement of sector `s` into its own GPU bundle so a camera-cell
   * step only builds/uploads newly-in-reach placements and leaves still-in-reach placements untouched on the GPU.
   */
  private planInteriorParts(s: SectorState, d: number, cellKey: string | null): void {
    if (s.int.pending || s.int.staged || s.int.shown) this.planLayer(s, 'int', null, 0);
    if (cellKey === null) {
      s.intPlanKey = undefined;
      if (s.intParts?.size) this.clearInteriorParts(s);
      return;
    }
    if (!s.info.sidi) {
      s.intBoxes = EMPTY_F32;
      return;
    }
    if (s.intBoxes === undefined) {
      if (s.intIndexPending) return;
      s.intIndexPending = true;
      const key = `intIndex:${s.info.index}`;
      this.exec.submit(key, { type: 'intIndex', sector: s.info, metr: this.metr }, d + 1500).then((res) => {
        s.intIndexPending = false;
        if (this.disposed || res.type !== 'intIndex') return;
        s.intBoxes = res.boxes;
        this.intPartStats.indexReads++;
        if (this.perPlacementInteriors && s.intWant !== null) this.planInteriorParts(s, s.d, s.intWant);
      }, (e) => {
        s.intIndexPending = false;
        if (!(e instanceof CancelledError)) this.log(`sector ${s.info.name} intIndex: ${(e as Error).message}`);
      });
      return;
    }
    const boxes = s.intBoxes;
    const n = boxes.length / 6;
    if (n === 0) return;
    const partVariant = this.q.lightmaps ? 'lm1' : 'lm0';
    const planKey = `${cellKey}|${partVariant}|${this.q.interior}`;
    if (s.intPlanKey === planKey) {
      if (s.intParts) {
        for (const L of s.intParts.values()) if (L.pending) this.exec.reprioritise(L.pending.key, d + 2000);
      }
      return;
    }
    const cellChanged = s.intPlanKey !== undefined;
    s.intPlanKey = planKey;
    const parts = s.intParts;
    for (let i = 0; i < n; i++) {
      const want = interiorNearBox(boxes, i * 6, s.info, this.interiorCentre, this.q.interior, INTERIOR_VRADIUS);
      const L = parts?.get(i);
      if (!want) {
        if (L) {
          this.releaseInteriorPart(s, L, i);
          parts!.delete(i);
          this.intPartStats.unloaded++;
        }
        continue;
      }
      if (L) {
        if (L.shown?.variant === partVariant && !L.staged) {
          if (L.pending) { this.exec.cancel(L.pending.key); L.pending = undefined; }
          if (cellChanged) this.intPartStats.kept++;
          continue;
        }
        if (L.staged?.variant === partVariant) {
          if (cellChanged) this.intPartStats.kept++;
          continue;
        }
        if (L.pending?.variant === partVariant) {
          this.exec.reprioritise(L.pending.key, d + 2000);
          continue;
        }
        if (L.pending) { this.exec.cancel(L.pending.key); L.pending = undefined; }
      }
      // docs/PERF.md frame round 20: if this placement was recently unloaded, restore its GPU buffers directly from the LRU
      if (this.reuseInteriorParts) {
        const hit = this.takeInteriorPart(s.info.index, i, partVariant);
        if (hit) {
          const slot: LayerState = L ?? {};
          if (!L) (s.intParts ??= new Map()).set(i, slot);
          if (slot.staged) this.destroy(slot.staged);
          hit.fadeIn = undefined;
          hit.stagedAt = performance.now();
          hit.requestedAt = undefined;
          slot.staged = hit;
          this.stagedIntSectors.add(s);
          this.intPartCacheStats.cacheHit++;
          this.intPartCacheStats.bytesSaved += hit.bytes;
          continue;
        }
      }
      const slot: LayerState = L ?? {};
      if (!L) (s.intParts ??= new Map()).set(i, slot);
      const key = `int:${s.info.index}:${i}`;
      const pend = { variant: partVariant, key, at: performance.now() };
      slot.pending = pend;
      this.exec.submit(key, { type: 'intPart', sector: s.info, index: i, lightmaps: this.q.lightmaps, metr: this.metr }, d + 2000).then((res) => {
        if (slot.pending !== pend || this.disposed) return;
        slot.pending = undefined;
        if (res.type === 'bundle') this.readyBundles.push({ s, b: res.bundle, at: pend.at, variant: partVariant, partIndex: i });
      }, (e) => {
        if (slot.pending === pend) slot.pending = undefined;
        if (!slot.shown && !slot.staged && !slot.pending) s.intParts?.delete(i);
        if (!(e instanceof CancelledError)) this.log(`sector ${s.info.name} int#${i}: ${(e as Error).message}`);
      });
    }
  }

  private releaseInteriorPart(s: SectorState, L: LayerState, partIndex?: number): void {
    if (L.pending) { this.exec.cancel(L.pending.key); L.pending = undefined; }
    if (L.staged) { this.destroy(L.staged); L.staged = undefined; }
    if (L.shown) {
      if (this.reuseInteriorParts && partIndex !== undefined) {
        this.parkInteriorPart(s.info.index, partIndex, L.shown);
        this.extVersion++;
      } else {
        this.destroy(L.shown);
      }
      L.shown = undefined;
      this.markClusterDirty(s);
    }
  }

  private clearInteriorParts(s: SectorState): void {
    this.stagedIntSectors.delete(s);
    if (!s.intParts) return;
    for (const [partIndex, L] of s.intParts) {
      this.releaseInteriorPart(s, L, partIndex);
      this.intPartStats.unloaded++;
    }
    s.intParts.clear();
  }

  /** docs/PERF.md frame round 20-21: park an unloaded per-placement interior GpuBundle in a device-sized LRU so re-entry needs zero upload. */
  private parkInteriorPart(sectorIndex: number, partIndex: number, g: GpuBundle): void {
    const cap = this.intPartCacheMaxBytes;
    if (g.compiling || cap <= 0 || g.bytes > cap / 2) { this.destroy(g); return; }
    const key = `${sectorIndex}:${partIndex}:${g.variant}`;
    const prev = this.intPartCache.get(key);
    if (prev) {
      this.intPartCache.delete(key);
      this.intPartCacheBytes -= prev.bytes;
      this.destroy(prev);
    }
    this.intPartCache.set(key, g);
    this.intPartCacheBytes += g.bytes;
    this.intPartCacheStats.parked++;
    this.trimIntPartCache();
  }

  private trimIntPartCache(): void {
    const cap = this.intPartCacheMaxBytes;
    while (this.intPartCache.size > 0 && (this.intPartCacheBytes > cap || this.intPartCache.size > INT_CACHE_MAX_ENTRIES)) {
      const oldestKey = this.intPartCache.keys().next().value as string;
      const oldest = this.intPartCache.get(oldestKey)!;
      this.intPartCache.delete(oldestKey);
      this.intPartCacheBytes -= oldest.bytes;
      this.intPartCacheStats.evicted++;
      this.destroy(oldest);
    }
  }

  private takeInteriorPart(sectorIndex: number, partIndex: number, variant: string): GpuBundle | undefined {
    const key = `${sectorIndex}:${partIndex}:${variant}`;
    const g = this.intPartCache.get(key);
    if (!g) return undefined;
    this.intPartCache.delete(key);
    this.intPartCacheBytes -= g.bytes;
    return g;
  }

  private clearIntPartCache(): void {
    if (!this.intPartCache.size) return;
    for (const g of this.intPartCache.values()) this.destroy(g);
    this.intPartCache.clear();
    this.intPartCacheBytes = 0;
  }

  /** docs/PERF.md frame round 18 & 21: park an unloaded exterior GpuBundle in a device-sized LRU so re-entry needs zero upload. */
  private parkExterior(sectorIndex: number, g: GpuBundle): void {
    const cap = this.extCacheMaxBytes;
    if (g.compiling || cap <= 0 || g.bytes > cap / 2) { this.destroy(g); return; }
    if (this.inMerged.has(g)) this.shownVersion++;
    const key = `${sectorIndex}:${g.tier}`;
    const prev = this.extCache.get(key);
    if (prev) {
      this.extCache.delete(key);
      this.extCacheBytes -= prev.bytes;
      this.destroy(prev);
    }
    this.extCache.set(key, g);
    this.extCacheBytes += g.bytes;
    this.extReuseStats.parked++;
    this.trimExtCache();
  }

  private trimExtCache(): void {
    const cap = this.extCacheMaxBytes;
    while (this.extCache.size > 0 && (this.extCacheBytes > cap || this.extCache.size > EXT_CACHE_MAX_ENTRIES)) {
      const oldestKey = this.extCache.keys().next().value as string;
      const oldest = this.extCache.get(oldestKey)!;
      this.extCache.delete(oldestKey);
      this.extCacheBytes -= oldest.bytes;
      this.extReuseStats.evicted++;
      this.destroy(oldest);
    }
  }

  private takeExterior(sectorIndex: number, tier: number): GpuBundle | undefined {
    const key = `${sectorIndex}:${tier}`;
    const g = this.extCache.get(key);
    if (!g) return undefined;
    this.extCache.delete(key);
    this.extCacheBytes -= g.bytes;
    return g;
  }

  private clearExtCache(): void {
    if (!this.extCache.size) return;
    for (const g of this.extCache.values()) this.destroy(g);
    this.extCache.clear();
    this.extCacheBytes = 0;
  }

  // ------------------------------------------------------------ uploads

  private upload(): void {
    const t0 = performance.now();
    let budget = this.q.uploadMBPerFrame * 2 ** 20;
    // Nearest first.
    if (this.readyBundles.length > 1) this.readyBundles.sort((a, b) => a.s.d - b.s.d);
    const partVariant = this.q.lightmaps ? 'lm1' : 'lm0';
    while (this.readyBundles.length && budget > 0) {
      const { s, b, at, variant, partIndex } = this.readyBundles.shift()!;
      let L: LayerState;
      if (partIndex !== undefined) {
        const slot = s.intParts?.get(partIndex);
        if (!slot || !this.perPlacementInteriors || s.intWant === null || variant !== partVariant) continue;
        if (slot.shown?.variant === variant || slot.staged?.variant === variant) continue;
        L = slot;
      } else {
        L = s[b.layer];
        const want = b.layer === 'ext' ? (s.extWant >= 0 ? String(s.extWant) : null) : b.layer === 'int' ? (this.perPlacementInteriors ? null : s.intWant) : (s.slodWant ? '0' : null);
        if (want !== variant) continue; // superseded while in flight
        // docs/PERF.md frame round 12: a new camera cell asks every sector in reach for its interiors again, and most come
        // back holding the same placements as what the sector shows: keep that, under the new cell, and upload nothing
        const same = b.layer === 'int' && this.reuseInteriors ? sameInterior(L, b.stats.picks) : undefined;
        if (same) { same.variant = variant; this.interiorsKept++; continue; }
        // docs/PERF.md frame round 18: a tier flip whose geometry is identical to what the sector already holds skips upload
        if (b.layer === 'ext' && this.reuseExteriors) {
          const sameExt = sameExterior(L, b.stats.hash, bundleBytes(b), b.batches.length);
          if (sameExt) {
            sameExt.tier = b.tier; sameExt.variant = variant;
            this.exteriorsKept++; this.extReuseStats.tierSame++; this.extReuseStats.bytesSaved += sameExt.bytes;
            continue;
          }
        }
      }
      const bytes = bundleBytes(b);
      budget -= bytes;
      this.built++; this.buildMs += b.stats.buildMs; if (b.stats.cached) this.cachedN++;
      if (b.layer === 'ext') { this.uploadStats.extCount++; this.uploadStats.extBytes += bytes; }
      else if (b.layer === 'int') { this.uploadStats.intCount++; this.uploadStats.intBytes += bytes; if (partIndex !== undefined) this.intPartStats.uploaded++; }
      else { this.uploadStats.slodCount++; this.uploadStats.slodBytes += bytes; }
      const g = this.createGpu(b, variant);
      if (L.staged) this.destroy(L.staged);
      g.stagedAt = performance.now();
      g.requestedAt = at;
      L.staged = g;
      if (partIndex !== undefined) this.stagedIntSectors.add(s);
    }
    while (this.readyTextures.length && budget > 0) {
      const t = this.readyTextures.shift()!;
      budget -= t.bytes;
      this.r.textures.add(t);
      this.texRequested.delete(t.key); // re-requestable after an eviction
    }
    // Promote staged bundles whose textures are resident (or that waited long enough).
    const now = performance.now();
    for (const s of this.sectors) {
      if (s.ext.staged) this.promoteLayer(s, 'ext', s.ext, now);
      if (s.int.staged) this.promoteLayer(s, 'int', s.int, now);
      if (s.slod.staged) this.promoteLayer(s, 'slod', s.slod, now);
    }
    if (this.stagedIntSectors.size) {
      for (const s of this.stagedIntSectors) {
        let any = false;
        if (s.intParts) {
          for (const L of s.intParts.values()) {
            if (L.staged) { this.promoteLayer(s, 'int', L, now); if (L.staged) any = true; }
          }
        }
        if (!any) this.stagedIntSectors.delete(s);
      }
    }
    if (this.r.textures.evict(this.q.textureBudgetMB * 2 ** 20)) this.r.pruneGroups();
    this.lastUploadMs = performance.now() - t0;
  }

  private promoteLayer(s: SectorState, layer: Layer, L: LayerState, now: number): void {
    const g = L.staged;
    if (!g) return;
    const done = g.keys.every((k) => this.r.textures.has(k) || this.missingTextures.has(k));
    if (g.compiling) return;
    if (!done && now - g.stagedAt! < STAGE_TIMEOUT_MS) return;
    // [lod] cross-fade: the old tier (or the silhouette the exterior replaces) fades out as this one fades in
    if (this.fadeOn() && layer !== 'int') {
      if (L.shown) this.fadeOut(s, L.shown, false);
      else if (layer === 'ext' && s.slod.shown) this.fadeOut(s, s.slod.shown, true);
      if (L.shown || layer === 'ext' || !s.ext.shown) g.fadeIn = now;
    } else if (L.shown) {
      if (layer === 'ext' && this.reuseExteriors) this.parkExterior(s.info.index, L.shown);
      else this.destroy(L.shown);
    }
    L.shown = g; L.staged = undefined; g.stagedAt = undefined;
    this.cullScan = true;
    this.extVersion++;
    this.markClusterDirty(s);
    if (this.inReach(g)) this.shownVersion++;
    if (this.far && layer === 'ext') this.bakeQueue.push({ s, g, tries: 0 });
    const req = g.requestedAt;
    if (req !== undefined) { this.latencies.push(now - req); if (this.latencies.length > 400) this.latencies.shift(); }
  }

  /**
   * [lod] Silhouettes onto a far atlas: with façades (settings.farFacades) walls take their sector's side view (the
   * mesh is de-indexed: the batches are renumbered); the far style, with the window glow when settings.farGlow.
   * `place`: another district's silhouettes, moved into this frame by it.
   */
  private applyFar(b: SectorBundle, far: FarAtlas, place?: Placement): void {
    const m = far.mapSilhouette(b, this.facOn, place);
    if (m.indices !== b.indices) {
      let first = 0;
      b.batches = b.batches.map((x) => { const y = { ...x, firstIndex: first, baseVertex: 0 }; first += x.indexCount; return y; });
    }
    b.vertices = m.vertices; b.indices = m.indices;
    b.styles = [this.glowOn ? FAR_GLOW_STYLE : FAR_STYLE];
    b.batches = b.batches.map((x) => ({ ...x, style: 0, texture: m.rid }));
  }

  /** [lod] The other districts' far atlases: baked tiles and bakes, for the harness. */
  get farOthers(): { metr: string; tiles: number; bakes: number; atlases: number; sectors: number }[] {
    return this.otherFar.map((o) => ({ metr: o.metr, tiles: o.far.bakedTiles, bakes: o.far.stats.bakes, atlases: o.far.stats.atlases, sectors: o.withSlod.size }));
  }

  private createGpu(b: SectorBundle, variant: string): GpuBundle {
    const d = this.r.device;
    // [lod] textured far LOD: this district's silhouettes (per sector and clusters) sample their cluster's atlas
    if (this.far && b.layer === 'slod' && variant !== 's' && b.batches.length) this.applyFar(b, this.far);
    const buf = (data: ArrayBufferView, usage: number) => {
      if (!data.byteLength) return undefined;
      const x = d.createBuffer({ size: (data.byteLength + 3) & ~3, usage: usage | GPUBufferUsage.COPY_DST });
      d.queue.writeBuffer(x, 0, data.buffer, data.byteOffset, data.byteLength);
      return x;
    };
    // docs/PERF.md frame round 11: every field a bundle or batch gets later is there from the start, in one order, so
    // all of them share one object shape and the per-frame loops (draw, shadows, upload) read them monomorphically
    const g: GpuBundle = {
      layer: b.layer, tier: b.tier, variant,
      vbuf: buf(b.vertices, GPUBufferUsage.VERTEX), ibuf: buf(b.indices, GPUBufferUsage.INDEX),
      lvbuf: buf(b.lmVertices, GPUBufferUsage.VERTEX), libuf: buf(b.lmIndices, GPUBufferUsage.INDEX),
      batches: [], bytes: bundleBytes(b), keys: [], min: b.min, max: b.max, triangles: b.stats.triangles,
      stagedAt: undefined, compiling: undefined, rb: undefined, sb: undefined, special: undefined, fadeIn: undefined,
      fadeBuf: undefined, fadeGroup: undefined, slot0: undefined, cullCount: undefined, requestedAt: undefined,
      picks: b.stats.picks, hash: b.stats.hash,
    };
    this.r.bufferBytes += g.bytes;
    for (const x of b.batches) {
      const style = b.styles[x.style];
      const blended = style.blend !== 'opaque' && style.blend !== 'alphaTest';
      g.batches.push(newGpuBatch(x, style, blended));
      const gb = g.batches[g.batches.length - 1];
      const p = this.r.worldPipelineAsync(x.layout, style);
      if (p instanceof Promise) { g.compiling = (g.compiling ?? 0) + 1; p.then((pl) => { gb.pipeline = pl; g.compiling!--; }); }
      else gb.pipeline = p;
    }
    // Blended last within the bundle; opaque grouped by pipeline then texture.
    g.batches.sort((a, c) => Number(a.blended) - Number(c.blended) || a.style - c.style || a.texture - c.texture);
    const { textures, lightmaps } = bundleTextures(b);
    g.keys = [...textures, ...lightmaps];
    this.r.textures.retain(g.keys);
    const prio = boxDistanceXZ(this.camera, b.min, b.max);
    for (const k of g.keys) this.wantTexture(k, prio);
    // Drop the CPU copies now (the bundle object is discarded by the caller).
    b.vertices = b.lmVertices = new Float32Array(0); b.indices = b.lmIndices = new Uint32Array(0);
    return g;
  }

  private destroy(g: GpuBundle): void {
    this.extVersion++;
    if (this.inMerged.has(g)) this.shownVersion++; // a merged recording references its buffers: record again
    for (const x of [g.vbuf, g.ibuf, g.lvbuf, g.libuf]) x?.destroy();
    this.r.bufferBytes -= g.bytes;
    this.r.textures.release(g.keys);
    g.batches = [];
    g.rb = undefined; g.sb = undefined; g.special = undefined;
    g.fadeBuf?.destroy(); g.fadeBuf = undefined; g.fadeGroup = undefined;
    if (g.slot0 !== undefined && this.culler) { this.culler.release(g.slot0, g.cullCount ?? 0); g.slot0 = undefined; }
  }

  /** [lod] Records for a bundle's batches in the culler (their world boxes and draw arguments). */
  private register(g: GpuBundle) {
    const cull = this.culler!;
    this.regVersion++;
    g.cullCount = g.batches.length;
    g.slot0 = cull.allocate(g.cullCount);
    g.batches.forEach((b, k) => cull.set(g.slot0! + k, b.indexCount, b.firstIndex, b.baseVertex, b.min, b.max));
  }

  /**
   * [lod] Before the scene pass: GPU culling when settings.gpuCulling is on. Occlusion is off for a frame after a camera
   * cut (moved more than 400 units or turned more than ~10 degrees since the last frame), so it never shows a hole.
   */
  encodeCompute(enc: GPUCommandEncoder, c: ComputeContext): void {
    const want = !!this.r.settings?.settings.gpuCulling && this.useBundles;
    if (want && !this.culler) { this.culler = new GpuCuller(this.r.device); this.cullScan = true; }
    this.culling = want;
    if (!want || !this.culler) { this.lastEye = null; return; }
    const n = c.planes[4];
    const len = Math.hypot(n[0], n[1], n[2]) || 1;
    const fwd = [n[0] / len, n[1] / len, n[2] / len];
    let cut = !this.lastEye || !this.lastFwd;
    if (!cut) {
      const moved = Math.hypot(c.eye[0] - this.lastEye![0], c.eye[1] - this.lastEye![1], c.eye[2] - this.lastEye![2]);
      const turn = fwd[0] * this.lastFwd![0] + fwd[1] * this.lastFwd![1] + fwd[2] * this.lastFwd![2];
      cut = moved > 400 || turn < 0.985;
    }
    if (cut) this.culler.stats.cuts++;
    if (this.cullScan) {
      this.cullScan = false;
      const check = (g: GpuBundle | undefined) => {
        if (!g || g.slot0 !== undefined || !g.batches.length) return;
        if (g.compiling) { this.cullScan = true; return; } // its pipelines first
        this.register(g);
      };
      for (const s of this.sectors) {
        check(s.ext.shown); check(s.int.shown); check(s.slod.shown);
        if (s.intParts) for (const L of s.intParts.values()) check(L.shown);
      }
      for (const cl of this.clusters) check(cl.g);
      for (const g of this.scenery) check(g);
    }
    this.lastEye = [...c.eye]; this.lastFwd = fwd;
    this.culler.encode(enc, { viewProj: c.viewProj, prevViewProj: c.prevViewProj, planes: c.planes, depth: c.depth, occlusion: !cut && this.occlusion });
  }

  private wantTexture(k: number | string, priority: number): void {
    if (this.r.textures.has(k) || this.texRequested.has(k)) return;
    const p = this.texWant.get(k);
    if (p === undefined || priority < p) this.texWant.set(k, priority);
  }

  private flushTextureRequests(): void {
    if (!this.texWant.size) return;
    const all = [...this.texWant.entries()].sort((a, b) => a[1] - b[1]);
    this.texWant.clear();
    const rids = all.filter(([k]) => typeof k === 'number');
    const lms = all.filter(([k]) => typeof k === 'string');
    const send = (list: [number | string, number][], type: 'textures' | 'lightmaps') => {
      for (let i = 0; i < list.length; i += TEX_BATCH) {
        const chunk = list.slice(i, i + TEX_BATCH);
        const keys = chunk.map(([k]) => k);
        for (const k of keys) this.texRequested.add(k);
        const job: Job = type === 'textures' ? { type, rids: keys as number[] } : { type, keys: keys as string[] };
        // docs/PERF.md: a quarter of the distance, so the textures of the near tier (which gate ready() and the bundles'
        // promotion) come before the far silhouettes (6000 + 0.3 d) and the mid tiers; d + 500 left the last of them
        // waiting ~1.5 s behind ~400 slod jobs on a warm load.
        this.exec.submit(`${type}:${keys[0]}:${keys.length}:${i}`, job, chunk[0][1] * 0.25 + 100).then((res) => {
          if (res.type !== 'textures' || this.disposed) return;
          const got = new Set(res.textures.map((t) => t.key));
          this.readyTextures.push(...res.textures);
          // Missing / undecodable: mark as resident-equivalent so staged bundles stop waiting.
          for (const k of keys) if (!got.has(k)) this.missingTextures.add(k);
        }, () => { for (const k of keys) this.texRequested.delete(k); });
      }
    };
    send(rids, 'textures');
    send(lms, 'lightmaps');
  }
  private missingTextures = new Set<number | string>();

  // ------------------------------------------------------------ drawing

  /** Opaque and alpha-tested geometry; collects blended batches for drawTransparent. */
  /** docs/PERF.md frame round 11: draw's per-frame lists, reused. */
  private markClusterDirty(s: SectorState): void {
    if (s.drawCluster) this.dirtyClusters.add(s.drawCluster);
  }

  /** docs/PERF.md frame round 17: incrementally update only dirty 2x2 clusters (O(1) per changed sector). */
  private ensureDrawClusters(): void {
    if (this.dirtyClusters.size === 0) return;
    for (const cl of this.dirtyClusters) {
      this.clusterCullStats.rebuilds++;
      cl.sceneSectors.length = 0;
      cl.sceneBundles.length = 0;
      cl.extBundles.length = 0;
      cl.hasFadeIn = false;
      let sMin0 = Infinity, sMin1 = Infinity, sMin2 = Infinity;
      let sMax0 = -Infinity, sMax1 = -Infinity, sMax2 = -Infinity;
      let eMin0 = Infinity, eMin1 = Infinity, eMin2 = Infinity;
      let eMax0 = -Infinity, eMax1 = -Infinity, eMax2 = -Infinity;
      const secs = cl.sectors;
      for (let si = 0; si < secs.length; si++) {
        const s = secs[si];
        let hasScene = false;
        const ext = s.ext.shown;
        const vis = ext ?? s.slod.shown;
        if (vis && vis.batches.length > 0) {
          hasScene = true;
          cl.sceneBundles.push(vis);
          const mn = vis.min, mx = vis.max;
          if (mn[0] < sMin0) sMin0 = mn[0]; if (mn[1] < sMin1) sMin1 = mn[1]; if (mn[2] < sMin2) sMin2 = mn[2];
          if (mx[0] > sMax0) sMax0 = mx[0]; if (mx[1] > sMax1) sMax1 = mx[1]; if (mx[2] > sMax2) sMax2 = mx[2];
          if (vis.fadeIn !== undefined) cl.hasFadeIn = true;
        }
        const intB = s.int.shown;
        if (intB && intB.batches.length > 0) {
          hasScene = true;
          cl.sceneBundles.push(intB);
          const mn = intB.min, mx = intB.max;
          if (mn[0] < sMin0) sMin0 = mn[0]; if (mn[1] < sMin1) sMin1 = mn[1]; if (mn[2] < sMin2) sMin2 = mn[2];
          if (mx[0] > sMax0) sMax0 = mx[0]; if (mx[1] > sMax1) sMax1 = mx[1]; if (mx[2] > sMax2) sMax2 = mx[2];
        }
        if (s.intParts?.size) {
          for (const L of s.intParts.values()) {
            const g = L.shown;
            if (g && g.batches.length > 0) {
              hasScene = true;
              cl.sceneBundles.push(g);
              const mn = g.min, mx = g.max;
              if (mn[0] < sMin0) sMin0 = mn[0]; if (mn[1] < sMin1) sMin1 = mn[1]; if (mn[2] < sMin2) sMin2 = mn[2];
              if (mx[0] > sMax0) sMax0 = mx[0]; if (mx[1] > sMax1) sMax1 = mx[1]; if (mx[2] > sMax2) sMax2 = mx[2];
            }
          }
        }
        if (hasScene) cl.sceneSectors.push(s);
        if (ext && ext.batches.length > 0) {
          cl.extBundles.push(ext);
          const mn = ext.min, mx = ext.max;
          if (mn[0] < eMin0) eMin0 = mn[0]; if (mn[1] < eMin1) eMin1 = mn[1]; if (mn[2] < eMin2) eMin2 = mn[2];
          if (mx[0] > eMax0) eMax0 = mx[0]; if (mx[1] > eMax1) eMax1 = mx[1]; if (mx[2] > eMax2) eMax2 = mx[2];
        }
      }
      if (cl.sceneBundles.length > 0) {
        cl.sceneMin[0] = sMin0; cl.sceneMin[1] = sMin1; cl.sceneMin[2] = sMin2;
        cl.sceneMax[0] = sMax0; cl.sceneMax[1] = sMax1; cl.sceneMax[2] = sMax2;
        if (cl.activeSceneIdx < 0) {
          cl.activeSceneIdx = this.activeClusters.length;
          this.activeClusters.push(cl);
        }
      } else if (cl.activeSceneIdx >= 0) {
        const last = this.activeClusters.pop()!;
        if (last !== cl) { this.activeClusters[cl.activeSceneIdx] = last; last.activeSceneIdx = cl.activeSceneIdx; }
        cl.activeSceneIdx = -1;
      }
      if (cl.extBundles.length > 0) {
        cl.extMin[0] = eMin0; cl.extMin[1] = eMin1; cl.extMin[2] = eMin2;
        cl.extMax[0] = eMax0; cl.extMax[1] = eMax1; cl.extMax[2] = eMax2;
        if (cl.activeExtIdx < 0) {
          cl.activeExtIdx = this.activeExtClusters.length;
          this.activeExtClusters.push(cl);
        }
      } else if (cl.activeExtIdx >= 0) {
        const last = this.activeExtClusters.pop()!;
        if (last !== cl) { this.activeExtClusters[cl.activeExtIdx] = last; last.activeExtIdx = cl.activeExtIdx; }
        cl.activeExtIdx = -1;
      }
    }
    this.dirtyClusters.clear();
  }

  private drawScratch: GpuBundle[] = [];
  private insideScratch: GpuBundle[] = [];
  private recordedScratch: GPURenderBundle[] = [];
  private visibleScratch: GpuBundle[] = [];
  private fadingScratch: { g: GpuBundle; t: number; incoming: boolean }[] = [];
  /** docs/PERF.md frame round 13: false walks the sectors every frame (before that round); a test switch for A/B. */
  reuseDraw = true;
  /** docs/PERF.md frame round 14: false replays each sector's recording separately while still; a test switch for A/B. */
  mergeDraw = true;
  /** Frames whose sectors' part of the draw came from the last frame's or its merged recording (cumulative). */
  readonly drawReuse = { reused: 0, walked: 0, merged: 0, mergeRecords: 0, mergeStarted: 0, mergeDiscarded: 0, mergeMs: 0, mergeMaxMs: 0 };
  /**
   * docs/PERF.md frame round 13: what the sectors' part of the last draw produced (the recordings to replay, the blended
   * and decal batches, the counts) and what it depended on. While none of that changed, the next draw uses it as it is.
   * Round 14: once a memo has held unchanged for SCENE_MERGE_SETTLE_MS, `visible`'s opaque batches and `decal`'s batches
   * are encoded incrementally into one `merged` recording so executeBundles replays 1 bundle instead of ~220 + decals.
   */
  private memo = {
    ok: false, vp: new Float32Array(16), version: -1, reg: -1, maxD: 0, horizon: 0, baseKey: '', cullKey: '', group: null as GPUBindGroup | null,
    epoch: -1, texVer: -1, decals: true, recorded: [] as GPURenderBundle[], visible: [] as GpuBundle[],
    blended: [] as { b: GpuBatch; g: GpuBundle; d: number }[],
    decal: [] as { b: GpuBatch; g: GpuBundle }[], draws: 0, tris: 0,
    since: 0, merged: null as GPURenderBundle | null, decalDraws: 0, decalTris: 0,
    building: null as { enc: GPURenderBundleEncoder; next: number; state: SceneMergeState } | null,
  };
  private readonly ensureMaterialBound = (b: GpuBatch) => this.ensureMaterial(b);
  /** Bumped when a bundle gets its GPU-culling records (its scene recording's key changes). */
  private regVersion = 0;
  /** draw()'s running counts while it walks a list (drawList adds to them). */
  private dc = { draws: 0, tris: 0, direct: false };

  draw(f: FrameContext): void {
    const pass = f.pass;
    const maxD = Math.max(this.q.far, this.q.slod) * this.q.lodBias * 1.2;
    this.blendedList.length = 0;
    this.decalList.length = 0;
    const decals = this.r.settings?.settings.shadowDecals !== false;
    const dc = this.dc;
    dc.draws = 0; dc.tris = 0;
    pass.setBindGroup(0, f.frameGroup);
    const recorded = this.recordedScratch;
    recorded.length = 0;
    // docs/PERF.md frame round 11: one reused list of the bundles to draw (it was an array per sector per frame), and
    // the scene bundles' key made once per frame (it was a string per shown sector)
    const list = this.drawScratch;
    list.length = 0;
    const baseKey = this.r.sceneBundleKey(), cullKey = this.culling && this.culler ? baseKey + '|c' + this.culler.generation : baseKey;
    const now = performance.now();
    const fading = this.fadingScratch;
    fading.length = 0;
    let mergedDecals = false;
    // docs/PERF.md frame round 13: standing still, the sectors' part of the draw comes out the same frame after frame.
    // It is reused while the view (unjittered), the shown bundles, the GPU-culling records, the recordings' key and
    // group, and the textures are unchanged, and the last walk had no fades and drew everything from recordings.
    const m = this.memo, t = this.r.textures, vp = f.viewProjNoJitter, hz = this.horizon ? 1 : 0;
    if (this.reuseDraw && this.useBundles && m.ok && m.version === this.extVersion && m.reg === this.regVersion && m.maxD === maxD && m.horizon === hz
      && m.baseKey === baseKey && m.cullKey === cullKey && m.group === f.frameGroup && m.epoch === t.epoch && m.texVer === t.version && m.decals === decals
      && sameMatrix(m.vp, vp)) {
      // docs/PERF.md frame round 14: once still for SCENE_MERGE_SETTLE_MS, merge the sectors' ~220 recordings + decals into one
      if (this.mergeDraw && !m.merged && (m.visible.length > 1 || m.decal.length > 0) && sceneMergeReady(m.since, now)) this.stepSceneMerge(f);
      if (this.mergeDraw && m.merged) {
        recorded.push(m.merged);
        mergedDecals = true;
        this.drawReuse.merged++;
      } else {
        for (let i = 0; i < m.recorded.length; i++) recorded.push(m.recorded[i]);
        for (let i = 0; i < m.decal.length; i++) this.decalList.push(m.decal[i]);
      }
      for (let i = 0; i < m.blended.length; i++) this.blendedList.push(m.blended[i]);
      dc.draws = m.draws; dc.tris = m.tris;
      this.drawReuse.reused++;
    } else {
      if (m.building) this.drawReuse.mergeDiscarded++;
      m.merged = null; m.building = null; m.since = now; m.decalDraws = 0; m.decalTris = 0;
      let outs = false;
      dc.direct = false;
      this.visibleScratch.length = 0;
      if (this.clusterCull) {
        // Tick active outgoing cross-fades (tracked in outsSectors so idle frames never scan all 1,500 sectors)
        if (this.outsSectors.size) {
          for (const s of this.outsSectors) {
            if (!s.outs?.length) { this.outsSectors.delete(s); continue; }
            s.outs = s.outs.filter((o) => {
              const t = (now - o.start) / FADE_MS;
              if (t >= 1 || !o.g.batches.length) { if (!o.keep) this.destroy(o.g); return false; }
              if (aabbVisible(f.planes, o.g.min, o.g.max)) fading.push({ g: o.g, t, incoming: false });
              return true;
            });
            if (s.outs.length) outs = true;
            else this.outsSectors.delete(s);
          }
        }
        this.ensureDrawClusters();
        const active = this.activeClusters;
        const cs = this.clusterCullStats;
        const hzOn = this.horizon;
        const lp = this.plannedAt;
        const hasPlan = this.planStats.plans > 0;
        const insideList = this.insideScratch;
        insideList.length = 0;
        for (let ci = 0; ci < active.length; ci++) {
          const cl = active[ci];
          if (!hzOn && hasPlan && boxDistanceXZ(lp, cl.infoMin, cl.infoMax) > maxD) { cs.sceneCulled++; continue; }
          const cls = aabbClassify(f.planes, cl.sceneMin, cl.sceneMax);
          if (cls === 0) { cs.sceneCulled++; continue; }
          const allIn = cls === 2;
          if (allIn) cs.sceneInside++; else cs.sceneIntersect++;
          if (!cl.hasFadeIn && (hzOn || (hasPlan && maxBoxDistanceXZ(lp, cl.infoMin, cl.infoMax) <= maxD))) {
            this.drawList(f, cl.sceneBundles, decals, baseKey, cullKey, this.visibleScratch, allIn);
          } else {
            const target = allIn ? insideList : list;
            let stillFading = false;
            const secs = cl.sceneSectors;
            for (let si = 0; si < secs.length; si++) {
              const s = secs[si];
              if (s.d > maxD && !hzOn) continue;
              const vis = s.ext.shown ?? s.slod.shown;
              if (vis && vis.batches.length > 0) {
                if (vis.fadeIn !== undefined) {
                  const t = (now - vis.fadeIn) / FADE_MS;
                  if (t < 1) {
                    stillFading = true;
                    if (allIn || aabbVisible(f.planes, vis.min, vis.max)) fading.push({ g: vis, t, incoming: true });
                  } else {
                    vis.fadeIn = undefined;
                    target.push(vis);
                  }
                } else {
                  target.push(vis);
                }
              }
              if (s.int.shown && s.int.shown.batches.length > 0) target.push(s.int.shown);
              if (s.intParts?.size) {
                for (const L of s.intParts.values()) if (L.shown && L.shown.batches.length > 0) target.push(L.shown);
              }
            }
            if (!stillFading) cl.hasFadeIn = false;
          }
        }
        if (list.length) this.drawList(f, list, decals, baseKey, cullKey, this.visibleScratch, false);
        if (insideList.length) this.drawList(f, insideList, decals, baseKey, cullKey, this.visibleScratch, true);
      } else {
        for (const s of this.sectors) {
          // [lod] cross-fades: bundles leaving draw fading out until FADE_MS; then they go (or stay, unseen, if kept)
          if (s.outs?.length) {
            s.outs = s.outs.filter((o) => {
              const t = (now - o.start) / FADE_MS;
              if (t >= 1 || !o.g.batches.length) { if (!o.keep) this.destroy(o.g); return false; }
              if (aabbVisible(f.planes, o.g.min, o.g.max)) fading.push({ g: o.g, t, incoming: false });
              return true;
            });
            if (s.outs.length) outs = true;
            else this.outsSectors.delete(s);
          }
          if (s.d > maxD && !this.horizon) continue;
          const ext = s.ext.shown;
          const vis = ext ?? s.slod.shown;
          if (vis) {
            const t = vis.fadeIn !== undefined ? (now - vis.fadeIn) / FADE_MS : 1;
            if (t < 1 && aabbVisible(f.planes, vis.min, vis.max)) fading.push({ g: vis, t, incoming: true });
            else list.push(vis);
          }
          if (s.int.shown) list.push(s.int.shown);
          if (s.intParts?.size) {
            for (const L of s.intParts.values()) if (L.shown) list.push(L.shown);
          }
        }
        this.drawList(f, list, decals, baseKey, cullKey, this.visibleScratch);
      }
      this.drawReuse.walked++;
      m.ok = !dc.direct && !outs && !fading.length;
      if (m.ok) {
        m.vp.set(vp); m.version = this.extVersion; m.reg = this.regVersion; m.maxD = maxD; m.horizon = hz; m.baseKey = baseKey; m.cullKey = cullKey;
        m.group = f.frameGroup; m.epoch = t.epoch; m.texVer = t.version; m.decals = decals;
        m.recorded.length = 0; for (let i = 0; i < recorded.length; i++) m.recorded.push(recorded[i]);
        m.visible.length = 0; for (let i = 0; i < this.visibleScratch.length; i++) m.visible.push(this.visibleScratch[i]);
        m.blended.length = 0; for (let i = 0; i < this.blendedList.length; i++) m.blended.push(this.blendedList[i]);
        m.decal.length = 0; for (let i = 0; i < this.decalList.length; i++) m.decal.push(this.decalList[i]);
        m.draws = dc.draws; m.tris = dc.tris;
      }
    }
    // [lod] the district's far clusters and the other districts' silhouettes (a few: walked every frame)
    list.length = 0;
    if (this.horizon) for (const cl of this.clusters) if (cl.active && cl.g) list.push(cl.g);
    for (const g of this.scenery) if (!g.compiling) list.push(g);
    if (list.length) this.drawList(f, list, decals, baseKey, cullKey);
    let draws = dc.draws, tris = dc.tris;
    let curPipe: GPURenderPipeline | undefined;
    // [lod] the cross-fading bundles, dithered (a fade whose pipelines are still compiling: incoming drawn plainly)
    for (const fd of fading) {
      if (this.drawFading(pass, fd.g, fd.t, fd.incoming, f)) { draws += fd.g.batches.length; continue; }
      if (fd.incoming) {
        let boundV = -1;
        for (const b of fd.g.batches) {
          if (b.blended || b.desc.decal || !b.pipeline) continue;
          pass.setPipeline(b.pipeline);
          if (boundV !== b.layout) { this.bindBuffers(pass, fd.g, b.layout); boundV = b.layout; }
          this.bindMaterial(pass, b);
          pass.drawIndexed(b.indexCount, 1, b.firstIndex, b.baseVertex);
        }
      }
    }
    if (fading.length) { pass.setBindGroup(0, f.frameGroup); curPipe = undefined; }
    if (recorded.length) {
      pass.executeBundles(recorded);
      // executeBundles leaves the pass state unset: what follows (decals, other drawables) binds group 0 again
      pass.setBindGroup(0, f.frameGroup);
      curPipe = undefined;
    }
    // [world8] decals onto the ground just drawn (depth-tested, no depth write), before anything transparent
    let dTris = mergedDecals ? m.decalTris : 0;
    const dBatches = mergedDecals ? m.decal.length : 0;
    if (mergedDecals) { draws += m.decalDraws; tris += m.decalTris; }
    let curG: GpuBundle | undefined;
    for (const { b, g } of this.decalList) {
      if (!b.pipeline) continue;
      if (b.pipeline !== curPipe) { pass.setPipeline(b.pipeline); curPipe = b.pipeline; }
      if (g !== curG) { this.bindBuffers(pass, g, b.layout); curG = g; }
      this.bindMaterial(pass, b);
      pass.drawIndexed(b.indexCount, 1, b.firstIndex, b.baseVertex);
      draws++; tris += b.indexCount / 3; dTris += b.indexCount / 3;
    }
    this.decalStats.batches = dBatches + this.decalList.length;
    this.decalStats.triangles = dTris;
    this.drawn.drawCalls = draws;
    this.drawn.triangles = tris;
    f.stats.drawCalls += draws; f.stats.triangles += tris;
  }

  /**
   * docs/PERF.md frame round 14: encode the next SCENE_MERGE_STEP bundles of `memo.visible` into one render bundle;
   * once every visible bundle is encoded, a final step appends `memo.decal` and calls `finish()` so `finish()` never
   * stacks on top of a bundle-encoding chunk.
   */
  private stepSceneMerge(f: FrameContext): void {
    const m = this.memo;
    const t0 = performance.now();
    let b = m.building;
    if (!b) {
      const enc = this.r.device.createRenderBundleEncoder(this.r.sceneBundleDescriptor());
      enc.setBindGroup(0, f.frameGroup);
      b = m.building = { enc, next: 0, state: { pipe: undefined, mg: undefined, lg: undefined } };
      this.drawReuse.mergeStarted++;
    }
    if (b.next < m.visible.length) {
      const stop = Math.min(m.visible.length, b.next + SCENE_MERGE_STEP);
      recordSceneRange(b.enc, m.visible, b.next, stop, b.state, this.culling ? this.culler : null, bindBundleBuffers, this.ensureMaterialBound);
      b.next = stop;
    } else {
      const dd = m.decal.length ? recordDecalList(b.enc, m.decal, b.state, bindBundleBuffers, this.ensureMaterialBound) : { draws: 0, tris: 0 };
      m.decalDraws = dd.draws; m.decalTris = dd.tris;
      m.merged = b.enc.finish();
      m.building = null;
      this.drawReuse.mergeRecords++;
    }
    const stepMs = performance.now() - t0;
    this.drawReuse.mergeMs += stepMs;
    if (stepMs > this.drawReuse.mergeMaxMs) this.drawReuse.mergeMaxMs = stepMs;
  }

  /**
   * The bundles of `list` that are in view: replayed from their scene recordings (collected into recordedScratch), their
   * blended and decal batches collected, or drawn batch by batch while they can't be recorded (dc.direct).
   */
  private drawList(f: FrameContext, list: GpuBundle[], decals: boolean, baseKey: string, cullKey: string, visible?: GpuBundle[], skipCull = false): void {
    const pass = f.pass, eye = f.eye, recorded = this.recordedScratch, dc = this.dc;
    let curPipe: GPURenderPipeline | undefined;
    for (let i = 0; i < list.length; i++) {
      const g = list[i];
      if (!g.batches.length) continue;
      if (!skipCull && !aabbVisible(f.planes, g.min, g.max)) continue;
      const many = !skipCull && g.batches.length > 4;
      const rb = this.useBundles && !g.compiling ? this.sceneBundle(g, f, this.culling && g.slot0 !== undefined ? cullKey : baseKey) : null;
      if (rb) {
        // docs/PERF.md: the opaque batches replay from the bundle; only the blended and decal ones are walked
        recorded.push(rb.bundle); dc.draws += rb.draws; dc.tris += rb.tris;
        if (visible && rb.draws > 0) visible.push(g);
        const spec = g.special!;
        for (let k = 0; k < spec.length; k++) {
          const b = spec[k];
          if (many && !aabbVisible(f.planes, b.min, b.max)) continue;
          if (b.desc.decal) { if (decals) this.decalList.push({ b, g }); continue; }
          this.blendedList.push({ b, g, d: dist2(eye, b.centre) });
        }
        continue;
      }
      dc.direct = true;
      let boundV: number = -1;
      for (const b of g.batches) {
        if (many && !aabbVisible(f.planes, b.min, b.max)) continue;
        if (b.desc.decal) { if (decals) this.decalList.push({ b, g }); continue; }
        if (b.blended) { this.blendedList.push({ b, g, d: dist2(eye, b.centre) }); continue; }
        if (b.pipeline !== curPipe) { pass.setPipeline(b.pipeline!); curPipe = b.pipeline; }
        if (boundV !== b.layout) { this.bindBuffers(pass, g, b.layout); boundV = b.layout; }
        this.bindMaterial(pass, b);
        pass.drawIndexed(b.indexCount, 1, b.firstIndex, b.baseVertex);
        dc.draws++; dc.tris += b.indexCount / 3;
      }
    }
  }

  /**
   * [render] Sun shadows (post/shadows.ts): the shown exterior tiers' opaque and alpha-tested batches, depth only.
   * Far-LOD silhouettes and interiors do not cast.
   */
  /** The shown exteriors with batches (rebuilt when extVersion changes). */
  private shownExt: { version: number; list: GpuBundle[] } = { version: -1, list: [] };
  /** Test switch for same-page A/B (-1: the setting decides; 0: per sector; 2: merged when settled). */
  shadowMode = -1;
  /** Test switch for same-page A/B: the shadow pass walks every sector as before frame round 5. */
  walkAll = false;
  /** docs/PERF.md frame round 15: false walks shownExt every cascade draw (before that round); a test switch for A/B. */
  reuseShadow = true;
  /** docs/PERF.md frame round 15: false keeps per-sector shadow recordings in the cascade memo without merging them. */
  mergeShadow = true;
  /** Per-cascade shadow memo reuse and merge counters (cumulative across cascades). */
  readonly shadowReuse = { reused: 0, walked: 0, merged: 0, mergeRecords: 0, mergeStarted: 0, mergeDiscarded: 0, mergeMs: 0, mergeMaxMs: 0 };
  /** Per-cascade frustum-culled shadow memos (round 15). */
  private shadowMemo: {
    ok: boolean; vp: Float32Array; version: number; group: GPUBindGroup | null; epoch: number; texVer: number;
    recorded: GPURenderBundle[]; visible: GpuBundle[]; draws: number; tris: number;
    since: number; merged: GPURenderBundle | null;
    building: { enc: GPURenderBundleEncoder; next: number; state: ShadowMergeState } | null;
  }[] = [];
  private shadowRecordedScratch: GPURenderBundle[] = [];
  private shadowOne: [GPURenderBundle] = [undefined as unknown as GPURenderBundle];
  private shadowPadPlanes: Float32Array[] = Array.from({ length: 6 }, () => new Float32Array(4));
  /** Camera position + timestamp used to ensure per-cascade shadow merges only start when the camera itself is still. */
  private shadowEye: [number, number, number] = [Infinity, 0, 0];
  private shadowStillSince = 0;
  private readonly casterPipeBound = (b: GpuBatch) => (b.caster ??= this.r.casterPipeline(b.layout, b.desc));
  private readonly shadowMatBound = (b: GpuBatch) => {
    const t = this.r.textures;
    if (!b.mg || b.mgEpoch !== t.epoch || (!b.mgOk && b.mgVer !== t.version)) {
      const m = this.r.materialGroup(b.texture, b.env, b.bump ?? 0);
      b.mg = m.group; b.mgOk = m.complete; b.mgEpoch = t.epoch; b.mgVer = t.version;
    }
    return b.mg;
  };
  /** Where and since when the eye has been still (merged shadow recordings are made only while it is). */
  private still = { at: [0, 0, 0] as number[], since: 0, version: -1 };
  /** A merged recording per cascade being encoded a few sectors per frame (MERGE_STEP). */
  private building: ({ enc: GPURenderBundleEncoder; group: GPUBindGroup; version: number; epoch: number; ver: number; at: number[]; radius: number; next: number; list: GpuBundle[]; draws: number; tris: number; complete: boolean; pipe?: GPURenderPipeline; ms: number } | undefined)[] = [];

  drawShadow(ctx: ShadowContext): void {
    const mode = this.shadowMode >= 0 ? this.shadowMode : this.r.settings?.settings.worldBundles ? 2 : 0;
    if (this.useBundles && mode === 2 && this.drawShadowMerged(ctx)) return;
    const pass = ctx.pass;
    const t = this.r.textures;
    const now = performance.now();
    if (ctx.cascade === 0) {
      const eye = this.camera;
      if (Math.abs(eye[0] - this.shadowEye[0]) > 1 || Math.abs(eye[1] - this.shadowEye[1]) > 1 || Math.abs(eye[2] - this.shadowEye[2]) > 1) {
        this.shadowEye[0] = eye[0]; this.shadowEye[1] = eye[1]; this.shadowEye[2] = eye[2];
        this.shadowStillSince = now;
      }
    }
    // docs/PERF.md frame round 15: per-cascade frustum-culled shadow memo + incremental merged recording while still
    let m = this.shadowMemo[ctx.cascade];
    if (!m) {
      m = this.shadowMemo[ctx.cascade] = {
        ok: false, vp: new Float32Array(16), version: -1, group: null, epoch: -1, texVer: -1,
        recorded: [], visible: [], draws: 0, tris: 0, since: now, merged: null, building: null,
      };
    }
    const useMemo = this.reuseShadow && this.useBundles && !this.walkAll;
    if (useMemo && m.ok && m.version === this.extVersion && m.group === ctx.group
      && m.epoch === t.epoch && m.texVer === t.version && orthoFrustumInside(m.vp, ctx.viewProj, SHADOW_CULL_PAD)) {
      if (this.mergeShadow && !m.merged && m.visible.length > 1
        && sceneMergeReady(m.since, now, SHADOW_MERGE_SETTLE_MS)
        && sceneMergeReady(this.shadowStillSince, now, SHADOW_MERGE_SETTLE_MS)) {
        this.stepShadowMerge(m, ctx);
      }
      if (this.mergeShadow && m.merged) {
        this.shadowOne[0] = m.merged;
        pass.executeBundles(this.shadowOne);
        this.shadowReuse.merged++;
      } else if (m.recorded.length) {
        pass.executeBundles(m.recorded);
      }
      ctx.stats.drawCalls += m.draws; ctx.stats.triangles += m.tris;
      this.shadowReuse.reused++;
      return;
    }
    if (m.building) this.shadowReuse.mergeDiscarded++;
    m.ok = false; m.merged = null; m.building = null; m.since = now;
    pass.setBindGroup(0, ctx.group);
    let cur: GPURenderPipeline | undefined;
    const recorded = useMemo ? m.recorded : this.shadowRecordedScratch;
    recorded.length = 0;
    if (useMemo) m.visible.length = 0;
    let padPlanes: Float32Array[] | null = null;
    if (useMemo) {
      padPlanes = this.shadowPadPlanes;
      for (let j = 0; j < 6; j++) {
        const s = ctx.planes[j], d = padPlanes[j];
        d[0] = s[0]; d[1] = s[1]; d[2] = s[2]; d[3] = s[3] + SHADOW_CULL_PAD;
      }
    }
    const all = this.walkAll;
    let draws = 0, tris = 0, direct = false;
    if (this.clusterCull && !all) {
      this.ensureDrawClusters();
      const planes = padPlanes ?? ctx.planes;
      const extClusters = this.activeExtClusters;
      const cs = this.clusterCullStats;
      const useB = this.useBundles;
      for (let ci = 0; ci < extClusters.length; ci++) {
        const cl = extClusters[ci];
        const cls = aabbClassify(planes, cl.extMin, cl.extMax);
        if (cls === 0) { cs.shadowCulled++; continue; }
        const allIn = cls === 2;
        if (allIn) cs.shadowInside++; else cs.shadowIntersect++;
        const bundles = cl.extBundles;
        for (let bi = 0; bi < bundles.length; bi++) {
          const g = bundles[bi];
          if (!allIn && !aabbVisible(planes, g.min, g.max)) continue;
          const sb = useB ? this.shadowBundle(g, ctx) : null;
          if (sb) {
            recorded.push(sb.bundle); draws += sb.draws; tris += sb.tris;
            if (useMemo && sb.draws > 0) m.visible.push(g);
            continue;
          }
          direct = true;
          const r = this.drawShadowDirect(pass, g, ctx, allIn, cur);
          cur = r.cur; draws += r.draws; tris += r.tris;
        }
      }
    } else {
      // docs/PERF.md frame round 5: the shown exteriors, listed once per change (not all ~1,500 sectors per cascade)
      if (this.shownExt.version !== this.extVersion) {
        this.shownExt = { version: this.extVersion, list: this.sectors.map((s) => s.ext.shown).filter((g): g is GpuBundle => !!g && g.batches.length > 0) };
      }
      const list = this.shownExt.list;
      const n = all ? this.sectors.length : list.length;
      const useB = this.useBundles;
      for (let i = 0; i < n; i++) {
        const g = all ? this.sectors[i].ext.shown : list[i];
        if (!g || !g.batches.length) continue;
        if (padPlanes ? !aabbVisible(padPlanes, g.min, g.max) : !ctx.visible(g.min, g.max)) continue;
        const sb = useB ? this.shadowBundle(g, ctx) : null;
        if (sb) {
          recorded.push(sb.bundle); draws += sb.draws; tris += sb.tris;
          if (useMemo && sb.draws > 0) m.visible.push(g);
          continue;
        }
        direct = true;
        const r = this.drawShadowDirect(pass, g, ctx, false, cur);
        cur = r.cur; draws += r.draws; tris += r.tris;
      }
    }
    ctx.stats.drawCalls += draws; ctx.stats.triangles += tris;
    this.shadowReuse.walked++;
    if (useMemo && !direct) {
      m.ok = true; m.vp.set(ctx.viewProj); m.version = this.extVersion; m.group = ctx.group;
      m.epoch = t.epoch; m.texVer = t.version; m.draws = draws; m.tris = tris;
    }
    if (recorded.length) pass.executeBundles(recorded);
  }

  private drawShadowDirect(
    pass: GPURenderPassEncoder,
    g: GpuBundle,
    ctx: ShadowContext,
    allIn: boolean,
    cur: GPURenderPipeline | undefined,
  ): { cur: GPURenderPipeline | undefined; draws: number; tris: number } {
    const many = !allIn && g.batches.length > 4;
    let boundV = -1, draws = 0, tris = 0;
    for (const b of g.batches) {
      if (b.blended || b.desc.flat || !b.desc.depthWrite) continue;
      if (many && !ctx.visible(b.min, b.max)) continue;
      const p = b.caster ??= this.r.casterPipeline(b.layout, b.desc); // docs/PERF.md: one lookup per batch, not per draw
      if (p !== cur) { pass.setPipeline(p); cur = p; }
      if (boundV !== b.layout) { this.bindBuffers(pass, g, b.layout); boundV = b.layout; }
      pass.setBindGroup(1, this.shadowMatBound(b));
      pass.drawIndexed(b.indexCount, 1, b.firstIndex, b.baseVertex);
      draws++; tris += b.indexCount / 3;
    }
    return { cur, draws, tris };
  }

  /**
   * docs/PERF.md frame round 15: encode the next SHADOW_MERGE_STEP visible caster bundles of cascade memo `m` into one
   * depth-only render bundle; a final step calls `finish()` so `finish()` never stacks on top of a bundle-encoding chunk.
   */
  private stepShadowMerge(m: World['shadowMemo'][number], ctx: ShadowContext): void {
    const t0 = performance.now();
    let b = m.building;
    if (!b) {
      const enc = this.r.device.createRenderBundleEncoder({ colorFormats: [], depthStencilFormat: SHADOW_FORMAT, sampleCount: 1 });
      enc.setBindGroup(0, ctx.group);
      b = m.building = { enc, next: 0, state: { pipe: undefined, mg: undefined } };
      this.shadowReuse.mergeStarted++;
    }
    if (b.next < m.visible.length) {
      const stop = Math.min(m.visible.length, b.next + SHADOW_MERGE_STEP);
      recordShadowRange(b.enc, m.visible, b.next, stop, b.state, this.casterPipeBound, bindBundleBuffers, this.shadowMatBound);
      b.next = stop;
    } else {
      m.merged = b.enc.finish();
      m.building = null;
      this.shadowReuse.mergeRecords++;
    }
    const stepMs = performance.now() - t0;
    this.shadowReuse.mergeMs += stepMs;
    if (stepMs > this.shadowReuse.mergeMaxMs) this.shadowReuse.mergeMaxMs = stepMs;
  }

  /**
   * docs/PERF.md frame round 5 (settings.worldBundles): while the eye stays put and nothing changes within the
   * shadows' reach, every shown exterior sector in reach replays from one recording per cascade (one executeBundles).
   * The recording is encoded a few sectors per frame (MERGE_STEP) once things have been still for MERGE_SETTLE_MS, and
   * dropped when a sector in reach changes, a sector it draws is destroyed, the eye moves MERGE_MOVE, or the cascade's
   * group or the textures change; until then the per-sector path draws. Returns false when it didn't draw.
   */
  private drawShadowMerged(ctx: ShadowContext): boolean {
    const t = this.r.textures, eye = this.camera, now = performance.now();
    const reach = (this.r.features?.shadows.config?.distance ?? 10000) * Math.max(1, Math.sqrt(this.r.settings?.settings.drawDistance ?? 1)) + MERGE_MOVE * 2;
    this.mergedReach = reach;
    if (ctx.cascade === 0 && (Math.hypot(eye[0] - this.still.at[0], eye[2] - this.still.at[2]) > MERGE_STILL || this.still.version !== this.shownVersion)) {
      this.still = { at: [eye[0], eye[1], eye[2]], since: now, version: this.shownVersion };
    }
    const valid = (m: { group: GPUBindGroup; version: number; epoch: number; ver: number; at: number[]; radius: number }, complete: boolean) =>
      m.group === ctx.group && m.version === this.shownVersion && m.epoch === t.epoch && (complete || m.ver === t.version)
      && Math.hypot(eye[0] - m.at[0], eye[2] - m.at[2]) <= MERGE_MOVE && m.radius === reach;
    const m = this.mergedShadow[ctx.cascade];
    if (m && valid(m, m.complete)) {
      ctx.pass.executeBundles([m.bundle]);
      ctx.stats.drawCalls += m.draws; ctx.stats.triangles += m.tris;
      return true;
    }
    this.mergedShadow[ctx.cascade] = undefined;
    // encode a few more sectors of the next recording, once things have been still for a while
    let b = this.building[ctx.cascade];
    if (b && !valid(b, true)) b = this.building[ctx.cascade] = undefined;
    if (now - this.still.since < MERGE_SETTLE_MS) return false;
    const t0 = performance.now();
    if (!b) {
      const list = this.sectors.map((s) => s.ext.shown).filter((g): g is GpuBundle => !!g && g.batches.length > 0 && boxDistanceXZ(eye, g.min, g.max) <= reach);
      const enc = this.r.device.createRenderBundleEncoder({ colorFormats: [], depthStencilFormat: SHADOW_FORMAT, sampleCount: 1 });
      enc.setBindGroup(0, ctx.group);
      b = this.building[ctx.cascade] = { enc, group: ctx.group, version: this.shownVersion, epoch: t.epoch, ver: t.version, at: [eye[0], eye[1], eye[2]], radius: reach, next: 0, list, draws: 0, tris: 0, complete: true, ms: 0 };
      if (ctx.cascade === 0) this.inMerged.clear();
      for (const g of list) this.inMerged.add(g);
    }
    const stop = Math.min(b.list.length, b.next + MERGE_STEP);
    for (; b.next < stop; b.next++) {
      const g = b.list[b.next];
      let boundV = -1;
      for (const x of g.batches) {
        if (x.blended || x.desc.flat || !x.desc.depthWrite) continue;
        const p = x.caster ??= this.r.casterPipeline(x.layout, x.desc);
        if (p !== b.pipe) { b.enc.setPipeline(p); b.pipe = p; }
        if (boundV !== x.layout) { this.bindBuffers(b.enc, g, x.layout); boundV = x.layout; }
        if (!x.mg || x.mgEpoch !== t.epoch || (!x.mgOk && x.mgVer !== t.version)) {
          const mg = this.r.materialGroup(x.texture, x.env, x.bump ?? 0);
          x.mg = mg.group; x.mgOk = mg.complete; x.mgEpoch = t.epoch; x.mgVer = t.version;
        }
        b.complete &&= !!x.mgOk;
        b.enc.setBindGroup(1, x.mg);
        b.enc.drawIndexed(x.indexCount, 1, x.firstIndex, x.baseVertex);
        b.draws++; b.tris += x.indexCount / 3;
      }
    }
    b.ms += performance.now() - t0;
    this.mergedStats.encodeMs += performance.now() - t0;
    if (b.next < b.list.length) return false;
    this.mergedShadow[ctx.cascade] = { bundle: b.enc.finish(), group: b.group, version: b.version, epoch: b.epoch, ver: b.ver, complete: b.complete, at: b.at, radius: b.radius, draws: b.draws, tris: b.tris };
    this.building[ctx.cascade] = undefined;
    this.mergedStats.shadowRecords++; this.mergedStats.shadowRecordMs += b.ms; this.mergedStats.shadowRecordMaxMs = Math.max(this.mergedStats.shadowRecordMaxMs, b.ms);
    return false; // drawn per sector this frame; the recording replays from the next
  }

  /** Record (or reuse) a bundle's opaque batches for the scene pass. Null while it can't be recorded. */
  /** `key`: this frame's sceneBundleKey, with the culler's generation when the bundle is GPU-culled (draw makes both once). */
  private sceneBundle(g: GpuBundle, f: FrameContext, key: string): RecordedBundle | null {
    // records are made in encodeCompute (before the pass: a buffer growth must not happen mid-frame); a bundle without
    // them yet draws without GPU culling this frame
    const cull = this.culling && g.slot0 !== undefined ? this.culler : null;
    const t = this.r.textures;
    const c = g.rb;
    if (c && c.key === key && c.group === f.frameGroup && c.epoch === t.epoch && (c.complete || c.ver === t.version)) return c;
    g.special ??= g.batches.filter((b) => b.blended || b.desc.decal);
    const enc = this.r.device.createRenderBundleEncoder(this.r.sceneBundleDescriptor());
    enc.setBindGroup(0, f.frameGroup);
    let pipe: GPURenderPipeline | undefined, boundV = -1, draws = 0, tris = 0, complete = true;
    g.batches.forEach((b, k) => {
      if (b.blended || b.desc.decal || !b.pipeline) return;
      if (b.pipeline !== pipe) { enc.setPipeline(b.pipeline); pipe = b.pipeline; }
      if (boundV !== b.layout) { this.bindBuffers(enc, g, b.layout); boundV = b.layout; }
      this.bindMaterial(enc, b);
      complete &&= !!b.mgOk && (b.layout !== LAYOUT_PNTL || !!b.lgOk);
      // [lod] with GPU culling the compute pass decides per batch (instanceCount 0 or 1)
      if (cull) enc.drawIndexedIndirect(cull.args, (g.slot0! + k) * 20);
      else enc.drawIndexed(b.indexCount, 1, b.firstIndex, b.baseVertex);
      draws++; tris += b.indexCount / 3;
    });
    g.rb = { bundle: enc.finish(), key, group: f.frameGroup, epoch: t.epoch, ver: t.version, complete, draws, tris };
    return g.rb;
  }

  /** The same for one shadow cascade (depth only). */
  private shadowBundle(g: GpuBundle, ctx: ShadowContext): RecordedBundle | null {
    const t = this.r.textures;
    const c = g.sb?.[ctx.cascade];
    if (c && c.group === ctx.group && c.epoch === t.epoch && (c.complete || c.ver === t.version)) return c;
    const enc = this.r.device.createRenderBundleEncoder({ colorFormats: [], depthStencilFormat: SHADOW_FORMAT, sampleCount: 1 });
    enc.setBindGroup(0, ctx.group);
    let pipe: GPURenderPipeline | undefined, boundV = -1, draws = 0, tris = 0, complete = true;
    for (const b of g.batches) {
      if (b.blended || b.desc.flat || !b.desc.depthWrite) continue;
      const p = b.caster ??= this.r.casterPipeline(b.layout, b.desc);
      if (p !== pipe) { enc.setPipeline(p); pipe = p; }
      if (boundV !== b.layout) { this.bindBuffers(enc, g, b.layout); boundV = b.layout; }
      if (!b.mg || b.mgEpoch !== t.epoch || (!b.mgOk && b.mgVer !== t.version)) {
        const m = this.r.materialGroup(b.texture, b.env, b.bump ?? 0);
        b.mg = m.group; b.mgOk = m.complete; b.mgEpoch = t.epoch; b.mgVer = t.version;
      }
      complete &&= !!b.mgOk;
      enc.setBindGroup(1, b.mg);
      enc.drawIndexed(b.indexCount, 1, b.firstIndex, b.baseVertex);
      draws++; tris += b.indexCount / 3;
    }
    (g.sb ??= [])[ctx.cascade] = { bundle: enc.finish(), key: '', group: ctx.group, epoch: t.epoch, ver: t.version, complete, draws, tris };
    return g.sb[ctx.cascade]!;
  }

  drawTransparent(f: FrameContext): void {
    if (!this.blendedList.length) return;
    const pass = f.pass;
    this.blendedList.sort((a, b) => b.d - a.d);
    let curPipe: GPURenderPipeline | undefined;
    let curG: GpuBundle | undefined, curL = -1;
    pass.setBindGroup(0, f.frameGroup);
    for (const { b, g } of this.blendedList) {
      if (b.pipeline !== curPipe) { pass.setPipeline(b.pipeline!); curPipe = b.pipeline; }
      if (g !== curG || b.layout !== curL) { this.bindBuffers(pass, g, b.layout); curG = g; curL = b.layout; }
      this.bindMaterial(pass, b);
      pass.drawIndexed(b.indexCount, 1, b.firstIndex, b.baseVertex);
      f.stats.drawCalls++; f.stats.triangles += b.indexCount / 3;
      this.drawn.drawCalls++; this.drawn.triangles += b.indexCount / 3;
    }
  }

  private bindBuffers(pass: GPURenderPassEncoder | GPURenderBundleEncoder, g: GpuBundle, layout: number) {
    bindBundleBuffers(pass, g, layout);
  }

  private ensureMaterial(b: GpuBatch) {
    const t = this.r.textures;
    if (!b.mg || b.mgEpoch !== t.epoch || (!b.mgOk && b.mgVer !== t.version)) {
      const m = this.r.materialGroup(b.texture, b.env, b.bump ?? 0);
      b.mg = m.group; b.mgOk = m.complete; b.mgEpoch = t.epoch; b.mgVer = t.version;
    }
    if (b.layout === LAYOUT_PNTL) {
      if (!b.lg || b.lgEpoch !== t.epoch || (!b.lgOk && b.lgVer !== t.version)) {
        const m = this.r.lightmapGroup(b.lightmap);
        b.lg = m.group; b.lgOk = m.complete; b.lgEpoch = t.epoch; b.lgVer = t.version;
      }
    }
  }

  private bindMaterial(pass: GPURenderPassEncoder | GPURenderBundleEncoder, b: GpuBatch) {
    this.ensureMaterial(b);
    pass.setBindGroup(1, b.mg!);
    if (b.layout === LAYOUT_PNTL) pass.setBindGroup(2, b.lg!);
  }

  // ------------------------------------------------------------ stats / teardown

  stats(): WorldStats {
    const ext = [0, 0, 0];
    let int = 0, intPartsRes = 0, slod = 0, tris = 0, pending = 0;
    for (const s of this.sectors) {
      const e = s.ext.shown;
      if (e) { ext[e.tier]++; tris += e.triangles; }
      let hasInt = false;
      if (s.int.shown) { hasInt = true; tris += s.int.shown.triangles; }
      if (s.intParts) {
        for (const L of s.intParts.values()) {
          if (L.shown) { hasInt = true; intPartsRes++; tris += L.shown.triangles; }
          if (L.pending) pending++;
        }
      }
      if (hasInt) int++;
      if (s.slod.shown) { slod++; tris += s.slod.shown.triangles; }
      if (s.ext.pending) pending++;
      if (s.int.pending) pending++;
      if (s.slod.pending) pending++;
    }
    const lat = [...this.latencies].sort((a, b) => a - b);
    const pct = (p: number) => (lat.length ? Math.round(lat[Math.min(lat.length - 1, Math.floor(lat.length * p))]) : 0);
    return { merged: { ...this.mergedStats, recordMs: +this.mergedStats.shadowRecordMs.toFixed(1), encodeMs: +this.mergedStats.encodeMs.toFixed(1) }, 
      sectors: this.sectors.length, resident: { ext, int, slod }, pending, queued: this.exec.queued, running: this.exec.running,
      triangles: tris, drawCalls: this.drawn.drawCalls,
      gpuBytes: this.r.gpuBytes, bufferBytes: this.r.bufferBytes, textureBytes: this.r.textures.bytes, textures: this.r.textures.count,
      built: this.built, cached: this.cachedN, buildMsAvg: this.built ? +(this.buildMs / this.built).toFixed(1) : 0, interiorsKept: this.interiorsKept,
      exteriorsKept: this.exteriorsKept,
      extReuse: { ...this.extReuseStats, cached: this.extCache.size, cacheBytes: this.extCacheBytes, capBytes: this.extCacheMaxBytes },
      uploads: { ...this.uploadStats },
      intParts: { resident: intPartsRes, ...this.intPartStats, ...this.intPartCacheStats, cached: this.intPartCache.size, cacheBytes: this.intPartCacheBytes, capBytes: this.intPartCacheMaxBytes },
      cacheBudget: {
        tier: this.cacheBudgetInfo.tier,
        gpuClass: this.cacheBudgetInfo.gpuClass,
        deviceMemoryGB: this.cacheBudgetInfo.deviceMemoryGB,
        extCapBytes: this.extCacheMaxBytes,
        intCapBytes: this.intPartCacheMaxBytes,
        totalCapBytes: this.extCacheMaxBytes + this.intPartCacheMaxBytes,
        totalCacheBytes: this.extCacheBytes + this.intPartCacheBytes,
      },
      drawReuse: { ...this.drawReuse, mergeMs: +this.drawReuse.mergeMs.toFixed(1), mergeMaxMs: +this.drawReuse.mergeMaxMs.toFixed(1) },
      shadowReuse: { ...this.shadowReuse, mergeMs: +this.shadowReuse.mergeMs.toFixed(1), mergeMaxMs: +this.shadowReuse.mergeMaxMs.toFixed(1) },
      clusterCull: { activeScene: this.activeClusters.length, activeShadow: this.activeExtClusters.length, ...this.clusterCullStats },
      latency: { p50: pct(0.5), p95: pct(0.95), max: lat.length ? Math.round(lat[lat.length - 1]) : 0, n: lat.length },
      uploadMsLastFrame: +this.lastUploadMs.toFixed(2), updateMs: +this.lastUpdateMs.toFixed(2),
      nearMissing: this.nearMissing(),
    };
  }

  /** The sector containing a point (XZ), if any. */
  sectorAt(p: ArrayLike<number>): SectorInfo | undefined {
    return this.sectors.find((s) => p[0] >= s.info.min[0] && p[0] <= s.info.max[0] && p[2] >= s.info.min[2] && p[2] <= s.info.max[2])?.info;
  }

  dispose(): void {
    this.disposed = true;
    this.r.removeDrawable(this);
    if (this.sky) { this.r.removeDrawable(this.sky); this.sky.dispose(); }
    for (const s of this.sectors) {
      for (const L of [s.ext, s.int, s.slod]) {
        if (L.shown) this.destroy(L.shown);
        if (L.staged) this.destroy(L.staged);
      }
      if (s.intParts) {
        for (const L of s.intParts.values()) {
          if (L.shown) this.destroy(L.shown);
          if (L.staged) this.destroy(L.staged);
        }
        s.intParts.clear();
      }
    }
    this.stagedIntSectors.clear();
    this.clearExtCache();
    this.clearIntPartCache();
    if (this.opts.executor) this.exec.cancelQueued(); else this.exec.dispose();
    for (const cl of this.clusters) if (cl.g) this.destroy(cl.g);
    for (const g of this.scenery) this.destroy(g);
    for (const b of this.bgBakes) if (b.g) this.destroy(b.g);
    this.far?.dispose(); this.far = null;
    for (const o of this.otherFar) o.far.dispose();
    this.otherFar = [];
    for (const s of this.sectors) for (const o of s.outs ?? []) if (!o.keep) this.destroy(o.g);
    this.outsSectors.clear();
    this.dirtyClusters.clear();
    this.activeClusters.length = 0;
    this.activeExtClusters.length = 0;
    this.culler?.dispose(); this.culler = null;
    this.memo.ok = false; this.memo.merged = null; this.memo.building = null; this.memo.recorded.length = 0; this.memo.visible.length = 0;
    for (const sm of this.shadowMemo) { sm.ok = false; sm.merged = null; sm.building = null; sm.recorded.length = 0; sm.visible.length = 0; }
  }
}

const dist2 = (a: number[], b: number[]) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;


export function installSource(fs: InstallFS): InstallSource | null {
  if (fs instanceof HostedFS) return { kind: 'http', base: new URL(fs.base, location.href).href, hosted: new URL(fs.hosted, location.href).href };
  if (fs instanceof HttpRangeFS) return { kind: 'http', base: new URL(fs.base, location.href).href, indexBlob: fs.indexBlob };
  if (fs instanceof DirectoryHandleFS) return { kind: 'dir', handle: fs.root };
  if (fs instanceof FileListFS) return { kind: 'files', entries: fs.entries() as [string, File][] };
  return null;
}

/** The asset workers for an install (or the in-thread fallback): share one across worlds with WorldOptions.executor. */
export function openExecutor(fs: InstallFS, supportsBC: boolean, o: WorldOptions = {}): Promise<Executor> { return createExecutor(fs, supportsBC, o); }

async function createExecutor(fs: InstallFS, supportsBC: boolean, o: WorldOptions): Promise<Executor> {
  const src = typeof Worker !== 'undefined' && !o.inThread ? installSource(fs) : null;
  if (src) {
    const n = o.workers ?? Math.max(2, Math.min(6, (navigator.hardwareConcurrency || 4) - 1));
    try { return await WorkerPool.create({ source: src, supportsBC, cache: o.cache !== false, derived: o.derived ? new URL(o.derived, location.href).href : undefined, compactRezMap: isCompactRezMapEnabled(), blockIdleMs: getBlockIdleMs(), buildCacheByCount: buildCacheByCount() }, n); } catch (e) {
      console.warn('[mxo] workers unavailable, running in-thread:', e);
    }
  }
  const wasm = await MxoWasm.load().catch(() => null);
  return LocalExecutor.create(fs, supportsBC, wasm);
}
