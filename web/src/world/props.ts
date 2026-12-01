/**
 * [world8] Game-object props: the statics of .sid / .sidi (src/world/objects.ts sectorStatics) that have a model in
 * gameobjects.gob (`Model/DescriptionID`) but are neither doors nor hardline booths, which the objects layer draws:
 * filing cabinets, computers, desks, dressers, light switches, boxes, newspaper machines, the seated and standing
 * "_Prop" NPCs. (Benches, couches and chairs are part of the building meshes: their statics are the invisible
 * "Stance Site Invis …" seats, and most statics are such markers and spawners without a model; tools/probe-props.ts.)
 *
 * Models: a `.moa` (rigged, as doors: CharacterLibrary.loadMoa) or a `.prop` (static SIMP mesh, turned into a one-bone
 * CharacterModel by propCharacterModel). Both draw through CharacterRenderer, so they follow the scene contract:
 * renderer.colorFormat (HDR), the pass's sample count (sampleCountFor), sun shadows (drawShadow). Still props write no
 * motion (camera motion from depth covers them); props with a looping clip (the "_Prop" NPCs, AnimationID0) are on a
 * second renderer that forwards drawMotion.
 *
 * Streaming: the props layer reads the statics the objects layer already holds (WorldObjects.addSector, called by
 * play.ts with the nav sectors), so it streams with them. Which props are drawn is decided between frames (a timer,
 * never while a frame is encoding, so destroying a hidden prop's buffers can't hit a pass in flight): the nearest
 * `maxDrawn` within `drawRadius` (scaled by settings.drawDistance) of the last eye, interior statics also within
 * `heightRadius` of it (the storeys the world streams).
 * `objects.reset()` (a world change) releases every instance, model buffer and texture (onReset hook).
 *
 * Interaction (lane B): `onUse(goid | predicate, handler)` registers a handler, `use(pos)` runs the nearest registered
 * prop's handler, `pick(pos)` returns the nearest prop static with its server id (mxoId: the static use RPC,
 * objects.ts staticUseRecord), and `playClip(id, n)` plays a prop's AnimationID<n> (e.g. a filing cabinet opening).
 */
import type { AssetStore } from '../assets';
import { parseAna } from '../formats/ana';
import { parseRlb } from '../formats/rlb';
import { parseProp, type Prop } from '../formats/mesh';
import { bindClip, type Clip } from '../character/animation';
import { Character } from '../character/character';
import { CharacterLibrary, type CharacterModel, type CharacterPiece } from '../character/library';
import type { MaterialTraits } from '../character/material';
import { Rig } from '../character/rig';
import { fromRotTrans, type Mat4 } from '../character/math';
import { aabbVisible } from '../render/math';
import { CharacterRenderer } from '../render/skinned';
import type { Drawable, FrameContext } from '../render/renderer';
import type { MotionContext } from '../render/post/contract';
import type { ShadowContext } from '../render/post/shadows';
import type { SettingsStore } from '../render/settings';
import { DRAWN_GOIDS, type ObjectCatalog, type ObjectIndex, type ObjectLook, type StaticObject, type V3 } from './objects';

export type PropKind = 'door' | 'booth' | 'nomodel' | 'prop';

/** What a static is to the props layer: drawn elsewhere (door, booth), nothing to draw (no model), or a prop. */
export function propKind(o: Pick<StaticObject, 'door' | 'goid'>, look: Pick<ObjectLook, 'model'> | null): PropKind {
  if (o.door) return 'door';
  if (DRAWN_GOIDS.has(o.goid)) return 'booth';
  if (!look?.model) return 'nomodel';
  return 'prop';
}

/** Traits of a .prop mesh: the world's default style for untokened props (lit, alpha-tested at 0.5, two-sided). */
export const PROP_TRAITS: MaterialTraits = {
  colorMod: false, decal: false, decalUV2: false, alphaBlend: false, alphaTest: true, twoSided: true, fullbright: false, hidden: false,
};

