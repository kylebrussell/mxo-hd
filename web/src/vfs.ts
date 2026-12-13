/**
 * Read-only access to the user's own MxO install. Nothing from the install is ever bundled or uploaded:
 * the browser reads it at runtime through a directory picker, or through the local dev server's
 * /install/ route (vite.config.ts) that streams byte ranges from MXO_INSTALL on the same machine.
 */
export interface ByteSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

export interface InstallFS {
  readonly label: string;
  /** Open a file by its path relative to the MxO folder (forward slashes, case-insensitive). */
  open(path: string): Promise<ByteSource>;
  /**
   * docs/PERF.md "Hosted load": a packed rezmap record's bytes straight from a host that serves records as files
   * (HostedFS). null: read it from its pack.
   */
  readRecord?(rid: number): Promise<Uint8Array | null> | null;
}

/** Browser: a FileSystemDirectoryHandle from showDirectoryPicker() or a dropped folder. */
export class DirectoryHandleFS implements InstallFS {
  private dirCache = new Map<string, FileSystemDirectoryHandle>();
  private listing = new Map<FileSystemDirectoryHandle, Map<string, FileSystemHandle>>();

  constructor(readonly root: FileSystemDirectoryHandle) {}
  get label(): string { return this.root.name; }

  private async entries(dir: FileSystemDirectoryHandle): Promise<Map<string, FileSystemHandle>> {
    let m = this.listing.get(dir);
    if (!m) {
      m = new Map();
      // Case-insensitive lookup: the client's own paths mix case (resource/Prefab_Database vs prefab_database).
      for await (const [name, handle] of (dir as any).entries() as AsyncIterable<[string, FileSystemHandle]>) {
        m.set(name.toLowerCase(), handle);
      }
      this.listing.set(dir, m);
    }
    return m;
  }

  async open(path: string): Promise<ByteSource> {
    const parts = path.replace(/\\/g, '/').split('/').filter(Boolean);
    let dir = this.root;
    let key = '';
    for (const part of parts.slice(0, -1)) {
      key += '/' + part.toLowerCase();
      let next = this.dirCache.get(key);
      if (!next) {
        const h = (await this.entries(dir)).get(part.toLowerCase());
        if (!h || h.kind !== 'directory') throw new Error(`not found: ${path}`);
        next = h as FileSystemDirectoryHandle;
        this.dirCache.set(key, next);
      }
      dir = next;
    }
    const fh = (await this.entries(dir)).get(parts[parts.length - 1].toLowerCase());
    if (!fh || fh.kind !== 'file') throw new Error(`not found: ${path}`);
    const file = await (fh as FileSystemFileHandle).getFile();
    return {
      size: file.size,
      async read(offset, length) {
        return new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
      },
    };
  }
}

import { reportAsset } from './platform/asset-health';

/**
 * docs/PERF.md frame round 26: a block nobody has read for this long is let go (a sector load reads its blocks within a
 * second or two of each other; after it they only held memory: up to 32 MiB per thread, the page and each asset worker).
 * 0 keeps blocks until the LRU pushes them out, as before (`&blockidle=0`, the A/B).
 */
export const BLOCK_IDLE_MS = 15000;
let blockIdleMs = BLOCK_IDLE_MS;
export function setBlockIdleMs(ms: number): void { blockIdleMs = ms; }
export function getBlockIdleMs(): number { return blockIdleMs; }

/**
 * docs/PERF.md frame round 28: every HTTP install reader in this thread, for `globalThis.__mxoFsStats` (read by
 * tools/perf-run.mjs on the page and in each worker): blocks and whole files fetched, served again, let go, held.
 */
const readers: WeakRef<HttpRangeFS>[] = [];
(globalThis as { __mxoFsStats?: () => unknown }).__mxoFsStats = () => {
  const t = { blocks: { fetched: 0, hits: 0, released: 0, held: 0 }, wholes: { fetched: 0, hits: 0, released: 0, held: 0, heldBytes: 0 }, records: { fetched: 0, bytes: 0 } };
  for (const r of readers) {
    const fs = r.deref();
    if (!fs) continue;
    const b = fs.blockStats, w = fs.wholeStats();
    t.blocks.fetched += b.fetched; t.blocks.hits += b.hits; t.blocks.released += b.released; t.blocks.held += fs.heldBlocks;
    const rc = fs.recordStats();
    if (rc) { t.records.fetched += rc.fetched; t.records.bytes += rc.bytes; }
    if (w) { t.wholes.fetched += w.fetched; t.wholes.hits += w.hits; t.wholes.released += w.released; t.wholes.held += w.held; t.wholes.heldBytes += w.heldBytes; }
  }
  return t;
};

