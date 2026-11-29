import { AssetStore } from '../assets';
import { Material, mergeMaterialLibraries } from '../formats/mla';
import { Eprf, Prop, StaticMesh, parseEprf, parseProp } from '../formats/mesh';
import { SectorInfo, parseMetr } from '../formats/metr';
import { PrefabInstance, PropInstance, Quat, Vec3, parseSid } from '../formats/sid';
import { MxoWasm } from '../wasm';

/** One draw: a run of the shared index buffer, one texture. */
export interface Batch {
  sector: number;
  texture: number;
  firstIndex: number;
  indexCount: number;
  baseVertex: number;
  /** World-space bounds of the batch, for culling. */
  min: number[];
  max: number[];
}

export interface SectorBounds { index: number; name: string; min: Vec3; max: Vec3 }

export interface DistrictGeometry {
  vertices: Float32Array; // 8 floats per vertex, world space
  indices: Uint32Array;   // relative to each batch's baseVertex
  batches: Batch[];
  sectors: SectorBounds[];
  textures: number[];
  stats: {
    sectors: number; prefabInstances: number; propInstances: number; uniquePrefabs: number; uniqueProps: number;
    triangles: number; vertices: number; missing: number; parseMs: number; bakeMs: number; bytesRead: number;
  };
}

/** 3x4 row-major affine matrix. */
export type Mat34 = Float32Array;

export function quarterTurnMatrix(rotation: number, t: Vec3): Mat34 {
  // local (x, z) -> 0 (x, z), 1 (z, -x), 2 (-x, -z), 3 (-z, x)
  const R = [
    [1, 0, 0, 0, 1, 0, 0, 0, 1],
    [0, 0, 1, 0, 1, 0, -1, 0, 0],
    [-1, 0, 0, 0, 1, 0, 0, 0, -1],
    [0, 0, -1, 0, 1, 0, 1, 0, 0],
  ][rotation & 3];
  return new Float32Array([R[0], R[1], R[2], t[0], R[3], R[4], R[5], t[1], R[6], R[7], R[8], t[2]]);
}

export function quatMatrix(q: Quat, t: Vec3): Mat34 {
  let [x, y, z, w] = q;
  const n = Math.hypot(x, y, z, w) || 1;
  x /= n; y /= n; z /= n; w /= n;
  return new Float32Array([
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), t[0],
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), t[1],
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y), t[2],
  ]);
}

export function mul34(a: Mat34, b: Mat34): Mat34 {
  const o = new Float32Array(12);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      o[r * 4 + c] = a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + (c === 3 ? a[r * 4 + 3] : 0);
    }
  }
  return o;
}

export interface LoadOptions {
  /** Sector indices to load (default: all in the world). */
  sectors?: number[];
  includeProps?: boolean;
  onProgress?: (msg: string) => void;
}

export async function loadWorldIndex(store: AssetStore, metrPath: string): Promise<SectorInfo[]> {
  return parseMetr(await store.readPath(metrPath));
}

