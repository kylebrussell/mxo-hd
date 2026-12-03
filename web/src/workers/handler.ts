/**
 * The job handler shared by the asset worker (src/workers/asset-worker.ts) and the in-thread fallback
 * (LocalExecutor in pool.ts, also used by tests and Node tools). It owns an AssetStore over the install, the
 * parsed material libraries, prefab/prop/interior caches and a WASM instance; nothing here touches the GPU or DOM.
 */
import { ByteLru } from '../world/byte-lru';
import { AssetStore } from '../assets';
import { mergeMaterialLibraries } from '../formats/mla';
import { parseIprf } from '../formats/iprf';
import { bakeRoomLightmap } from '../formats/iprf';
import { slodRidsFromLta } from '../formats/slod';
import { DEFAULT_TSEC_RID, SKY_MESH_PATHS, parseRezEvents, parseSkyMesh, parseTsec } from '../formats/sky';
import type { InstallFS } from '../vfs';
import { MxoWasm } from '../wasm';
import { DerivedStore, bundleCacheKey } from '../cache/opfs';
import { SectorBundle, bundleContentHash, bundleTransfer, decodeBundle, encodeBundle, textureTransfer, DecodedTexture, encodeTexture, decodeTextureBlob } from '../world/bundle';
import { BuildContext, NAV_INTERIORS_BUDGET, buildCacheByCount, iprf, buildExterior, buildInterior, buildInteriorIndex, buildInteriorPart, buildSlod, createBuildContext } from '../world/sector-build';
import { decodeTexture, rgbaTexture } from '../world/texture-decode';
import { mergeSilhouettes } from '../world/hlod';
import type { Job, JobResult, SkyAssets } from './protocol';
import { decodeValue, encodeValue, valueTransfer } from '../cache/value-pack';
import { buildSectorNavPack, navPackKey, packSectorNav } from '../world/sector-nav-pack';
import { GOB_PACK, GOB_START, parseGobHeader, parseInfoFields } from '../ui/install/gob';
import { GOB_TABLES_KEY, packGobTables } from '../ui/install/gob-tables';
import { parseModelFields } from '../world/objects';
import { parseTxa } from '../formats/txa';
import { txaToRgba } from '../ui/install/pixels';
import { uiArtCacheKey } from '../ui/uia/art';
import type { NavPolygon } from '../world/nav';

/** docs/PERF.md frame round 29: the derived-cache key of one baked interior room lightmap (`<iprf rid>:<room>`). */
export const lightmapCacheKey = (key: string) => `lm-${key.replace(':', '-')}`;

export interface HandlerOptions {
  fs: InstallFS;
  supportsBC: boolean;
  /** Optional derived-data cache (OPFS in browsers, maybe backed by a host; a directory in tools/prebuild.ts). */
  cache?: DerivedStore | null;
  wasm?: MxoWasm | null;
  /**
   * docs/PERF.md "Hosted load": open the install (rezmap.ltb, the material libraries) on the first job that has to build,
   * not up front. With prebuilt derived data most workers never need it. `ctx` throws until then.
   */
  lazy?: boolean;
}

export interface Handler {
  run(job: Job): Promise<{ result: JobResult; transfer: ArrayBuffer[] }>;
  readonly ctx: BuildContext;
}