/** Browser: the dev server's read-only /install/ route (HTTP Range requests against the local install). */
export class HttpRangeFS implements InstallFS {
  /**
   * docs/PERF.md: reads smaller than a block are served from aligned `blockSize` blocks, fetched once and kept (LRU,
   * `maxBlocks`). The browser has 6 HTTP/1.1 connections to the dev server for every worker together, so the request
   * count, not the bytes, bounded a cold load; a sector's models fall in about a dozen 1 MB blocks of its packs.
   */
  private blocks = new Map<string, Promise<Uint8Array>>();
  /** When each block was last read (performance.now()), for the idle release. */
  private used = new Map<string, number>();
  private sweeper: ReturnType<typeof setInterval> | null = null;
  /** docs/PERF.md frame round 26: blocks fetched, reads served from a kept block, blocks let go for idleness. */
  readonly blockStats = { fetched: 0, hits: 0, released: 0 };
  constructor(readonly base = '/install/', readonly blockSize = 512 << 10, readonly maxBlocks = 64, readonly idleMs = blockIdleMs, readonly indexBlob?: Blob) {
    if (typeof WeakRef === 'function') readers.push(new WeakRef(this));
  }
  /** Whole-file counters (HostedFS), null for a ranged-only reader. */
  wholeStats(): { fetched: number; hits: number; released: number; held: number; heldBytes: number } | null { return null; }
  /** docs/PERF.md frame round 30: hosted single records this thread fetched (HostedFS) and their bytes, decompressed. */
  recordStats(): { fetched: number; bytes: number } | null { return null; }
  get label(): string { return `dev server ${this.base}`; }
  // The index is always read in full. One normal GET allows HTTP compression.
  // Workers can clone the immutable Blob and read slices without another trip to the server.
  static async hosted(base = '/install/'): Promise<HttpRangeFS> {
    const response = await fetch(base + 'rezmap.ltb');
    if (response.status !== 200) throw new Error(`Asset index unavailable (${response.status})`);
    const index = await response.blob();
    if (!index.size) throw new Error('Empty asset index');
    return new HttpRangeFS(base, undefined, undefined, undefined, index);
  }

  private block(url: string, path: string, i: number, size: number): Promise<Uint8Array> {
    const key = i + ' ' + url;
    let p = this.blocks.get(key);
    if (this.idleMs > 0) this.used.set(key, performance.now());
    if (p) { this.blocks.delete(key); this.blocks.set(key, p); this.blockStats.hits++; return p; }
    const start = i * this.blockSize, end = Math.min(size, start + this.blockSize);
    p = rangeRead(url, path, start, end - start);
    p.catch(() => { this.blocks.delete(key); this.used.delete(key); });
    this.blocks.set(key, p);
    this.blockStats.fetched++;
    while (this.blocks.size > this.maxBlocks) { const k = this.blocks.keys().next().value!; this.blocks.delete(k); this.used.delete(k); }
    if (this.idleMs > 0 && !this.sweeper) {
      this.sweeper = setInterval(() => this.sweep(), Math.max(1000, this.idleMs / 3));
      (this.sweeper as { unref?: () => void }).unref?.(); // a Node tool isn't kept running for it
    }
    return p;
  }

  /** Lets go of the blocks not read for `idleMs` (the LRU order is the read order, so the idle ones come first). */
  private sweep() {
    const old = performance.now() - this.idleMs;
    for (const k of this.blocks.keys()) {
      if ((this.used.get(k) ?? 0) > old) break;
      this.blocks.delete(k); this.used.delete(k); this.blockStats.released++;
    }
    if (!this.blocks.size && this.sweeper) { clearInterval(this.sweeper); this.sweeper = null; }
  }

  /** Blocks held now (tests, docs/PERF.md). */
  get heldBlocks(): number { return this.blocks.size; }

