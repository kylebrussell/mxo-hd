/**
 * Asset worker: reads the user's install (HTTP Range dev route or a directory handle), parses and bakes sector
 * layers and decodes textures off the main thread. See protocol.ts for the messages and handler.ts for the jobs.
 */
import { DirectoryHandleFS, HttpRangeFS, InstallFS } from '../vfs';
import { MxoWasm } from '../wasm';
import { FileListFS } from '../platform/filelist-fs';
import { DerivedCache, fingerprint } from '../cache/opfs';
import { Handler, createHandler } from './handler';
import type { FromWorker, InitOptions, ToWorker } from './protocol';

let handler: Promise<Handler> | undefined;

export async function installKey(fs: InstallFS): Promise<string> {
  const src = await fs.open('rezmap.ltb');
  const head = await src.read(0, Math.min(src.size, 1 << 16));
  return fingerprint(head) + '-' + src.size.toString(16);
}

async function init(o: InitOptions): Promise<Handler> {
  const fs: InstallFS = o.source.kind === 'http'
    ? new HttpRangeFS(o.source.base, undefined, undefined, o.source.indexBlob)
    : o.source.kind === 'files' ? new FileListFS(o.source.entries) : new DirectoryHandleFS(o.source.handle);
  const [wasm, cache] = await Promise.all([
    MxoWasm.load().catch(() => null),
    o.cache ? installKey(fs).then((k) => DerivedCache.open(k)).catch(() => null) : Promise.resolve(null),
  ]);
  return createHandler({ fs, supportsBC: o.supportsBC, wasm, cache });
}

const post = (m: FromWorker, transfer: Transferable[] = []) => (self as any).postMessage(m, transfer);

self.onmessage = async (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  try {
    if ('init' in m) {
      handler = init(m.init);
      await handler;
      post({ id: m.id, ok: true });
      return;
    }
    if (!handler) throw new Error('worker not initialised');
    const h = await handler;
    const { result, transfer } = await h.run(m.job);
    post({ id: m.id, ok: true, result }, transfer);
  } catch (err) {
    post({ id: m.id, ok: false, error: (err as Error)?.message ?? String(err) });
  }
};
