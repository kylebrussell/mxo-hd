/**
 * The job handler shared by the asset worker (src/workers/asset-worker.ts) and the in-thread fallback
 * (LocalExecutor in pool.ts, also used by tests and Node tools). It owns an AssetStore over the install, the
 * parsed material libraries, prefab/prop/interior caches and a WASM instance; nothing here touches the GPU or DOM.
 */
import { AssetStore } from '../assets';
import { mergeMaterialLibraries } from '../formats/mla';
import { parseIprf } from '../formats/iprf';
import { bakeRoomLightmap } from '../formats/iprf';
import { slodRidsFromLta } from '../formats/slod';
import { DEFAULT_TSEC_RID, SKY_MESH_PATHS, parseRezEvents, parseSkyMesh, parseTsec } from '../formats/sky';
import type { InstallFS } from '../vfs';
import { MxoWasm } from '../wasm';
import { DerivedCache, bundleCacheKey } from '../cache/opfs';
import { SectorBundle, bundleTransfer, decodeBundle, encodeBundle, textureTransfer, DecodedTexture, encodeTexture, decodeTextureBlob } from '../world/bundle';
import { BuildContext, buildExterior, buildInterior, buildSlod, createBuildContext } from '../world/sector-build';
import { decodeTexture, rgbaTexture } from '../world/texture-decode';
import { mergeSilhouettes } from '../world/hlod';
import type { Job, JobResult, SkyAssets } from './protocol';

export interface HandlerOptions {
  fs: InstallFS;
  supportsBC: boolean;
  /** Optional derived-data cache (OPFS in browsers). */
  cache?: DerivedCache | null;
  wasm?: MxoWasm | null;
}

export interface Handler {
  run(job: Job): Promise<{ result: JobResult; transfer: ArrayBuffer[] }>;
  readonly ctx: BuildContext;
}

