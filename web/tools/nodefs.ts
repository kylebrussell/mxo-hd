import { open, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { ByteSource, InstallFS } from '../src/vfs';

/** Node: read-only, case-insensitive view of a local MxO install (for tools and opt-in integration tests). */
export class NodeFS implements InstallFS {
  private dirs = new Map<string, Map<string, string>>();
  constructor(readonly root: string) {}
  get label(): string { return this.root; }

  private async resolve(path: string): Promise<string> {
    let cur = this.root;
    for (const part of path.replace(/\\/g, '/').split('/').filter(Boolean)) {
      let m = this.dirs.get(cur);
      if (!m) {
        m = new Map((await readdir(cur)).map((n) => [n.toLowerCase(), n] as [string, string]));
        this.dirs.set(cur, m);
      }
      const real = m.get(part.toLowerCase());
      if (!real) throw new Error(`not found: ${path}`);
      cur = join(cur, real);
    }
    return cur;
  }

  private opened = new Map<string, Promise<ByteSource>>();

  open(path: string): Promise<ByteSource> {
    const key = path.toLowerCase();
    let p = this.opened.get(key);
    if (!p) { p = this.openUncached(path); this.opened.set(key, p); }
    return p;
  }

  private async openUncached(path: string): Promise<ByteSource> {
    const full = await this.resolve(path);
    const size = (await stat(full)).size;
    const fh = await open(full, 'r');
    return {
      size,
      async read(offset, length) {
        const buf = new Uint8Array(length);
        let got = 0;
        while (got < length) {
          const { bytesRead } = await fh.read(buf, got, length - got, offset + got);
          if (!bytesRead) break;
          got += bytesRead;
        }
        return buf.subarray(0, got);
      },
    };
  }
}