/**
 * A static .prop (SIMP) as a one-bone CharacterModel, so it draws through CharacterRenderer like the .moa props:
 * every vertex on bone 0 with weight 1, the bind pose identity, each mesh's texture from the prop's TEXT list.
 * `textures` holds the .txa bytes by rid (the renderer uploads them).
 */
export function propCharacterModel(name: string, prop: Prop, textures: Map<number, Uint8Array>, rid = 0): CharacterModel {
  const rig = new Rig();
  rig.addPseudoBone('root', -1);
  const pieces: CharacterPiece[] = [];
  const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const m of prop.meshes) {
    const n = m.vertexCount;
    if (!n || !m.indices.length) continue;
    const positions = new Float32Array(n * 3), normals = new Float32Array(n * 3), uvs = new Float32Array(n * 2);
    for (let v = 0; v < n; v++) {
      const a = v * 8;
      positions.set(m.vertices.subarray(a, a + 3), v * 3);
      normals.set(m.vertices.subarray(a + 3, a + 6), v * 3);
      uvs.set(m.vertices.subarray(a + 6, a + 8), v * 2);
      for (let k = 0; k < 3; k++) { const x = m.vertices[a + k]; if (x < min[k]) min[k] = x; if (x > max[k]) max[k] = x; }
    }
    const weights = new Float32Array(n * 4);
    for (let v = 0; v < n; v++) weights[v * 4] = 1;
    const joints = new Uint16Array(n * 4);
    const tex = prop.textures[m.slot] ?? 0;
    pieces.push({
      mesh: rid,
      lod: { kind: 0, distance: 0, format: 0x13, uvSets: 1, vertexCount: n, positions, normals, uvs, uvs2: uvs, joints, weights, indices: m.indices, bones: [0] },
      joints,
      material: { token: '', traits: PROP_TRAITS, base: textures.has(tex) ? tex : 0, cmap: 0, decal: 0, tint: [1, 1, 1] },
    });
  }
  if (!pieces.length) { min.fill(0); max.fill(0); }
  return {
    name, rig, skeleton: 0, animGroups: [], pieces, textures, min, max, groundOffset: -min[1], clips: [], source: {}, notes: [],
    loadClip: async () => undefined,
  };
}

/**
 * Stand a model on the record's origin when it reaches below it (door and cabinet models are centred on their origin;
 * a record's origin is on the floor: WORLDOBJ.md, DOOR_ABOVE_RECORD), else draw it at the origin as authored.
 */
export const standsOnGround = (m: Pick<CharacterModel, 'min'>) => m.min[1] < -1;

/** The nearest `max` of `items` within `radius` (XZ) and `height` (Y) of `eye`, nearest first. */
/** Props grid cell size (world units) and how far the eye moves before a refresh redoes the nearest set. */
const CELL = 1024;
const REFRESH_MOVE = 64;
const cellKey = (cx: number, cz: number) => cx * 65536 + cz;
const cellOf = (x: number, z: number) => cellKey(Math.floor(x / CELL), Math.floor(z / CELL));

export function nearestWithin<T extends { pos: readonly number[] }>(items: Iterable<T>, eye: readonly number[], radius: number, height: number, max: number): { item: T; d: number }[] {
  const out: { item: T; d: number }[] = [];
  for (const item of items) {
    if (Math.abs(item.pos[1] - eye[1]) > height) continue;
    const d = Math.hypot(item.pos[0] - eye[0], item.pos[2] - eye[2]);
    if (d <= radius) out.push({ item, d });
  }
  out.sort((a, b) => a.d - b.d);
  if (out.length > max) out.length = max;
  return out;
}

