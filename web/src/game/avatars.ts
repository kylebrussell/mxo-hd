/**
 * Avatars: the entities of play.html drawn as Stage 3's skinned, animated characters instead of Stage 4's markers.
 *
 *   const avatars = new Avatars(device, format, store, markers, { decodeBC });
 *   renderer.drawables.add(avatars);
 *   avatars.set(id, { kind: 'npc', rsi });         // an entity appears, or its RSIDescription changed
 *   avatars.place(id, serverPos, yawRadians);      // every frame: interpolated server position (floor + 95) and heading
 *   avatars.remove(id);                            // view delete
 *   avatars.update(dt, eye);                       // once per frame before rendering: speeds, animation LOD, palettes
 *
 * Appearance comes from the creation's `RSIDescription` (15 bytes in hds, for players and NPCs alike):
 * - players: the RSI bit fields fill the first 13 bytes (Stage 3 `decodeRsi`);
 * - NPCs: the first 4 bytes are the `.moa` rid, little-endian, and the other 11 are zero (hds `Mob.getCreationData`
 *   writes `getRsiHex()`, 4 bytes, into the 15-byte attribute, which pads with zeros).
 *
 * Models are cached by RSI bytes, so a crowd of the same NPC shares one load and one set of GPU buffers. An entity
 * whose model fails to load (or which has no RSI, like doors) keeps its Stage 4 marker, which is also shown while
 * the model loads.
 *
 * Placement: server positions stand 95 above the nav floor (Stage 4, hds NavMesh). The character is put on the
 * floor (`y - 95`) and Stage 3's `standOnGround` lifts it by the model's own ground offset, so every model's feet
 * touch the floor whatever its proportions.
 */
import type { AssetStore } from '../assets';
import { Character } from '../character/character';
import { CharacterLibrary, CharacterModel } from '../character/library';
import type { MarkerKind, MarkerRenderer } from '../render/markers';
import type { Drawable, FrameContext } from '../render/renderer';
import { CharacterRenderer } from '../render/skinned';
import type { MotionContext } from '../render/post/contract';
import type { ShadowContext } from '../render/post/shadows';
import { IMPOSTOR_FAR, IMPOSTOR_NEAR, ImpostorRenderer, impostorTone } from '../render/impostors';
import type { PlayOptions } from '../character/animation';

export type V3 = [number, number, number];

/** Server positions are this far above the floor (hds NavMesh.Locate: retail's y is floor + 95). */
export const POSITION_ABOVE_FLOOR = 95;

export type AvatarKind = 'player' | 'npc' | 'object' | 'self';
export interface AvatarSource { kind: AvatarKind; rsi?: Uint8Array | null; name?: string | null }

/** What an RSIDescription asks for. */
export type Appearance = { type: 'moa'; rid: number; key: string } | { type: 'rsi'; bytes: Uint8Array; key: string } | null;

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/**
 * Reads an RSIDescription. NPCs carry a 4-byte .moa rid (the rest zero); players carry 13 bytes of RSI bits.
 * An NPC whose bytes beyond the first 4 are not all zero is read as a player-style RSI (a humanoid NPC look).
 * All-zero bytes mean no appearance.
 */
export function appearanceOf(kind: AvatarKind, rsi: Uint8Array | null | undefined): Appearance {
  if (!rsi || !rsi.length || rsi.every((b) => b === 0)) return null;
  if (kind === 'npc' || kind === 'object') {
    const tailZero = rsi.subarray(4).every((b) => b === 0);
    if (tailZero && rsi.length >= 4) {
      const rid = (rsi[0] | (rsi[1] << 8) | (rsi[2] << 16) | (rsi[3] << 24)) >>> 0;
      return { type: 'moa', rid, key: 'moa:' + rid.toString(16) };
    }
  }
  const bytes = rsi.slice(0, 13);
  return { type: 'rsi', bytes, key: 'rsi:' + hex(bytes) };
}

/**
 * Animation rate by distance from the eye: every frame near, then every 2nd, 4th, 8th frame further away (in
 * seconds of game time between pose updates; 0 = every frame). Beyond `hideBeyond` the avatar isn't drawn at all.
 */
export const ANIM_LOD = { tiers: [[3000, 0], [6000, 1 / 30], [10000, 1 / 15]] as [number, number][], far: 1 / 8, offScreen: 1 / 10, hideBeyond: 15000 };
export function animInterval(distance: number): number {
  for (const [d, s] of ANIM_LOD.tiers) if (distance < d) return s;
  return ANIM_LOD.far;
}

