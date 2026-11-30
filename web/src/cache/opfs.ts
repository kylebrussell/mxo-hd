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
import type { InstallFS } from '../vfs';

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

/** The install's key for its derived data: a fingerprint of rezmap.ltb's first 64 KB and its size. */
export async function installKey(fs: InstallFS): Promise<string> {
  const src = await fs.open('rezmap.ltb');
  const head = await src.read(0, Math.min(src.size, 1 << 16));
  return fingerprint(head) + '-' + src.size.toString(16);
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

/** What the job handler needs of a derived-data cache (DerivedCache in browsers, a plain directory in tools/prebuild.ts). */
export interface DerivedStore {
  get(key: string): Promise<Uint8Array | null>;
  put(key: string, bytes: Uint8Array): Promise<void>;
}

/** The directory a derived-data cache of this version and install lives in (OPFS, and on a host: tools/prebuild.ts). */
export const derivedDirName = (installKey: string) => `v${CACHE_VERSION}-${installKey}`;

/**
 * docs/PERF.md "Hosted load": derived data built ahead of time (tools/prebuild.ts) and served next to the hosted install.
 * `<base><derivedDirName>/index.json` lists the keys it has (so a miss costs no request); `<key>.bin` is each entry, sent
 * compressed by the host. What comes from here is written to OPFS too, so the next load reads it locally.
 */
class RemoteDerived {
  hits = 0;
  bytes = 0;
  private keys: Promise<Set<string> | null>;
  constructor(readonly base: string) {
    this.keys = fetch(base + 'index.json').then((r) => r.ok ? r.json() : null, () => null)
      .then((j: { keys?: string[] } | null) => (j?.keys ? new Set(j.keys) : null), () => null);
  }
  async get(key: string): Promise<Uint8Array | null> {
    const keys = await this.keys;
    if (!keys?.has(key)) return null;
    try {
      const r = await fetch(this.base + encodeURIComponent(key) + '.bin');
      if (!r.ok) return null;
      const b = new Uint8Array(await r.arrayBuffer());
      this.hits++; this.bytes += b.length;
      return b;
    } catch { return null; }
  }
}

export class DerivedCache implements DerivedStore {
  hits = 0;
  misses = 0;
  writes = 0;
  bytesWritten = 0;
  /** Entries being written: a read before the write lands is served from here (not from the host again). */
  private pending = new Map<string, Uint8Array>();
  private constructor(private dir: Dir | null, readonly remote: RemoteDerived | null = null) {}

  /**
   * null when OPFS is unavailable (e.g. Node, private windows in some browsers) and there is no host to read from.
   * `remoteBase`: the hosted prebuilt directory's parent URL (docs/PERF.md "Hosted load"), tried after OPFS.
   */
  static async open(installKey: string, remoteBase?: string): Promise<DerivedCache | null> {
    const remote = remoteBase ? new RemoteDerived(remoteBase.replace(/\/*$/, '/') + derivedDirName(installKey) + '/') : null;
    const root = await opfsRoot();
    let dir: Dir | null = null;
    if (root) {
      try {
        const top = await root.getDirectoryHandle(ROOT, { create: true });
        dir = await top.getDirectoryHandle(derivedDirName(installKey), { create: true });
      } catch { dir = null; }
    }
    return dir || remote ? new DerivedCache(dir, remote) : null;
  }

  async get(key: string): Promise<Uint8Array | null> {
    const p = this.pending.get(key);
    if (p) { this.hits++; return p.slice(); }
    if (this.dir) {
      try {
        const fh = await this.dir.getFileHandle(key + '.bin');
        const file: File = await fh.getFile();
        const b = new Uint8Array(await file.arrayBuffer());
        this.hits++;
        return b;
      } catch { /* not cached here */ }
    }
    const r = this.remote ? await this.remote.get(key) : null;
    if (r) { void this.put(key, r.slice()); return r; }
    this.misses++;
    return null;
  }

  async put(key: string, bytes: Uint8Array): Promise<void> {
    if (!this.dir) return;
    this.pending.set(key, bytes);
    try {
      const fh = await this.dir.getFileHandle(key + '.bin', { create: true });
      // A writable stream does the file I/O off this thread. The synchronous access handle (workers only) blocked the
      // asset worker for 8–10 ms a file, 2.3 s of worker time in the cold near ring on the laptop model (docs/PERF.md
      // "Laptop load, step 6"), so it is only the fallback where streams are missing.
      if (typeof fh.createWritable === 'function') {
        const w = await fh.createWritable();
        await w.write(bytes); await w.close();
      } else if (typeof fh.createSyncAccessHandle === 'function' && typeof (globalThis as any).WorkerGlobalScope !== 'undefined') {
        const h = await fh.createSyncAccessHandle();
        try { h.truncate(0); h.write(bytes, { at: 0 }); } finally { h.close(); }
      } else return;
      this.writes++; this.bytesWritten += bytes.length;
    } catch { /* quota or contention: the cache is best-effort */ } finally { if (this.pending.get(key) === bytes) this.pending.delete(key); }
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
