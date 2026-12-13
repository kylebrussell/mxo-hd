/**
 * Messages between the main thread and the asset workers. Every job is a request with an id; the reply carries the
 * same id and transfers its typed arrays (no copies).
 */
import type { SectorInfo } from '../formats/metr';
import type { Tsec } from '../formats/sky';
import type { StaticMesh } from '../formats/mesh';
import type { DecodedTexture, SectorBundle } from '../world/bundle';
import type { TierParams } from '../world/sector-build';

/** How a worker opens the user's install (a FileSystemDirectoryHandle is structured-cloneable). */
export type InstallSource = { kind: 'http'; base: string; /** docs/PERF.md "Hosted load": a hosted layout (HostedFS) */ hosted?: string; indexBlob?: Blob } | { kind: 'dir'; handle: FileSystemDirectoryHandle }
  /** [platform] files from <input webkitdirectory> (File objects clone to workers; src/platform/filelist-fs.ts). */
  | { kind: 'files'; entries: [string, File][] };

export interface InitOptions {
  source: InstallSource;
  supportsBC: boolean;
  /** Use the local OPFS cache of derived data (main decides; workers fall back silently if OPFS is missing). */
  cache: boolean;
  /** docs/PERF.md "Hosted load": the URL of the hosted prebuilt derived data (tools/prebuild.ts), read after OPFS. */
  derived?: string;
  /** docs/PERF.md frame round 24: compact typed-array RezMap in workers (false for `&compactrez=0` A/B). */
  compactRezMap?: boolean;
  /** docs/PERF.md frame round 26: idle release of the install's read blocks (0 for `&blockidle=0` A/B). */
  blockIdleMs?: number;
  /** docs/PERF.md frame round 27: the build caches capped by count, as before (`&workercache=count` A/B). */
  buildCacheByCount?: boolean;
}

export type Job =
  | { type: 'ext'; sector: SectorInfo; tier: number; params: TierParams; metr: string }
  /** Interiors near `centre` (a camera cell); `cell` names it for the cache. */
  | { type: 'int'; sector: SectorInfo; lightmaps: boolean; metr: string; centre: [number, number, number]; radius: number; vradius: number; cell: string }
  /** docs/PERF.md frame round 16: packed placement AABBs (6 floats/placement) of a sector's .sidi. */
  | { type: 'intIndex'; sector: SectorInfo; metr: string }
  /** docs/PERF.md frame round 16: one interior placement of a sector, built and cached independently of camera cell. */
  | { type: 'intPart'; sector: SectorInfo; index: number; lightmaps: boolean; metr: string }
  | { type: 'slod'; sector: SectorInfo; rid: number; metr: string }
  | { type: 'textures'; rids: number[] }
  | { type: 'lightmaps'; keys: string[] }
  /** Sector path (lower case) -> .slod rid, for the given paths, from rezmap.lta. */
  | { type: 'slodIndex'; paths: string[] }
  | { type: 'sky'; env: string }
  /** [lod] Raw get / put in the derived-data cache (far-LOD atlases made on the main thread's GPU). */
  | { type: 'cacheGet'; key: string }
  | { type: 'cachePut'; key: string; bytes: Uint8Array }
  /** [lod] One HLOD cluster: these sectors' silhouettes merged (and moved by `place`, another district); cached as `key`. */
  | { type: 'hlod'; metr: string; id: number; key: string; sectors: { info: SectorInfo; rid: number }[]; place?: { x: number; z: number; yaw: number } }
  /** docs/PERF.md "Laptop load": the GOB's Info and Model field tables (src/ui/install/gob-tables.ts), packed. */
  | { type: 'gobTables' }
  /** docs/PERF.md "HUD round 7": one HUD texture (src/ui/uia/art.ts) decoded and encoded as a PNG here, and cached. */
  | { type: 'uiArt'; rid: number }
  /** docs/PERF.md "Laptop load": a sector's nav and statics (src/world/sector-nav-pack.ts), built or read here, packed. */
  | { type: 'navpack'; metr: string; sector: SectorInfo }
  /** docs/PERF.md: the near ring around a spawn as one cache file (cached bundles and textures), read in one go. */
  | { type: 'ringRead'; key: string }
  /** Writes the ring file from the cache entries of these exterior bundles and textures. */
  | { type: 'ringWrite'; key: string; metr: string; sectors: { index: number; tier: number; params: TierParams }[]; textures: number[] };

export interface SkyAssets {
  tsecRid: number;
  tsec: Tsec | null;
  meshes: Record<string, StaticMesh | null>;
}

export type JobResult =
  | { type: 'bundle'; bundle: SectorBundle }
  | { type: 'intIndex'; boxes: Float32Array }
  | { type: 'textures'; textures: DecodedTexture[] }
  | { type: 'slodIndex'; index: [string, number][] }
  | { type: 'sky'; sky: SkyAssets }
  | { type: 'blob'; bytes: Uint8Array | null }
  | { type: 'ring'; bundles: SectorBundle[]; textures: DecodedTexture[]; written?: number };

export type ToWorker = { id: number; init: InitOptions } | { id: number; job: Job };
export type FromWorker = { id: number; ok: true; result?: JobResult } | { id: number; ok: false; error: string };