/**
 * Smoothed horizontal speed from successive timed positions (ms timestamps): an exponential filter with time
 * constant `tau` seconds, so the interpolated position's small per-frame steps don't flip idle/walk/run. Timed by
 * the clock rather than the frame dt, so frames that the browser skipped (a hidden tab) don't inflate it.
 * Teleports (over 1,500 units in one step) reset it.
 */
export class SpeedMeter {
  speed = 0;
  private last: V3 | null = null;
  private lastAt = 0;
  constructor(public tau = 0.15) {}
  step(pos: V3, at: number): number {
    const l = this.last, dt = (at - this.lastAt) / 1000;
    if (l && dt <= 0) return this.speed; // same moment: keep the first sample
    this.last = [pos[0], pos[1], pos[2]]; this.lastAt = at;
    if (!l) return this.speed;
    const d = Math.hypot(pos[0] - l[0], pos[2] - l[2]);
    if (d > 1500) { this.speed = 0; return 0; }
    const inst = d / dt;
    this.speed += (inst - this.speed) * (1 - Math.exp(-dt / this.tau));
    if (this.speed < 1) this.speed = 0;
    return this.speed;
  }
}

/** Whether a sphere around a point (the body's middle, at the server position) can be on screen. */
export function onScreen(m: Float32Array, p: V3, radius: number): boolean {
  const x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
  const y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
  const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
  if (w < -radius) return false;
  const r = radius * 2.5; // generous: covers the projection's x/y scale at any fov the renderer uses
  return x >= -w - r && x <= w + r && y >= -w - r && y <= w + r;
}

/** A character whose pose is updated at a reduced rate when far away (accumulates the skipped time). */
class Avatar extends Character {
  interval = 0;
  private pending = 0;
  poseUpdates = 0;
  update(dt: number): void {
    this.pending += dt;
    if (this.pending < this.interval) return;
    super.update(Math.min(this.pending, 1)); // after a long hidden spell, don't fast-forward one-shot clips
    this.pending = 0;
    this.poseUpdates++;
  }
}

interface Item {
  id: number;
  kind: AvatarKind;
  name: string | null;
  look: Appearance;
  character?: Avatar;
  model?: CharacterModel;
  failed?: string;
  loading?: Promise<void>;
  /** Server position (floor + 95) and yaw (radians) last placed. */
  pos: V3 | null;
  /** When it was placed (ms, performance.now()). */
  at: number;
  yaw: number;
  meter: SpeedMeter;
  marker: boolean;
}

/** What a loaded (or failed) appearance turned out to be (docs/RENDER-WORKER.md: sent from the render worker). */
export interface AvatarFacts { key: string; model: string | null; height: number | null; groundOffset: number | null; failed: string | null }

/** Per-entity state for checks (Avatars.info). */
export interface AvatarInfo {
  id: number; kind: AvatarKind; name: string | null; look: string | null; model: string | null; avatar: boolean; failed: string | null;
  state: string | null; speed: number; pos: V3 | null; yaw: number | null; feet: V3 | null; groundOffset: number | null; height: number | null;
}

/** What the page does with an entity's character: one-shot and looping clips (combat, emotes), the model (previews). */
export interface AvatarCharacter {
  play(name: string, o?: Omit<PlayOptions, 'onEvent'> & { onEvent?: (e: { text: string }) => void }): Promise<boolean>;
  stopClip(): void;
  readonly model?: CharacterModel;
  /** [s8social moods] A mood's idle and walk (Character.setDemeanor); the render worker's avatars don't have it yet. */
  setDemeanor?(name: string | null): Promise<{ idle: string; walk: string } | null>;
}

/**
 * The avatars as the page uses them: `Avatars` (drawn on the page) or, with the render worker, `AvatarsRemote`
 * (src/game/avatars-remote.ts: the same calls, drawn in the worker).
 */
