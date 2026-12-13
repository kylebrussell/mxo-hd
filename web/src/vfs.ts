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

/** Browser: the dev server's read-only /install/ route (HTTP Range requests against the local install). */
export class HttpRangeFS implements InstallFS {
  /**
   * docs/PERF.md: reads smaller than a block are served from aligned `blockSize` blocks, fetched once and kept (LRU,
   * `maxBlocks`). The browser has 6 HTTP/1.1 connections to the dev server for every worker together, so the request
   * count, not the bytes, bounded a cold load; a sector's models fall in about a dozen 1 MB blocks of its packs.
   */
  private blocks = new Map<string, Promise<Uint8Array>>();
  constructor(readonly base = '/install/', readonly blockSize = 512 << 10, readonly maxBlocks = 64,
    readonly indexBlob?: Blob) {}

  // The index is always read in full. One normal GET allows HTTP compression.
  // Workers can clone the immutable Blob and read slices without another trip to the server.
  static async hosted(base = '/install/'): Promise<HttpRangeFS> {
    const response = await fetch(base + 'rezmap.ltb');
    if (response.status !== 200) throw new Error(`Asset index unavailable (${response.status})`);
    const index = await response.blob();
    if (!index.size) throw new Error('Empty asset index');
    return new HttpRangeFS(base, undefined, undefined, index);
  }
  get label(): string { return `hosted assets ${this.base}`; }

  private block(url: string, path: string, i: number, size: number): Promise<Uint8Array> {
    const key = i + ' ' + url;
    let p = this.blocks.get(key);
    if (p) { this.blocks.delete(key); this.blocks.set(key, p); return p; }
    const start = i * this.blockSize, end = Math.min(size, start + this.blockSize);
    p = rangeRead(url, path, start, end - start);
    p.catch(() => this.blocks.delete(key));
    this.blocks.set(key, p);
    while (this.blocks.size > this.maxBlocks) this.blocks.delete(this.blocks.keys().next().value!);
    return p;
  }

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
    const url = this.base + path.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
    const head = await fetch(url, { method: 'HEAD' });
    if (!head.ok) throw new Error(`not found: ${path} (${head.status})`);
    const size = Number(head.headers.get('content-length'));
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