  protected url(path: string): string { return this.base + path.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/'); }

  async open(path: string): Promise<ByteSource> {
    if (this.indexBlob && path.toLowerCase() === 'rezmap.ltb') {
      const index = this.indexBlob;
      return {
        size: index.size,
        async read(offset, length) {
          return new Uint8Array(await index.slice(offset, offset + length).arrayBuffer());
        },
      };
    }
    const url = this.url(path);
    const head = await fetch(url, { method: 'HEAD' });
    if (!head.ok) throw new Error(`not found: ${path} (${head.status})`);
    return this.ranged(url, path, Number(head.headers.get('content-length')));
  }

  /** A file of known size read by byte ranges (small reads through the shared blocks). */
  protected ranged(url: string, path: string, size: number): ByteSource {
    const fs = this, B = this.blockSize;
    return {
      size,
      async read(offset, length) {
        if (length === 0) return new Uint8Array(0);
        if (fs.maxBlocks <= 0 || length >= B || size <= B) return rangeRead(url, path, offset, length);
        const first = Math.floor(offset / B), last = Math.floor((offset + length - 1) / B);
        const parts = await Promise.all(Array.from({ length: last - first + 1 }, (_, k) => fs.block(url, path, first + k, size)));
        // A copy: callers may keep or transfer what they get, and the block stays cached.
        if (parts.length === 1) { const o = offset - first * B; return parts[0].slice(o, o + length); }
        const out = new Uint8Array(length);
        let at = 0;
        parts.forEach((b, k) => {
          const bs = (first + k) * B;
          const from = Math.max(offset, bs) - bs, to = Math.min(offset + length, bs + b.length) - bs;
          out.set(b.subarray(from, to), at); at += to - from;
        });
        return out;
      },
    };
  }
}

/** docs/PERF.md "Hosted load": the manifest of a hosted install layout (tools/host-install.ts writes it). */
export interface HostedManifest {
  version: 1;
  /** Every install file (lower-case path) and its size: no HEAD request per file. */
  files: Record<string, number>;
  /** Loose files (not packmaps/) served whole and compressed under files/<path>. */
  whole: string[];
  /** Regions of packs served whole and compressed (e.g. the GOB inside gameobjects.pkb). */
  extents: { path: string; start: number; end: number; file: string }[];
  /** rezmap records served one per file under rec/<rid hex>. */
  records: boolean;
}

/**
 * docs/PERF.md "Hosted load": an install on a host laid out for the browser (tools/host-install.ts). What the client
 * reads whole comes as whole files the host sends compressed (cacheable, never fetched twice, no over-read): each
 * rezmap record, the loose files and known pack regions (the GOB). Anything else is a byte range of the raw install at
 * `base`. Sizes come from the manifest, so opening a file costs no request.
 */
export class HostedFS extends HttpRangeFS {
  private wholes = new Map<string, Promise<Uint8Array>>();
  /**
   * docs/PERF.md frame round 28: the whole files fetched (not failed), with when each was last read and its size. A
   * file nobody read for `idleMs` is let go (a later read fetches it again, from the browser's HTTP cache: hosted files
   * are immutable); before, every thread kept each whole file it had read for the session (the GOB extent alone is
   * ~63 MB decompressed, rezmap.ltb 6.7 MB in the page and in every asset worker).
   */
  private wholeOk = new Map<string, { used: number; bytes: number }>();
  private wholeSweeper: ReturnType<typeof setInterval> | null = null;
  private wholeCounts = { fetched: 0, hits: 0, released: 0 };
  private wholeSet: Set<string>;
  private constructor(base: string, readonly hosted: string, readonly manifest: HostedManifest) {
    super(base);
    this.wholeSet = new Set(manifest.whole);
  }
  get label(): string { return `hosted ${this.hosted}`; }