/** One statics-per-spot rule (as the objects layer): of the statics one server id names at one spot, the first only. */
export function dedupeByServerId<T extends { mxoId: number; pos: readonly number[] }>(list: T[], within = 5): T[] {
  const placed = new Map<number, (readonly number[])[]>();
  const out: T[] = [];
  for (const o of list) {
    const at = placed.get(o.mxoId);
    if (at?.some((p) => Math.hypot(p[0] - o.pos[0], p[1] - o.pos[1], p[2] - o.pos[2]) < within)) continue;
    if (at) at.push(o.pos); else placed.set(o.mxoId, [o.pos]);
    out.push(o);
  }
  return out;
}

/** Is a record's orientation more than a turn about +Y (wall-mounted billboards: Ad_bldgside_*)? */
export const tilted = (q: readonly number[]) => Math.hypot(q[0], q[2]) > 0.02;

/**
 * A prop placed with its record's full orientation (Character draws by yaw only; 291 of 6,042 statics around the
 * Slums spawn are tilted, all of them wall-mounted). The same matrix as Character's for a pure yaw.
 */
/**
 * docs/PERF.md frame round 10: seconds between an animated prop's pose updates. On screen within 3,000 units, every
 * frame; then 30 and 15 times a second, 8 beyond 10,000; off screen at most 10 times a second (the avatars' ANIM_LOD).
 */
export function propAnimInterval(distance: number, onScreen: boolean): number {
  const near = distance < 3000 ? 0 : distance < 6000 ? 1 / 30 : distance < 10000 ? 1 / 15 : 1 / 8;
  return onScreen ? near : Math.max(1 / 10, near);
}

export class PropCharacter extends Character {
  constructor(model: CharacterModel, pos: V3, readonly quat: readonly number[]) { super(model, { position: pos }); }
  /** docs/PERF.md frame round 10: seconds between pose updates (propAnimInterval), and the time not yet played. */
  interval = 0;
  private pending = 0;
  poseUpdates = 0;
  override update(dt: number): void {
    this.pending += dt;
    if (this.pending < this.interval) return;
    super.update(Math.min(this.pending, 1));
    this.pending = 0;
    this.poseUpdates++;
  }
  override matrix(out: Mat4 = new Float32Array(16)): Mat4 {
    const y = this.standOnGround ? this.model.groundOffset * this.scale : 0;
    return fromRotTrans(this.quat, [this.position[0], this.position[1] + y, this.position[2]], out);
  }
}

export interface PropInfo {
  key: string;
  mxoId: number;
  goid: number;
  /** The gob name ("Filing Cabinet", "Computer", …). */
  name: string;
  static: StaticObject;
  pos: V3;
  yaw: number;
  drawn: boolean;
  /** Model name once loaded. */
  model: string | null;
  /** XZ distance from the query point (pick / use / drawnNear). */
  distance?: number;
}

export type PropMatch = number | ((p: PropInfo) => boolean);
export type PropHandler = (p: PropInfo) => void | Promise<void>;

interface LoadedModel { model: CharacterModel; clips: (Clip | undefined)[]; animated: boolean; ground: boolean; radius: number }
interface Shown { key: string; o: StaticObject; character?: Character; renderer?: CharacterRenderer; failed?: string; loaded?: LoadedModel }

/** The part of WorldObjects the props layer uses (statics, the server's live views, the gob catalog, the reset hook). */
export type PropSource = ObjectIndex & { catalog: ObjectCatalog | null; onReset?: Set<() => void> };

/** What the props layer reports for checks (WorldProps.stats). */
export type PropStats = ReturnType<WorldProps['stats']>;

/**
 * The props layer as the page uses it (checks and lane B's use hooks): `WorldProps`, or with the render worker
 * `PropsRemote` (src/world/objects-remote.ts: picks and handlers on the page, drawing in the worker).
 */