export interface AvatarsApi {
  lod: boolean;
  log: (s: string) => void;
  readonly lib: CharacterLibrary;
  readonly failures: Map<string, string>;
  readonly hidden: Set<number>;
  readonly stats: AvatarStats;
  set(id: number, src: AvatarSource): void;
  place(id: number, pos: V3, yaw: number, at?: number): void;
  remove(id: number): void;
  clear(): void;
  prune(): { models: number; textures: number };
  setHidden(id: number, hide: boolean): void;
  has(id: number): boolean;
  character(id: number): AvatarCharacter | undefined;
  prefetchClip(id: number, clip: string): void;
  headTop(id: number): number | null;
  settled(): Promise<void>;
  info(id: number): AvatarInfo | null;
  ids(): number[];
  update(dt: number, eye: readonly number[], viewProj?: Float32Array | null): void;
}

export interface AvatarStats {
  entities: number; avatars: number; loading: number; failed: number; markers: number; models: number;
  drawn: number; animatedThisFrame: number; updateMs: number; drawCalls: number; triangles: number;
  /** [lod] Characters drawn as impostors last frame. */
  impostors: number;
}

export class Avatars implements Drawable, AvatarsApi {
  readonly characters: CharacterRenderer;
  readonly lib: CharacterLibrary;
  private items = new Map<number, Item>();
  private cache = new Map<string, Promise<CharacterModel>>();
  readonly hidden = new Set<number>();
  /** Failures by appearance key, for the HUD and e2e. */
  readonly failures = new Map<string, string>();
  private last = { updateMs: 0, drawCalls: 0, triangles: 0, drawn: 0, animated: 0 };
  /** Animation and draw distance LOD on (off: every avatar animates every frame and is always drawn). */
  lod = true;
  log: (s: string) => void = () => {};
  /** docs/RENDER-WORKER.md: called when an entity's appearance has loaded (drawn as an avatar) or failed. */
  onLoaded?: (id: number, f: AvatarFacts) => void;
  /** [lod] Distant characters as impostors (settings.impostors): made when first used. */
  private impostors: ImpostorRenderer | null = null;
  private impostorList: { feet: number[]; height: number; tone: readonly number[]; rate: number }[] = [];

  constructor(private device: GPUDevice, private format: GPUTextureFormat, store: AssetStore, private markers: MarkerRenderer,
    private o: { decodeBC?: (f: 1 | 2 | 3, d: Uint8Array, w: number, h: number) => Uint8Array; impostors?: () => boolean } = {}) {
    this.lib = new CharacterLibrary(store);
    this.characters = new CharacterRenderer(device, format, { depthFormat: 'depth32float', depthCompare: 'greater', decodeBC: o.decodeBC, cullBackFaces: true });
  }

  /** The model for an appearance, loaded once per RSI. */
  model(look: NonNullable<Appearance>): Promise<CharacterModel> {
    let p = this.cache.get(look.key);
    if (!p) {
      p = look.type === 'moa'
        ? (this.lib.store.has(look.rid) ? this.lib.loadMoa(look.rid) : Promise.reject(new Error(`.moa ${look.rid.toString(16)} not in the install`)))
        : this.lib.loadRsi(look.bytes);
      p = p.then((m) => { if (!m.pieces.length) throw new Error(`${m.name}: no pieces`); return m; });
      this.cache.set(look.key, p);
      p.catch((e) => this.failures.set(look.key, (e as Error).message));
    }
    return p;
  }

  /** An entity appears, or its appearance changed. */
  set(id: number, src: AvatarSource): void {
    const look = appearanceOf(src.kind, src.rsi);
    const old = this.items.get(id);
    if (old && old.kind === src.kind && (old.look?.key ?? null) === (look?.key ?? null)) { old.name = src.name ?? old.name; return; }
    if (old) this.dropCharacter(old);
    const it: Item = old ?? { id, kind: src.kind, name: src.name ?? null, look, pos: null, at: 0, yaw: 0, meter: new SpeedMeter(), marker: false };
    it.kind = src.kind; it.look = look; it.name = src.name ?? it.name; it.failed = undefined; it.model = undefined;
    this.items.set(id, it);
    this.showMarker(it, true);
    if (!look) return;
    const loading = (async () => {
      let model: CharacterModel;
      try { model = await this.model(look); } catch (e) {
        if (this.items.get(id) !== it || it.look !== look) return;
        it.failed = (e as Error).message;
        this.log(`avatar ${id}${it.name ? ' (' + it.name + ')' : ''}: ${look.key} failed, keeping the marker: ${it.failed}`);
        this.onLoaded?.(id, { key: look.key, model: null, height: null, groundOffset: null, failed: it.failed });
        return;
      }
      if (this.items.get(id) !== it || it.look !== look) return;
      const c = new Avatar(model);
      c.visible = false;
      it.model = model;
      it.character = c;
      this.characters.add(c);
      this.applyTransform(it);
      await c.ready;
      if (it.character !== c) return;
      c.visible = !this.hidden.has(id);
      this.showMarker(it, false);
      this.onLoaded?.(id, { key: look.key, model: model.name, height: model.max[1] - model.min[1], groundOffset: model.groundOffset, failed: null });
    })();
    it.loading = loading;
  }