  static async open(base: string, hosted: string): Promise<HostedFS> {
    const h = hosted.replace(/\/*$/, '/');
    const r = await fetch(h + 'files.json');
    if (!r.ok) throw new Error(`hosted install: no ${h}files.json (${r.status})`);
    return new HostedFS(base, h, await r.json());
  }

  /** One fetch per file while it is in use (the browser's HTTP cache shares it with the other workers). */
  private whole(file: string): Promise<Uint8Array> {
    let p = this.wholes.get(file);
    const ok = this.wholeOk.get(file);
    if (ok) ok.used = performance.now();
    if (p) { this.wholeCounts.hits++; return p; }
    this.wholeCounts.fetched++;
    p = fetch(this.hosted + file.split('/').map(encodeURIComponent).join('/')).then(async (r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const b = new Uint8Array(await r.arrayBuffer());
      this.wholeOk.set(file, { used: performance.now(), bytes: b.byteLength });
      if (this.idleMs > 0) {
        if (!this.wholeSweeper) {
          this.wholeSweeper = setInterval(() => this.sweepWholes(), Math.max(1000, this.idleMs / 3));
          (this.wholeSweeper as { unref?: () => void }).unref?.();
        }
      }
      return b;
    });
    // a failure is kept too: later reads of the file go straight to the raw install
    this.wholes.set(file, p);
    return p;
  }

  private sweepWholes() {
    const old = performance.now() - this.idleMs;
    for (const [file, w] of this.wholeOk) {
      if (w.used > old) continue;
      this.wholes.delete(file); this.wholeOk.delete(file); this.wholeCounts.released++;
    }
    if (!this.wholeOk.size && this.wholeSweeper) { clearInterval(this.wholeSweeper); this.wholeSweeper = null; }
  }

  private recordCounts = { fetched: 0, bytes: 0 };
  override recordStats() { return this.recordCounts; }

  wholeStats() {
    let heldBytes = 0;
    for (const w of this.wholeOk.values()) heldBytes += w.bytes;
    return { ...this.wholeCounts, held: this.wholeOk.size, heldBytes };
  }

  /**
   * A hosted whole file's bytes [o, o + n), else (404, 5xx, network: reported once as a fallback) the same bytes from
   * the raw install's byte ranges; if those fail too, reported as failed and thrown.
   */
  private async wholeOr(file: string, o: number, n: number, raw: () => Promise<Uint8Array>, what: string): Promise<Uint8Array> {
    try {
      const b = await this.whole(file);
      if (o + n <= b.length) return b.slice(o, o + n);
      throw new Error(`${b.length} bytes, needed ${o + n}`);
    } catch (e) { reportAsset('fallback', file, e); }
    try { return await raw(); } catch (e) { reportAsset('failed', what, e); throw e; }
  }

  async open(path: string): Promise<ByteSource> {
    const key = path.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
    const size = this.manifest.files[key];
    if (size === undefined) throw new Error(`not found: ${path}`);
    const raw = this.ranged(this.url(path), path, size);
    if (this.wholeSet.has(key)) {
      const file = 'files/' + key;
      return { size, read: (o, n) => this.wholeOr(file, o, n, () => raw.read(o, n), path) };
    }
    const ext = this.manifest.extents.filter((e) => e.path === key);
    if (!ext.length) return raw;
    return {
      size,
      read: async (o, n) => {
        const e = ext.find((x) => o >= x.start && o + n <= x.end);
        return e ? this.wholeOr(e.file, o - e.start, n, () => raw.read(o, n), `${path} @${o}+${n}`) : raw.read(o, n);
      },
    };
  }

  /**
   * A packed record's bytes from rec/<rid>; null when that fails (reported once as a fallback): AssetStore then reads it
   * from its pack in the raw install.
   */
  readRecord(rid: number): Promise<Uint8Array | null> | null {
    if (!this.manifest.records) return null;
    const file = 'rec/' + (rid >>> 0).toString(16).padStart(8, '0');
    this.recordCounts.fetched++;
    // not kept here: AssetStore callers keep what they parse, and the HTTP cache has the bytes
    return fetch(this.hosted + file).then(async (r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const b = new Uint8Array(await r.arrayBuffer());
      this.recordCounts.bytes += b.byteLength;
      return b;
    }).catch((e) => { reportAsset('fallback', file, e); return null; });
  }
}

async function rangeRead(url: string, path: string, offset: number, length: number): Promise<Uint8Array> {
  const r = await fetch(url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` } });
  if (r.status !== 206 && r.status !== 200) throw new Error(`range read failed: ${path} ${r.status}`);
  const buf = new Uint8Array(await r.arrayBuffer());
  return r.status === 200 ? buf.subarray(offset, offset + length) : buf;
}

/** In-memory FS for tests: synthetic files only. */
export class MemoryFS implements InstallFS {
  readonly label = 'memory';
  private files = new Map<string, Uint8Array>();
  set(path: string, data: Uint8Array): this { this.files.set(path.toLowerCase(), data); return this; }
  async open(path: string): Promise<ByteSource> {
    const d = this.files.get(path.replace(/\\/g, '/').toLowerCase());
    if (!d) throw new Error(`not found: ${path}`);
    return { size: d.length, read: async (o, n) => d.subarray(o, o + n) };
  }
}