export interface PropsApi {
  log: (s: string) => void;
  readonly failures: Map<number, string>;
  candidates(): StaticObject[];
  refresh(eye?: readonly number[] | null): void;
  stats(near?: readonly number[], radius?: number): PropStats;
  drawnNear(pos: readonly number[], radius?: number): PropInfo[];
  pick(pos: readonly number[], radius?: number, filter?: (p: PropInfo) => boolean, height?: number): PropInfo | null;
  onUse(match: PropMatch, handler: PropHandler): () => void;
  use(pos: readonly number[], radius?: number, height?: number): Promise<PropInfo | null>;
  playClip(id: string | number, n: number, loop?: boolean): boolean;
  reset(): void;
  dispose(): void;
}

export interface WorldPropsOptions {
  decodeBC?: (f: 1 | 2 | 3, d: Uint8Array, w: number, h: number) => Uint8Array;
  /** Graphics settings: `props` switches the layer, `drawDistance` scales drawRadius. */
  settings?: SettingsStore;
  /** XZ draw radius at draw distance 1 (default 2500). */
  drawRadius?: number;
  /** Vertical reach (default 1500: about the interiors' streaming window, world.ts INTERIOR_VRADIUS). */
  heightRadius?: number;
  /** At most this many props drawn at once, nearest first (default 300). */
  maxDrawn?: number;
  /** Re-plan period in ms (default 150). */
  periodMs?: number;
}

export class WorldProps implements Drawable, PropsApi {
  readonly order = 12;
  readonly still: CharacterRenderer;
  readonly moving: CharacterRenderer;
  readonly lib: CharacterLibrary;
  log: (s: string) => void = () => {};
  drawRadius: number;
  heightRadius: number;
  maxDrawn: number;
  readonly failures = new Map<number, string>();
  private looks = new Map<number, ObjectLook | null>();
  private lookLoading = new Set<number>();
  private models = new Map<number, Promise<LoadedModel>>();
  private shown = new Map<string, Shown>();
  private handlers: { match: PropMatch; handler: PropHandler }[] = [];
  private eye: number[] | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private generation = 0;
  private lastDraw = { drawCalls: 0, triangles: 0, culled: 0 };
  private lastTime = 0;
  private resetHook = () => this.reset();
  /** docs/RENDER-WORKER.md: bumped when what is shown changes (a model loaded or failed, a prop hidden, a reset). */
  version = 0;

  constructor(device: GPUDevice, format: GPUTextureFormat, readonly store: AssetStore, readonly objects: PropSource, private o: WorldPropsOptions = {}) {
    this.lib = new CharacterLibrary(store);
    const ro = { depthFormat: 'depth32float' as GPUTextureFormat, depthCompare: 'greater' as GPUCompareFunction, decodeBC: o.decodeBC, cullBackFaces: false };
    // docs/PERF.md frame round 3: still props cast shadows from recorded bundles
    this.still = new CharacterRenderer(device, format, { ...ro, staticShadows: true });
    this.moving = new CharacterRenderer(device, format, ro);
    this.drawRadius = o.drawRadius ?? 2500;
    this.heightRadius = o.heightRadius ?? 1500;
    this.maxDrawn = o.maxDrawn ?? 300;
    objects.onReset?.add(this.resetHook);
    if (typeof setInterval !== 'undefined') this.timer = setInterval(() => this.refresh(), o.periodMs ?? 150);
  }

  get enabled(): boolean { return this.o.settings?.settings.props !== false; }
  /**
   * The draw radius now: drawRadius x settings.drawDistance, the distance capped at 1.5x. Props are desk-sized: at 4x
   * (10,000 units) they were sub-pixel, and up to 300 of them each drew into every shadow cascade (docs/PERF.md, [lod]).
   */
  get radius(): number { return this.drawRadius * Math.min(1.5, this.o.settings?.settings.drawDistance ?? 1); }

  private look(goid: number): ObjectLook | null | undefined {
    if (this.looks.has(goid)) return this.looks.get(goid);
    const cat = this.objects.catalog;
    if (cat && !this.lookLoading.has(goid)) {
      this.lookLoading.add(goid);
      cat.look(goid).then((l) => this.looks.set(goid, l), () => this.looks.set(goid, null)).finally(() => this.lookLoading.delete(goid));
    }
    return undefined;
  }