export async function createHandler(o: HandlerOptions): Promise<Handler> {
  let built: BuildContext | undefined;
  let opening: Promise<BuildContext> | undefined;
  const open = () => opening ??= (async () => {
    const store = await AssetStore.open(o.fs);
    const materials = mergeMaterialLibraries(await store.readMaterialLibraries());
    return built = createBuildContext(store, materials, o.wasm ?? null);
  })();
  if (!o.lazy) await open();
  // docs/PERF.md frame round 27: what the caches hold, for tools/perf-run.mjs (read over CDP in each worker)
  (globalThis as { __mxoWorkerStats?: () => unknown }).__mxoWorkerStats = () => ({
    eprfs: built?.eprfs.stats, props: built?.props.stats, iprfs: built?.iprfs.stats, sidis: built?.sidis.stats, navInteriors: navInteriors.stats,
  });
  const cache = o.cache ?? null;
  /** Interiors' nav polygons (by prefab rid), shared by the sectors this worker packs. */
  // docs/PERF.md frame round 27: bounded in bytes (it was a Map that grew with every interior prefab packed)
  const navInteriors = buildCacheByCount() ? new ByteLru<number, Promise<NavPolygon[] | null>>(Infinity) : new ByteLru<number, Promise<NavPolygon[] | null>>(NAV_INTERIORS_BUDGET);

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
  const reply = (b: SectorBundle) => {
    if (b.layer === 'ext' && !b.stats.hash) b.stats.hash = bundleContentHash(b);
    return { result: { type: 'bundle', bundle: b } as JobResult, transfer: bundleTransfer(b) };
  };

  return {
    get ctx() { if (!built) throw new Error('handler: install not opened yet'); return built; },
    async run(job: Job) {
      switch (job.type) {
        case 'ext':
          return reply(await bundle(bundleCacheKey(job.metr, job.sector.index, 'ext', job.tier, job.params),
            async () => buildExterior(await open(), job.sector, job.tier, job.params)));
        case 'int':
          // docs/PERF.md frame round 12: `-p`: entries made since bundles carry their picks (stats.picks)
          return reply(await bundle(bundleCacheKey(job.metr, job.sector.index, 'int', job.lightmaps ? 1 : 0) + `-${job.cell}-${job.radius}-${job.vradius}-p`,
            async () => buildInterior(await open(), job.sector, { lightmaps: job.lightmaps, props: true, centre: job.centre, radius: job.radius, vradius: job.vradius })));
        case 'intIndex': {
          // docs/PERF.md frame round 16: packed placement AABBs (6 f32s per placement), cached once per sector
          const key = bundleCacheKey(job.metr, job.sector.index, 'int', 0) + '-idx';
          if (cache) {
            const hit = await cache.get(key);
            if (hit && hit.byteLength % 24 === 0) {
              const boxes = new Float32Array(hit.byteLength / 4);
              new Uint8Array(boxes.buffer).set(hit);
              return { result: { type: 'intIndex', boxes }, transfer: [boxes.buffer] };
            }
          }
          const boxes = await buildInteriorIndex(await open(), job.sector);
          if (cache) void cache.put(key, new Uint8Array(boxes.buffer.slice(boxes.byteOffset, boxes.byteOffset + boxes.byteLength)));
          return { result: { type: 'intIndex', boxes }, transfer: [boxes.buffer] };
        }
        case 'intPart':
          // docs/PERF.md frame round 16: one placement cached independently of camera cell / radius
          return reply(await bundle(bundleCacheKey(job.metr, job.sector.index, 'int', job.lightmaps ? 1 : 0) + `-part-${job.index}`,
            async () => buildInteriorPart(await open(), job.sector, job.index, { lightmaps: job.lightmaps, props: true })));
        case 'slod':
          return reply(await bundle(bundleCacheKey(job.metr, job.sector.index, 'slod', 0),
            async () => buildSlod(await open(), job.sector, job.rid)));
        case 'hlod':
          // [lod] a cluster of silhouettes (src/world/hlod.ts); each sector's own silhouette is cached on the way
          return reply(await bundle(job.key, async () => {
            const parts: SectorBundle[] = [];
            for (const s of job.sectors) {
              try { parts.push(await bundle(bundleCacheKey(job.metr, s.info.index, 'slod', 0), async () => buildSlod(await open(), s.info, s.rid))); } catch { /* skip */ }
            }
            return mergeSilhouettes(parts, job.id, job.place);
          }));
        case 'textures': {
          const out: DecodedTexture[] = [];
          await Promise.all(job.rids.map(async (rid) => {
            const key = `tex-${(rid >>> 0).toString(16)}-${o.supportsBC ? 'bc' : 'rgba'}`;
            try {
              const hit = cache ? await cache.get(key) : null;
              // docs/PERF.md "Hosted load": an empty entry says the install has no such texture (or it doesn't decode),
              // so a worker with prebuilt data doesn't open the install to find that out
              if (hit) { if (hit.length) out.push(decodeTextureBlob(hit)); return; }
              const ctx = await open();
              if (!ctx.store.has(rid)) { if (cache) void cache.put(key, new Uint8Array(0)); return; }
              const t = decodeTexture(rid, await ctx.store.read(rid), o.supportsBC, ctx.wasm);
              if (cache) void cache.put(key, t ? encodeTexture(t) : new Uint8Array(0)); // written after the reply (docs/PERF.md)
              if (t) out.push(t);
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
            // docs/PERF.md frame round 29: a baked room lightmap is derived data too (prebuilt by tools/prebuild.ts, else
            // kept in OPFS), so a hosted client doesn't fetch and parse the interior's .iprf records to bake it again
            const ck = lightmapCacheKey(key);
            try {
              const hit = cache ? await cache.get(ck) : null;
              if (hit) { if (hit.length) out.push(decodeTextureBlob(hit)); continue; }
              const ctx = await open();
              const ip = await iprf(ctx, rid);
              const r = ip?.rooms[room];
              const lm = ip && r ? bakeRoomLightmap(ip, r) : null;
              const t = lm ? rgbaTexture(key, lm.width, lm.height, lm.rgba, false) : null;
              if (cache) void cache.put(ck, t ? encodeTexture(t) : new Uint8Array(0));
              if (t) out.push(t);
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
            try { all = slodRidsFromLta(new TextDecoder('latin1').decode(await (await open()).store.readPath('rezmap.lta'))); } catch { /* no lta */ }
            if (cache) await cache.put('slod-index', new TextEncoder().encode(JSON.stringify([...all])));
          }
          const index: [string, number][] = [];
          for (const p of job.paths) { const r = all.get(p); if (r !== undefined) index.push([p, r]); }
          return { result: { type: 'slodIndex', index }, transfer: [] };
        }
        case 'gobTables': {
          // docs/PERF.md "Laptop load": the 44 MB attribute section walked once here (or the entry read from the
          // derived cache / a host), not twice on the page's main thread
          let bytes = cache ? await cache.get(GOB_TABLES_KEY) : null;
          if (!bytes?.length) {
            const src = await (await open()).store.fs.open(GOB_PACK);
            const h = parseGobHeader(await src.read(GOB_START, 0x28));
            const attrs = await src.read(GOB_START + h.attrsAt, h.componentsAt - h.attrsAt);
            bytes = packGobTables({ info: parseInfoFields(attrs), model: parseModelFields(attrs) });
            if (cache) void cache.put(GOB_TABLES_KEY, bytes.slice());
          }
          return { result: { type: 'blob', bytes }, transfer: [bytes.buffer as ArrayBuffer] };
        }
        case 'uiArt': {
          // docs/PERF.md "HUD round 7": a cold HUD texture (TXA -> RGBA -> PNG) off the page's main thread; the PNG
          // goes to the same cache entry the page reads on a warm load. No OffscreenCanvas: null (the page decodes).
          let bytes: Uint8Array | null = null;
          if (typeof OffscreenCanvas !== 'undefined') {
            const ctx = await open();
            if (ctx.store.has(job.rid)) {
              const px = txaToRgba(parseTxa(await ctx.store.read(job.rid)));
              const c = new OffscreenCanvas(px.width, px.height);
              c.getContext('2d')!.putImageData(new ImageData(px.rgba, px.width, px.height), 0, 0);
              bytes = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
              if (cache) void cache.put(uiArtCacheKey(job.rid), bytes.slice());
            }
          }
          return { result: { type: 'blob', bytes }, transfer: bytes ? [bytes.buffer as ArrayBuffer] : [] };
        }
        case 'navpack': {
          // docs/PERF.md "Laptop load": the record reads and parsing of a sector's nav and statics happen here; the page
          // gets the packed form (flat arrays, transferred) and only turns it into objects
          const key = navPackKey(job.metr, job.sector.index);
          let bytes = cache ? await cache.get(key) : null;
          if (!bytes?.length) {
            const ctx = await open();
            bytes = packSectorNav(await buildSectorNavPack(ctx.store, job.sector, navInteriors));
            if (cache) void cache.put(key, bytes.slice());
          }
          return { result: { type: 'blob', bytes }, transfer: [bytes.buffer as ArrayBuffer] };
        }
        case 'sky': {
          // docs/PERF.md "Hosted load": the parsed sky is a derived entry too (prebuilt for a host), so a worker with
          // prebuilt data doesn't open the install for it
          const key = `sky-${(job.env || 'default').toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
          const hit = cache ? await cache.get(key) : null;
          if (hit) {
            try { const sky = unpackSky(hit); return { result: { type: 'sky', sky }, transfer: valueTransfer(sky) }; } catch { /* rebuild */ }
          }
          const sky = await loadSky((await open()).store, job.env);
          if (cache) void cache.put(key, packSky(sky));
          return { result: { type: 'sky', sky }, transfer: [] };
        }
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
                else { const b = decodeBundle(part); b.stats = { ...b.stats, cached: true, ...(b.layer === 'ext' && !b.stats.hash ? { hash: bundleContentHash(b) } : {}) }; bundles.push(b); }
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

/** The sky as a derived entry (its tsec's by-name index is rebuilt on the way back). */
export function packSky(s: SkyAssets): Uint8Array { return encodeValue({ ...s, tsec: s.tsec ? { ...s.tsec, byName: undefined } : null }); }
export function unpackSky(b: Uint8Array): SkyAssets {
  const s = decodeValue<SkyAssets>(b);
  if (s.tsec) s.tsec.byName = new Map(s.tsec.properties.map((x) => [x.name, x]));
  return s;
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