  /** Where the entity is: server position (floor + 95) and heading in radians (0 faces +Z, towards +X positive). */
  place(id: number, pos: V3, yaw: number, at = performance.now()): void {
    const it = this.items.get(id);
    if (!it) return;
    it.pos = [pos[0], pos[1], pos[2]]; it.at = at;
    it.yaw = yaw;
    if (it.marker) this.markers.update(id, { pos: it.pos, yaw });
    this.applyTransform(it);
  }

  remove(id: number): void {
    const it = this.items.get(id);
    if (!it) return;
    this.dropCharacter(it);
    this.showMarker(it, false);
    this.items.delete(id);
  }

  clear(): void { for (const id of [...this.items.keys()]) this.remove(id); }

  /**
   * After a world change: forget the cached models no entity uses (their CPU copies) and destroy the textures no model
   * on the GPU uses (docs/SESSION.md leak checks). Returns what went.
   */
  prune(): { models: number; textures: number } {
    const used = new Set<string>();
    for (const it of this.items.values()) if (it.look) used.add(it.look.key);
    let models = 0;
    for (const k of [...this.cache.keys()]) if (!used.has(k)) { this.cache.delete(k); models++; }
    return { models, textures: this.characters.pruneTextures() };
  }

  setHidden(id: number, hide: boolean): void {
    if (hide) this.hidden.add(id); else this.hidden.delete(id);
    if (hide) this.markers.hidden.add(id); else this.markers.hidden.delete(id);
    const it = this.items.get(id);
    if (it?.character && !it.marker) it.character.visible = !hide;
  }

  has(id: number) { return this.items.has(id); }

  /** The loaded character of an entity, if any (for one-shot clips, Stage 6). */
  character(id: number): Character | undefined { return this.items.get(id)?.character; }

  /** Starts loading a clip an entity is about to play (combat's prefetch). */
  prefetchClip(id: number, clip: string): void { void this.items.get(id)?.character?.model.loadClip(clip); }

  /** docs/RENDER-WORKER.md: [id, locomotion state, speed] of every loaded character (the worker's report to the page). */
  live(): [number, string, number][] {
    const out: [number, string, number][] = [];
    for (const it of this.items.values()) if (it.character) out.push([it.id, it.character.locomotionState, +it.meter.speed.toFixed(1)]);
    return out;
  }

  /** World y of the top of the entity's head (avatar bounds, or the marker's 180-unit column). */
  headTop(id: number): number | null {
    const it = this.items.get(id);
    if (!it?.pos) return null;
    const floor = it.pos[1] - POSITION_ABOVE_FLOOR;
    const m = it.character && !it.marker ? it.model : undefined;
    return floor + (m ? m.max[1] - m.min[1] : 180);
  }

  /** Waits for every pending model load (for checks). */
  async settled(): Promise<void> { await Promise.all([...this.items.values()].map((it) => it.loading).filter(Boolean)); }

  private applyTransform(it: Item) {
    const c = it.character;
    if (!c || !it.pos) return;
    c.setTransform({ position: [it.pos[0], it.pos[1] - POSITION_ABOVE_FLOOR, it.pos[2]], yaw: it.yaw });
  }

  private dropCharacter(it: Item) {
    if (it.character) this.characters.remove(it.character);
    it.character = undefined; it.model = undefined; it.loading = undefined;
  }

  private showMarker(it: Item, on: boolean) {
    if (on === it.marker) return;
    it.marker = on;
    if (on) {
      this.markers.add(it.id, { kind: (it.kind === 'self' ? 'self' : it.kind) as MarkerKind });
      if (it.pos) this.markers.update(it.id, { pos: it.pos, yaw: it.yaw });
    } else this.markers.remove(it.id);
  }