  /**
   * docs/PERF.md frame round 4: the candidates and a grid of them, rebuilt only when the statics, the loaded looks, the
   * catalog or the world change (the refresh timer scanned every static of the district, ~15,600 at Mara, every 150 ms).
   */
  private cand: { key: string; list: StaticObject[]; grid: Map<number, StaticObject[]> } | null = null;
  /** The last refresh's inputs: an unchanged eye (within REFRESH_MOVE), live set and candidates skip the next one. */
  private refreshed: { eye: number[]; live: string; key: string; radius: number } | null = null;
  /** Candidate rebuilds and refreshes that did any work (tests and docs/PERF.md). */
  readonly work = { rebuilds: 0, refreshes: 0, skipped: 0 };

  private candKey(): string { return `${this.generation}:${this.objects.statics.length}:${this.looks.size}:${this.objects.catalog ? 1 : 0}`; }

  private candidateIndex(): { list: StaticObject[]; grid: Map<number, StaticObject[]> } {
    const key = this.candKey();
    if (this.cand?.key === key) return this.cand;
    const list: StaticObject[] = [];
    const grid = new Map<number, StaticObject[]>();
    for (const s of this.objects.statics) {
      if (s.door || DRAWN_GOIDS.has(s.goid)) continue;
      const l = this.look(s.goid);
      if (!l || propKind(s, l) !== 'prop') continue;
      list.push(s);
      const c = cellOf(s.pos[0], s.pos[2]);
      const cell = grid.get(c);
      if (cell) cell.push(s); else grid.set(c, [s]);
    }
    this.work.rebuilds++;
    // look() may have started loads: the key is taken after them, so their arrival rebuilds once more
    this.cand = { key: this.candKey(), list, grid };
    return this.cand;
  }

  /** Every loaded prop static (doors, booths and model-less statics left out; looks still loading are skipped). */
  candidates(): StaticObject[] { return this.candidateIndex().list; }

