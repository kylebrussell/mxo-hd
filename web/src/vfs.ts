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
  constructor(readonly base = '/install/') {}
  get label(): string { return `dev server ${this.base}`; }

  async open(path: string): Promise<ByteSource> {
    const url = this.base + path.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
    const head = await fetch(url, { method: 'HEAD' });
    if (!head.ok) throw new Error(`not found: ${path} (${head.status})`);
    const size = Number(head.headers.get('content-length'));
    return {
      size,
      async read(offset, length) {
        if (length === 0) return new Uint8Array(0);
        const r = await fetch(url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` } });
        if (r.status !== 206 && r.status !== 200) throw new Error(`range read failed: ${path} ${r.status}`);
        const buf = new Uint8Array(await r.arrayBuffer());
        return r.status === 200 ? buf.subarray(offset, offset + length) : buf;
      },
    };
  }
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
