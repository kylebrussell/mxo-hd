/**
 * Local cache of DERIVED, GPU-ready data (sector bundles, the slod index) in the Origin Private File System.
 *
 * - It lives only on the user's machine, in this origin's private storage; nothing is ever uploaded.
 * - Everything in it is derived from the user's own install at runtime; it is keyed by a fingerprint of that
 *   install's rezmap.ltb, so a different install never reads another's data.
 * - CACHE_VERSION is part of the directory name: bump it whenever a builder's output changes, and old data is
 *   ignored (and removed by clearDerivedCache / pruneOldVersions).
 * - `clearDerivedCache()` deletes all of it (the viewer has a button).
 */
import type { TierParams } from '../world/sector-build';

export const CACHE_VERSION = 5; // 4: [world8] shadow decals and bump-env textures in the bundles; 5: [lod] glow styles
const ROOT = 'mxo-web-derived';

/** FNV-1a over the bytes (sampled for large inputs): a fingerprint of the install, not a security hash. */
export function fingerprint(bytes: Uint8Array): string {
  let h = 0x811c9dc5;
  const step = bytes.length > 1 << 22 ? 7 : 1;
  for (let i = 0; i < bytes.length; i += step) { h ^= bytes[i]; h = Math.imul(h, 0x01000193); }
  h ^= bytes.length; h = Math.imul(h, 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0') + bytes.length.toString(16);
}

export function bundleCacheKey(metr: string, sector: number, layer: string, tier: number, params?: TierParams): string {
  const w = metr.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(-48);
  const p = params ? `-${params.lodDistance === Infinity ? 'inf' : params.lodDistance}-${params.propMinSize === Infinity ? 'inf' : params.propMinSize}` : '';
  return `${w}-${sector}-${layer}${tier}${p}`;
}

interface Dir {
  getDirectoryHandle(name: string, o?: { create?: boolean }): Promise<Dir>;
  getFileHandle(name: string, o?: { create?: boolean }): Promise<any>;
  removeEntry(name: string, o?: { recursive?: boolean }): Promise<void>;
}

async function opfsRoot(): Promise<Dir | null> {
  try {
    const nav = (globalThis as any).navigator;
    if (!nav?.storage?.getDirectory) return null;
    return (await nav.storage.getDirectory()) as Dir;
  } catch { return null; }
}

export class DerivedCache {
  hits = 0;
  misses = 0;
  writes = 0;
  bytesWritten = 0;
  private constructor(private dir: Dir) {}

  /** null when OPFS is unavailable (e.g. Node, private windows in some browsers). */
  static async open(installKey: string): Promise<DerivedCache | null> {
    const root = await opfsRoot();
    if (!root) return null;
    try {
      const top = await root.getDirectoryHandle(ROOT, { create: true });
      return new DerivedCache(await top.getDirectoryHandle(`v${CACHE_VERSION}-${installKey}`, { create: true }));
    } catch { return null; }
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      const fh = await this.dir.getFileHandle(key + '.bin');
      const file: File = await fh.getFile();
      const b = new Uint8Array(await file.arrayBuffer());
      this.hits++;
      return b;
    } catch { this.misses++; return null; }
  }

  async put(key: string, bytes: Uint8Array): Promise<void> {
    try {
      const fh = await this.dir.getFileHandle(key + '.bin', { create: true });
      // Workers: the synchronous access handle is the fast path; elsewhere a writable stream.
      if (typeof fh.createSyncAccessHandle === 'function' && typeof (globalThis as any).WorkerGlobalScope !== 'undefined') {
        const h = await fh.createSyncAccessHandle();
        try { h.truncate(0); h.write(bytes, { at: 0 }); h.flush(); } finally { h.close(); }
      } else {
        const w = await fh.createWritable();
        await w.write(bytes); await w.close();
      }
      this.writes++; this.bytesWritten += bytes.length;
    } catch { /* quota or contention: the cache is best-effort */ }
  }
}

/** Delete every derived-data cache of this origin (all versions, all installs). */
export async function clearDerivedCache(): Promise<boolean> {
  const root = await opfsRoot();
  if (!root) return false;
  try { await root.removeEntry(ROOT, { recursive: true }); return true; } catch { return false; }
}

/** Bytes used by this origin's storage (OPFS included), when the browser reports it. */
export async function storageUsage(): Promise<{ usage: number; quota: number } | null> {
  try {
    const e = await (globalThis as any).navigator?.storage?.estimate?.();
    return e ? { usage: e.usage ?? 0, quota: e.quota ?? 0 } : null;
  } catch { return null; }
}