  /** The candidates in the grid cells that a circle of `radius` around (x, z) touches. */
  private candidatesNear(x: number, z: number, radius: number): StaticObject[] {
    const { grid } = this.candidateIndex();
    const out: StaticObject[] = [];
    const x0 = Math.floor((x - radius) / CELL), x1 = Math.floor((x + radius) / CELL);
    const z0 = Math.floor((z - radius) / CELL), z1 = Math.floor((z + radius) / CELL);
    for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
      const cell = grid.get(cellKey(cx, cz));
      if (cell) for (const s of cell) out.push(s);
    }
    return out;
  }

  /**
   * Choose what is drawn: the nearest props around the last eye, without those the server has a live view of (the
   * objects layer draws the view). Runs on a timer between frames; call it directly only between frames too.
   */
  refresh(eye: readonly number[] | null = this.eye): void {
    const want = new Map<string, StaticObject>();
    if (eye && this.enabled) {
      const live = new Set<number>();
      for (const v of this.objects.views.values()) if (v.statik) live.add(v.statik.mxoId);
      // docs/PERF.md frame round 4: nothing that decides the set changed since the last refresh: keep it
      const liveKey = [...live].sort((a, b) => a - b).join(','), key = this.candKey(), radius = this.radius;
      const r = this.refreshed;
      if (r && r.key === key && r.live === liveKey && r.radius === radius
        && Math.hypot(eye[0] - r.eye[0], eye[2] - r.eye[2]) < REFRESH_MOVE && Math.abs(eye[1] - r.eye[1]) < REFRESH_MOVE) { this.work.skipped++; return; }
      this.refreshed = { eye: [eye[0], eye[1], eye[2]], live: liveKey, key, radius };
      this.work.refreshes++;
      // The height window is for interiors (stacked storeys stream by the camera's storey); exterior statics (traffic
      // lights, billboards high on building sides) are seen from the street at any height.
      const near = nearestWithin(this.candidatesNear(eye[0], eye[2], radius).filter((s) => !live.has(s.mxoId)), eye, radius, Infinity, Infinity)
        .filter((x) => x.item.source !== 'interior' || Math.abs(x.item.pos[1] - eye[1]) <= this.heightRadius);
      for (const s of dedupeByServerId(near.map((x) => x.item)).slice(0, this.maxDrawn)) want.set(s.key, s);
    }
    else this.refreshed = null;
    for (const key of [...this.shown.keys()]) if (!want.has(key)) this.hide(key);
    for (const [key, s] of want) if (!this.shown.has(key)) this.show(key, s);
  }

  private loadModel(goid: number): Promise<LoadedModel> {
    let p = this.models.get(goid);
    if (!p) {
      p = (async () => {
        const look = this.looks.get(goid);
        if (!look?.model) throw new Error(`goid ${goid}: no model`);
        if (!this.store.has(look.model)) throw new Error(`goid ${goid}: model ${look.model.toString(16)} not in the install`);
        const bytes = await this.store.read(look.model);
        let prop: Prop | null = null;
        try { prop = await parseProp(bytes); } catch { prop = null; } // not a SIMP chunk file: a .moa
        let model: CharacterModel;
        if (prop) {
          const textures = new Map<number, Uint8Array>();
          for (const t of new Set(prop.textures)) if (t && this.store.has(t)) textures.set(t, await this.store.read(t));
          model = propCharacterModel(look.name, prop, textures, look.model);
        } else model = await this.lib.loadMoa(look.model);
        if (!model.pieces.length) throw new Error(`goid ${goid}: model has no pieces`);
        const clip = async (rid: number, i: number) => (rid && this.store.has(rid) ? bindClip(`anim${i}`, parseAna(await this.store.read(rid)), model.rig) : undefined);
        const clips = prop ? [] : await Promise.all(look.anims.map((rid, i) => clip(rid, i).catch(() => undefined)));
        // [s8social vendors] A GO with a looping idle list (Model/AutoAnimLoopedRezListID: the seated merchants'
        // Male_SittingVendor_Looping.rlb) idles on that list's first clip; AnimationID0 is their standing Stand_Idle1.
        if (!prop && look.loopList && this.store.has(look.loopList)) {
          const first = await this.store.read(look.loopList).then((b) => parseRlb(b)[0]).catch(() => 0);
          const idle = first ? await clip(first, 0).catch(() => undefined) : undefined;
          if (idle) clips[0] = idle;
        }
        // A rigged character standing in as a prop ("NPC_…_Prop") holds its AnimationID0 pose in a loop.
        const animated = !prop && !!clips[0] && model.rig.bones.length > 8;
        const r = Math.max(...model.min.map(Math.abs), ...model.max.map(Math.abs), 10);
        return { model, clips, animated, ground: standsOnGround(model), radius: r };
      })();
      this.models.set(goid, p);
    }
    return p;
  }

  private show(key: string, o: StaticObject): void {
    const it: Shown = { key, o };
    this.shown.set(key, it);
    const gen = this.generation;
    this.loadModel(o.goid).then((m) => {
      if (this.shown.get(key) !== it || gen !== this.generation) return;
      // Added from a promise: between frames (never inside a frame's encoding).
      const c = new PropCharacter(m.model, o.pos, o.quat);
      c.standOnGround = m.ground && !tilted(o.quat);
      it.loaded = m; it.character = c; it.renderer = m.animated ? this.moving : this.still;
      if (m.animated && m.clips[0]) {
        const idle = m.clips[0];
        c.player.play(idle, { loop: true, restart: true, fade: 0 });
        // [s8social vendors] Character starts its own locomotion idle (Stand_Idle1) once its clips load: take it back.
        void c.ready.then(() => { if (it.character === c) c.player.play(idle, { loop: true, restart: true, fade: 0 }); });
      }
      it.renderer.add(c);
      this.version++;
    }, (e) => { it.failed = (e as Error).message; this.failures.set(o.goid, it.failed); this.version++; });
  }

  private hide(key: string): void {
    const s = this.shown.get(key);
    if (!s) return;
    if (s.character && s.renderer) s.renderer.remove(s.character);
    this.shown.delete(key);
    this.version++;
  }

  /** docs/RENDER-WORKER.md: [static key, model, failure] of every shown prop (the render worker's report to the page). */
  shownStates(): [string, string | null, string | null][] {
    const out: [string, string | null, string | null][] = [];
    for (const s of this.shown.values()) out.push([s.key, s.character?.model.name ?? null, s.failed ?? null]);
    return out;
  }

  // ------------------------------------------------------------ drawing (the scene contract through CharacterRenderer)

  drawShadow(ctx: ShadowContext): void {
    if (!this.enabled) return;
    this.still.drawShadow(ctx); this.moving.drawShadow(ctx);
  }

  drawMotion(ctx: MotionContext): void { if (this.enabled) this.moving.drawMotion(ctx); }

  /** docs/PERF.md frame round 10: false poses every animated prop every frame, as before (a test switch for A/B). */
  animLod = true;
  private boxLo = [0, 0, 0];
  private boxHi = [0, 0, 0];

  draw(f: FrameContext): void {
    this.eye = [...f.eye];
    if (!this.enabled) { this.lastDraw = { drawCalls: 0, triangles: 0, culled: 0 }; return; }
    const now = performance.now();
    const dt = this.lastTime ? Math.min(0.1, (now - this.lastTime) / 1000) : 0;
    this.lastTime = now;
    // Frustum culling for this pass only (shadows and motion see every drawn prop).
    let culled = 0;
    const lo = this.boxLo, hi = this.boxHi, eye = f.eye, lod = this.animLod;
    for (const s of this.shown.values()) {
      const c = s.character, m = s.loaded;
      if (!c || !m) continue;
      const p = c.position, r = m.radius, y = p[1] + (c.standOnGround ? m.model.groundOffset : 0);
      lo[0] = p[0] - r; lo[1] = y - r; lo[2] = p[2] - r; hi[0] = p[0] + r; hi[1] = y + r; hi[2] = p[2] + r;
      c.visible = aabbVisible(f.planes, lo, hi);
      if (!c.visible) culled++;
      // docs/PERF.md frame round 10: animated props off screen or far away are posed less often (as avatars are)
      if (s.renderer === this.moving && c instanceof PropCharacter) c.interval = lod ? propAnimInterval(Math.hypot(p[0] - eye[0], p[2] - eye[2]), c.visible) : 0;
    }
    this.moving.update(dt);
    const a = this.still.draw(f.pass, f.viewProj, f.eye), b = this.moving.draw(f.pass, f.viewProj, f.eye);
    for (const s of this.shown.values()) if (s.character) s.character.visible = true;
    this.lastDraw = { drawCalls: a.drawCalls + b.drawCalls, triangles: a.triangles + b.triangles, culled };
    f.stats.drawCalls += this.lastDraw.drawCalls; f.stats.triangles += this.lastDraw.triangles;
  }

  // ------------------------------------------------------------ checks and interaction

  private info(o: StaticObject, from?: readonly number[]): PropInfo {
    const s = this.shown.get(o.key);
    return {
      key: o.key, mxoId: o.mxoId, goid: o.goid, name: this.looks.get(o.goid)?.name ?? '', static: o, pos: o.pos, yaw: o.yaw,
      drawn: !!s?.character, model: s?.character?.model.name ?? null,
      ...(from ? { distance: Math.hypot(o.pos[0] - from[0], o.pos[2] - from[2]) } : {}),
    };
  }

  /** Counts for checks (the e2e's "props drawn near the spawn"). */
  stats(near?: readonly number[], radius = 1500) {
    let drawn = 0, loading = 0, failed = 0;
    const byName = new Map<string, number>();
    for (const s of this.shown.values()) {
      if (s.character) { drawn++; const n = this.looks.get(s.o.goid)?.name ?? String(s.o.goid); byName.set(n, (byName.get(n) ?? 0) + 1); } else if (s.failed) failed++; else loading++;
    }
    const cands = this.candidates();
    return {
      enabled: this.enabled, statics: this.objects.statics.length, props: cands.length, radius: this.radius,
      shown: this.shown.size, drawn, loading, failed, models: this.models.size,
      drawCalls: this.lastDraw.drawCalls, triangles: this.lastDraw.triangles, culled: this.lastDraw.culled,
      ...(near ? { drawnNear: this.drawnNear(near, radius).length } : {}),
      byName: Object.fromEntries([...byName].sort((a, b) => b[1] - a[1])),
      failures: Object.fromEntries(this.failures),
    };
  }

  /** Props drawn within `radius` (XZ) of a point, nearest first. */
  drawnNear(pos: readonly number[], radius = 1500): PropInfo[] {
    const out: PropInfo[] = [];
    for (const s of this.shown.values()) if (s.character && Math.hypot(s.o.pos[0] - pos[0], s.o.pos[2] - pos[2]) <= radius) out.push(this.info(s.o, pos));
    return out.sort((a, b) => a.distance! - b.distance!);
  }

  /** The nearest prop static (drawn or not) within `radius` (XZ) and `height` (Y) of a point, optionally filtered. */
  pick(pos: readonly number[], radius = 250, filter?: (p: PropInfo) => boolean, height = 250): PropInfo | null {
    for (const { item } of nearestWithin(this.candidates(), pos, radius, height, Infinity)) {
      const p = this.info(item, pos);
      if (!filter || filter(p)) return p;
    }
    return null;
  }

  /** Register a use handler for a goid or a predicate. Returns the unregister function. */
  onUse(match: PropMatch, handler: PropHandler): () => void {
    const h = { match, handler };
    this.handlers.push(h);
    return () => { const i = this.handlers.indexOf(h); if (i >= 0) this.handlers.splice(i, 1); };
  }

  private handlerFor(p: PropInfo): PropHandler | undefined {
    return this.handlers.find((h) => (typeof h.match === 'number' ? h.match === p.goid : h.match(p)))?.handler;
  }

  /** Use the nearest prop that has a handler (within radius of pos): runs it and returns the prop, else null. */
  async use(pos: readonly number[], radius = 250, height = 250): Promise<PropInfo | null> {
    const p = this.pick(pos, radius, (x) => !!this.handlerFor(x), height);
    if (!p) return null;
    await this.handlerFor(p)!(p);
    return p;
  }

  /** Play a drawn prop's AnimationID<n> (by static key or server id). False if it isn't drawn or has no such clip. */
  playClip(id: string | number, n: number, loop = false): boolean {
    for (const s of this.shown.values()) {
      if ((typeof id === 'string' ? s.key !== id : s.o.mxoId !== id) || !s.character || !s.loaded) continue;
      const clip = s.loaded.clips[n];
      if (!clip) return false;
      // A clip on a still prop: it moves now (bones change), so it needs palette updates and motion vectors.
      if (s.renderer === this.still) { this.still.remove(s.character); this.moving.add(s.character); s.renderer = this.moving; }
      s.character.player.play(clip, { loop, restart: true, fade: 0 });
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------ lifetime

  /** A world change: nothing drawn, and the GPU buffers and textures of every prop released (model caches stay). */
  reset(): void {
    this.generation++;
    this.version++;
    for (const k of [...this.shown.keys()]) this.hide(k);
    this.still.update(0); this.moving.update(0);
    this.still.pruneTextures(); this.moving.pruneTextures();
    this.eye = null;
  }

  /** Stop for good (a new install): reset, stop the timer and leave the objects layer's reset hook. */
  dispose(): void {
    this.reset();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.objects.onReset?.delete(this.resetHook);
  }
}