export async function createHandler(o: HandlerOptions): Promise<Handler> {
  const store = await AssetStore.open(o.fs);
  const materials = mergeMaterialLibraries(await store.readMaterialLibraries());
  const ctx = createBuildContext(store, materials, o.wasm ?? null);
  const cache = o.cache ?? null;

  const bundle = async (key: string, build: () => Promise<SectorBundle>) => {
    if (cache) {
      const t0 = performance.now();
      const hit = await cache.get(key);
      if (hit) {
        const t1 = performance.now();
        try {
          const b = decodeBundle(hit);
          // docs/PERF.md: where a cached bundle's time goes (OPFS read, decode), and how big it was
          b.stats = { ...b.stats, cached: true, readMs: +(t1 - t0).toFixed(1), decodeMs: +(performance.now() - t1).toFixed(1), bytes: hit.length } as typeof b.stats;
          return b;
        } catch { /* rebuild */ }
      }
    }
    const b = await build();
    // docs/PERF.md: encoded now (a copy, before the reply transfers the buffers), written after the reply
    if (cache) void cache.put(key, encodeBundle(b));
    return b;
  };
  const reply = (b: SectorBundle) => ({ result: { type: 'bundle', bundle: b } as JobResult, transfer: bundleTransfer(b) });

  return {
    ctx,
    async run(job: Job) {
      switch (job.type) {
        case 'ext':
          return reply(await bundle(bundleCacheKey(job.metr, job.sector.index, 'ext', job.tier, job.params),
            () => buildExterior(ctx, job.sector, job.tier, job.params)));
        case 'int':
          return reply(await bundle(bundleCacheKey(job.metr, job.sector.index, 'int', job.lightmaps ? 1 : 0) + `-${job.cell}-${job.radius}-${job.vradius}`,
            () => buildInterior(ctx, job.sector, { lightmaps: job.lightmaps, props: true, centre: job.centre, radius: job.radius, vradius: job.vradius })));
        case 'slod':
          return reply(await bundle(bundleCacheKey(job.metr, job.sector.index, 'slod', 0),
            () => buildSlod(ctx, job.sector, job.rid)));
        case 'hlod':
          // [lod] a cluster of silhouettes (src/world/hlod.ts); each sector's own silhouette is cached on the way
          return reply(await bundle(job.key, async () => {
            const parts: SectorBundle[] = [];
            for (const s of job.sectors) {
              try { parts.push(await bundle(bundleCacheKey(job.metr, s.info.index, 'slod', 0), () => buildSlod(ctx, s.info, s.rid))); } catch { /* skip */ }
            }
            return mergeSilhouettes(parts, job.id, job.place);
          }));
        case 'textures': {
          const out: DecodedTexture[] = [];
          await Promise.all(job.rids.map(async (rid) => {
            if (!store.has(rid)) return;
            const key = `tex-${(rid >>> 0).toString(16)}-${o.supportsBC ? 'bc' : 'rgba'}`;
            try {
              const hit = cache ? await cache.get(key) : null;
              if (hit) { out.push(decodeTextureBlob(hit)); return; }
              const t = decodeTexture(rid, await store.read(rid), o.supportsBC, ctx.wasm);
              if (t) { out.push(t); if (cache) void cache.put(key, encodeTexture(t)); } // written after the reply (docs/PERF.md)
            } catch { /* unreadable texture: the renderer keeps its fallback */ }
          }));
          const transfer = [...new Set(out.flatMap(textureTransfer))];
          return { result: { type: 'textures', textures: out }, transfer };
        }
        case 'lightmaps': {
          const out: DecodedTexture[] = [];
          for (const key of job.keys) {
            const [ridS, roomS] = key.split(':');
            const rid = Number(ridS) >>> 0, room = Number(roomS);
            try {
              let p = ctx.iprfs.get(rid);
              if (!p) { p = store.read(rid).then(parseIprf).catch(() => null); ctx.iprfs.set(rid, p); }
              const ip = await p;
              const r = ip?.rooms[room];
              const lm = ip && r ? bakeRoomLightmap(ip, r) : null;
              if (lm) out.push(rgbaTexture(key, lm.width, lm.height, lm.rgba, false));
            } catch { /* leave unlit */ }
          }
          return { result: { type: 'textures', textures: out }, transfer: [...new Set(out.flatMap(textureTransfer))] };
        }
        case 'slodIndex': {
          let all: Map<string, number> | null = null;
          if (cache) {
            const hit = await cache.get('slod-index');
            if (hit) all = new Map(JSON.parse(new TextDecoder().decode(hit)));
          }
          if (!all) {
            all = new Map();
            try { all = slodRidsFromLta(new TextDecoder('latin1').decode(await store.readPath('rezmap.lta'))); } catch { /* no lta */ }
            if (cache) await cache.put('slod-index', new TextEncoder().encode(JSON.stringify([...all])));
          }
          const index: [string, number][] = [];
          for (const p of job.paths) { const r = all.get(p); if (r !== undefined) index.push([p, r]); }
          return { result: { type: 'slodIndex', index }, transfer: [] };
        }
        case 'sky':
          return { result: { type: 'sky', sky: await loadSky(store, job.env) }, transfer: [] };
        case 'cacheGet': {
          const bytes = cache ? await cache.get(job.key) : null;
          return { result: { type: 'blob', bytes }, transfer: bytes ? [bytes.buffer as ArrayBuffer] : [] };
        }
        case 'cachePut':
          if (cache) await cache.put(job.key, job.bytes);
          return { result: { type: 'blob', bytes: null }, transfer: [] };
        case 'ringRead': {
          const bundles: SectorBundle[] = [], textures: DecodedTexture[] = [];
          const pack = cache ? await cache.get('ring-' + job.key) : null;
          if (pack) {
            try {
              for (const [k, part] of unpackRing(pack)) {
                if (k.startsWith('tex-')) textures.push(decodeTextureBlob(part));
                else { const b = decodeBundle(part); b.stats = { ...b.stats, cached: true }; bundles.push(b); }
              }
            } catch { bundles.length = 0; textures.length = 0; }
          }
          const transfer = [...new Set([...bundles.flatMap(bundleTransfer), ...textures.flatMap(textureTransfer)])];
          return { result: { type: 'ring', bundles, textures }, transfer };
        }
        case 'ringWrite': {
          if (!cache) return { result: { type: 'ring', bundles: [], textures: [], written: 0 }, transfer: [] };
          const keys = [
            ...job.sectors.map((s) => bundleCacheKey(job.metr, s.index, 'ext', s.tier, s.params)),
            ...job.textures.map((rid) => `tex-${(rid >>> 0).toString(16)}-${o.supportsBC ? 'bc' : 'rgba'}`),
          ];
          const parts: [string, Uint8Array][] = [];
          for (const k of keys) { const b = await cache.get(k); if (b) parts.push([k, b]); }
          const pack = packRing(parts);
          await cache.put('ring-' + job.key, pack);
          return { result: { type: 'ring', bundles: [], textures: [], written: parts.length }, transfer: [] };
        }
      }
    },
  };
}

