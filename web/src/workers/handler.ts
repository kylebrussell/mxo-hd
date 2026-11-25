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