  /**
   * Once per frame, before rendering: speeds from the placed positions, animation LOD, pose updates and uploads.
   * With the view-projection (last frame's is fine), avatars outside the view are posed at the off-screen rate.
   */
  update(dt: number, eye: readonly number[], viewProj?: Float32Array | null): void {
    const t0 = performance.now();
    let drawn = 0, before = 0;
    const imp = this.lod && !!this.o.impostors?.();
    this.impostorList.length = 0;
    for (const it of this.items.values()) {
      const c = it.character;
      if (!it.pos) continue;
      const speed = it.meter.step(it.pos, it.at);
      if (!c) continue;
      c.setSpeed(speed);
      const d = Math.hypot(it.pos[0] - eye[0], it.pos[1] - eye[1], it.pos[2] - eye[2]);
      // [lod] past IMPOSTOR_NEAR a character is an impostor (no animation, no skinned draw) out to IMPOSTOR_FAR
      if (imp && !it.marker && !this.hidden.has(it.id) && d >= IMPOSTOR_NEAR) {
        c.visible = false; c.interval = Infinity;
        if (d < IMPOSTOR_FAR) this.impostorList.push({ feet: [it.pos[0], it.pos[1] - 95, it.pos[2]], height: 185, tone: impostorTone(it.id), rate: speed > 20 ? speed / 40 : 0 });
        before += c.poseUpdates;
        continue;
      }
      const show = !it.marker && !this.hidden.has(it.id) && (!this.lod || d < ANIM_LOD.hideBeyond);
      c.visible = show;
      c.interval = !show ? Infinity : !this.lod ? 0
        : viewProj && !onScreen(viewProj, it.pos, 150) ? Math.max(ANIM_LOD.offScreen, animInterval(d)) : animInterval(d);
      if (show) drawn++;
      before += c.poseUpdates;
    }
    this.characters.update(dt);
    let after = 0;
    for (const it of this.items.values()) if (it.character && it.pos) after += it.character.poseUpdates;
    const animated = after - before;
    this.last.updateMs = performance.now() - t0;
    this.last.drawn = drawn; this.last.animated = animated;
  }

  /** After the static world (order 0), with the markers. */
  readonly order = 10;

  /** [render] motion vectors (TAA) and sun shadows from the previous palettes (skinned.ts). */
  drawMotion(ctx: MotionContext): void { this.characters.drawMotion(ctx); }
  drawShadow(ctx: ShadowContext): void { this.characters.drawShadow(ctx); }

  draw(f: FrameContext): void {
    if (this.impostorList.length || this.impostors) {
      this.impostors ??= new ImpostorRenderer(this.device, this.format);
      this.impostors.set(this.impostorList);
      this.impostors.draw(f);
    }
    const r = this.characters.draw(f.pass, f.viewProj, f.eye);
    this.last.drawCalls = r.drawCalls; this.last.triangles = r.triangles;
    f.stats.drawCalls += r.drawCalls; f.stats.triangles += r.triangles;
  }

  /** Per-entity state for checks: model, whether it's drawn as an avatar, character position vs placed position. */
  info(id: number): AvatarInfo | null {
    const it = this.items.get(id);
    if (!it) return null;
    const c = it.character;
    return {
      id, kind: it.kind, name: it.name, look: it.look?.key ?? null, model: it.model?.name ?? null,
      avatar: !!c && !it.marker, failed: it.failed ?? null, state: c?.locomotionState ?? null,
      speed: +it.meter.speed.toFixed(1), pos: it.pos, yaw: it.yaw ?? null, feet: c ? [...c.position] as V3 : null,
      groundOffset: it.model ? +it.model.groundOffset.toFixed(2) : null,
      height: it.model ? +(it.model.max[1] - it.model.min[1]).toFixed(1) : null,
    };
  }

  ids(): number[] { return [...this.items.keys()]; }

  get stats(): AvatarStats {
    let avatars = 0, loading = 0, failed = 0, markers = 0;
    for (const it of this.items.values()) {
      if (it.character && !it.marker) avatars++;
      else if (it.failed) failed++;
      else if (it.look) loading++;
      if (it.marker) markers++;
    }
    return {
      entities: this.items.size, avatars, loading, failed, markers, models: this.cache.size,
      drawn: this.last.drawn, animatedThisFrame: this.last.animated, updateMs: +this.last.updateMs.toFixed(3),
      drawCalls: this.last.drawCalls, triangles: this.last.triangles, impostors: this.impostorList.length,
    };
  }
}
