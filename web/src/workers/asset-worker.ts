/**
 * Asset worker: reads the user's install (HTTP Range dev route or a directory handle), parses and bakes sector
 * layers and decodes textures off the main thread. See protocol.ts for the messages and handler.ts for the jobs.
 */
import { DirectoryHandleFS, HostedFS, HttpRangeFS, InstallFS, setBlockIdleMs } from '../vfs';
import { setCompactRezMapEnabled } from '../formats/rezmap';
import { MxoWasm } from '../wasm';
import { FileListFS } from '../platform/filelist-fs';
import { DerivedCache, installKey } from '../cache/opfs';
import { Handler, createHandler } from './handler';
import { setBuildCacheByCount } from '../world/sector-build';
import type { FromWorker, InitOptions, ToWorker } from './protocol';

let handler: Promise<Handler> | undefined;

export { installKey };

async function init(o: InitOptions): Promise<Handler> {
  if (o.compactRezMap !== undefined) setCompactRezMapEnabled(o.compactRezMap);
  if (o.blockIdleMs !== undefined) setBlockIdleMs(o.blockIdleMs);
  if (o.buildCacheByCount !== undefined) setBuildCacheByCount(o.buildCacheByCount);
  const fs: InstallFS = o.source.kind === 'http' ? (o.source.hosted ? await HostedFS.open(o.source.base, o.source.hosted) : new HttpRangeFS(o.source.base, undefined, undefined, undefined, o.source.indexBlob))
    : o.source.kind === 'files' ? new FileListFS(o.source.entries) : new DirectoryHandleFS(o.source.handle);
  const [wasm, cache] = await Promise.all([
    MxoWasm.load().catch(() => null),
    o.cache ? installKey(fs).then((k) => DerivedCache.open(k, o.derived)).catch(() => null) : Promise.resolve(null),
  ]);
  // docs/PERF.md "Hosted load": with prebuilt data the install's indexes are read only when a job has to build
  return createHandler({ fs, supportsBC: o.supportsBC, wasm, cache, lazy: !!o.derived });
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