export async function loadDistrict(store: AssetStore, wasm: MxoWasm, all: SectorInfo[], opts: LoadOptions = {}): Promise<DistrictGeometry> {
  const t0 = performance.now();
  const bytes0 = store.bytesRead;
  const want = opts.sectors ? new Set(opts.sectors) : undefined;
  const sectors = all.filter((s) => !want || want.has(s.index));
  const materials: Map<string, Material> = mergeMaterialLibraries(await store.readMaterialLibraries());
  const eprfs = new Map<number, Eprf | null>();
  const props = new Map<number, Prop | null>();
  let missing = 0, prefabInstances = 0, propInstances = 0;

  const getEprf = async (rid: number) => {
    if (!eprfs.has(rid)) {
      try { eprfs.set(rid, store.has(rid) ? parseEprf(await store.read(rid)) : null); } catch { eprfs.set(rid, null); }
    }
    return eprfs.get(rid)!;
  };
  const getProp = async (rid: number) => {
    if (!props.has(rid)) {
      try { props.set(rid, store.has(rid) ? await parseProp(await store.read(rid)) : null); } catch { props.set(rid, null); }
    }
    return props.get(rid)!;
  };

  // (sector, texture) -> meshes to bake
  type Item = { vertices: Float32Array; indices: Uint16Array; matrix: Mat34 };
  const groups = new Map<string, { sector: number; texture: number; items: Item[] }>();
  const add = (sector: number, texture: number, mesh: StaticMesh, matrix: Mat34) => {
    const key = sector + ':' + texture;
    let g = groups.get(key);
    if (!g) { g = { sector, texture, items: [] }; groups.set(key, g); }
    g.items.push({ vertices: mesh.vertices, indices: mesh.indices, matrix });
  };
  const addProp = async (sector: number, pi: PropInstance, parent: Mat34) => {
    const p = await getProp(pi.rid);
    if (!p) { missing++; return; }
    propInstances++;
    const m = mul34(parent, quatMatrix(pi.rotation, pi.position));
    for (const mesh of p.meshes) {
      let tex = p.textures[mesh.slot] ?? 0;
      if (!tex) tex = materials.get(pi.tokens[mesh.slot] ?? '')?.base ?? 0;
      add(sector, tex, mesh, m);
    }
  };

  const bounds: SectorBounds[] = [];
  let n = 0;
  for (const s of sectors) {
    if (++n % 16 === 0) opts.onProgress?.(`sector ${n}/${sectors.length}`);
    if (!store.has(s.sid)) { missing++; continue; }
    const st = parseSid(await store.read(s.sid));
    const corner: Vec3 = [s.min[0], 0, s.min[2]];
    const sectorM = quarterTurnMatrix(0, corner);
    bounds.push({ index: s.index, name: s.name, min: [...s.min], max: [...s.max] });
    for (const pf of st.prefabs) {
      const e = await getEprf(pf.rid);
      if (!e || !e.lods.length) { missing++; continue; }
      prefabInstances++;
      const m = prefabMatrix(pf, corner);
      for (const mesh of e.lods[0].meshes) {
        const mat = materials.get(pf.tokens[mesh.slot] ?? '');
        add(s.index, mat?.base ?? 0, mesh, m);
      }
      if (opts.includeProps !== false) for (const pi of pf.props) await addProp(s.index, pi, m);
    }
    if (opts.includeProps !== false) for (const pi of st.props) await addProp(s.index, pi, sectorM);
  }
  const parseMs = performance.now() - t0;

  // Bake: one WASM call per group, concatenated into shared buffers.
  const t1 = performance.now();
  const baked: { g: { sector: number; texture: number }; v: Float32Array; i: Uint32Array }[] = [];
  let nv = 0, ni = 0;
  for (const g of groups.values()) {
    // keep each batch under 2^32 / 8 floats and split very large ones for culling granularity
    const r = wasm.bake(g.items);
    baked.push({ g, v: r.vertices, i: r.indices });
    nv += r.vertices.length / 8; ni += r.indices.length;
  }
  const vertices = new Float32Array(nv * 8);
  const indices = new Uint32Array(ni);
  const batches: Batch[] = [];
  let vo = 0, io = 0;
  baked.sort((a, b) => a.g.texture - b.g.texture || a.g.sector - b.g.sector);
  for (const b of baked) {
    vertices.set(b.v, vo * 8);
    indices.set(b.i, io);
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k < b.v.length; k += 8) {
      for (let a = 0; a < 3; a++) { const x = b.v[k + a]; if (x < min[a]) min[a] = x; if (x > max[a]) max[a] = x; }
    }
    batches.push({ sector: b.g.sector, texture: b.g.texture, firstIndex: io, indexCount: b.i.length, baseVertex: vo, min, max });
    vo += b.v.length / 8; io += b.i.length;
  }
  const bakeMs = performance.now() - t1;
  const textures = [...new Set(batches.map((b) => b.texture))].filter(Boolean);
  return {
    vertices, indices, batches, sectors: bounds, textures,
    stats: {
      sectors: bounds.length, prefabInstances, propInstances,
      uniquePrefabs: [...eprfs.values()].filter(Boolean).length, uniqueProps: [...props.values()].filter(Boolean).length,
      triangles: ni / 3, vertices: nv, missing, parseMs, bakeMs, bytesRead: store.bytesRead - bytes0,
    },
  };
}

/** Prefab placement: quarter turn about Y, then pivot, then the sector corner (client.dll 0x6246b0c0). */
export function prefabMatrix(pf: PrefabInstance, corner: Vec3): Mat34 {
  return quarterTurnMatrix(pf.rotation, [pf.pivot[0] + corner[0], pf.pivot[1] + corner[1], pf.pivot[2] + corner[2]]);
}

/** Sectors nearest to a centre sector (by box centre), for loading a neighbourhood of a big district. */
export function nearestSectors(all: SectorInfo[], centre: SectorInfo, count: number): SectorInfo[] {
  const c = (s: SectorInfo) => [(s.min[0] + s.max[0]) / 2, (s.min[2] + s.max[2]) / 2];
  const [cx, cz] = c(centre);
  return [...all].sort((a, b) => {
    const [ax, az] = c(a), [bx, bz] = c(b);
    return Math.hypot(ax - cx, az - cz) - Math.hypot(bx - cx, bz - cz);
  }).slice(0, count);
}