/** Environment name (RPC 06, e.g. "bluesky2") or a numeric tsec rid -> the parsed .tsec and the sky meshes. */
async function loadSky(store: AssetStore, env: string): Promise<SkyAssets> {
  let rid = DEFAULT_TSEC_RID;
  const asNum = /^(0x)?[0-9a-f]{8}$/i.test(env) ? parseInt(env.replace(/^0x/i, ''), 16) >>> 0 : NaN;
  if (!Number.isNaN(asNum)) rid = asNum;
  else if (env && env.toLowerCase() !== 'default') {
    try {
      const ev = parseRezEvents(await store.readPath('rez_events.ltb'));
      rid = ev.get(env.toLowerCase()) ?? DEFAULT_TSEC_RID;
    } catch { /* default sky */ }
  }
  let tsec = null;
  for (const r of [rid, DEFAULT_TSEC_RID]) {
    try { tsec = parseTsec(await store.read(r)); rid = r; break; } catch { /* try the default */ }
  }
  const meshes: Record<string, ReturnType<typeof parseSkyMesh> | null> = {};
  for (const [k, path] of Object.entries(SKY_MESH_PATHS)) {
    try { meshes[k] = parseSkyMesh(await store.readPath(path)); } catch { meshes[k] = null; }
  }
  return { tsecRid: rid, tsec, meshes };
}

/** docs/PERF.md: a ring file: [u32 index bytes][index JSON: [key, length][]][pad 4] then each part, padded to 4 bytes. */
export function packRing(parts: [string, Uint8Array][]): Uint8Array {
  const index = new TextEncoder().encode(JSON.stringify(parts.map(([k, b]) => [k, b.length])));
  let total = (4 + index.length + 3) & ~3;
  for (const [, b] of parts) total += (b.length + 3) & ~3;
  const out = new Uint8Array(total);
  new DataView(out.buffer).setUint32(0, index.length, true);
  out.set(index, 4);
  let p = (4 + index.length + 3) & ~3;
  for (const [, b] of parts) { out.set(b, p); p += (b.length + 3) & ~3; }
  return out;
}

/** The parts of a ring file, each a view into it at a 4-byte aligned offset. */
export function unpackRing(pack: Uint8Array): [string, Uint8Array][] {
  const n = new DataView(pack.buffer, pack.byteOffset, pack.byteLength).getUint32(0, true);
  const index = JSON.parse(new TextDecoder().decode(pack.subarray(4, 4 + n))) as [string, number][];
  let p = (4 + n + 3) & ~3;
  return index.map(([k, len]) => { const part = pack.subarray(p, p + len); p += (len + 3) & ~3; if (part.length !== len) throw new Error('ring: truncated'); return [k, part]; });
}
