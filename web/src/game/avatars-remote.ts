/**
 * docs/RENDER-WORKER.md, step 3a: the avatars when the render worker draws. `AvatarsRemote` is what play.ts, combat,
 * items, emotes and the select screen hold instead of `Avatars`. It takes the same calls and sends them to the
 * worker's `Avatars` (`applyAvatarOps`), which loads, animates and draws the characters and their fallback markers:
 *
 * - set / remove / clear / hidden / lod / play / stop / prefetch / prune are queued in call order and sent at the end
 *   of the task that made them (a microtask), or with the frame's placements;
 * - place() is called for every entity every frame: the placements are packed into one Float64Array per frame,
 *   applied after that frame's queued calls;
 * - what only the worker knows comes back: each appearance's load result (`AvatarFacts`: model, height, ground
 *   offset, failure), each clip's result (when it starts) and its `.ana` events for as long as it plays (until the
 *   worker says it ended, another clip replaces it on that entity, or the entity stops or goes away), and with every
 *   4th frame report the stats and each character's locomotion state and speed.
 *
 * What the page answers itself: positions (it placed them), the head's height (placed position and the model's
 * height), the feet (where the worker puts a loaded character: the placed position minus 95), and the model for the
 * character preview (loaded here, for our own character only).
 */
import type { AssetStore } from '../assets';
import { CharacterLibrary, type CharacterModel } from '../character/library';
import {
  POSITION_ABOVE_FLOOR, appearanceOf,
  type Appearance, type AvatarCharacter, type AvatarFacts, type AvatarInfo, type AvatarKind, type AvatarSource, type AvatarStats, type AvatarsApi, type V3,
} from './avatars';

/** One queued call. */
export type AvatarOp =
  | { o: 'set'; id: number; kind: AvatarKind; rsi: Uint8Array | null; name: string | null }
  | { o: 'remove'; id: number }
  | { o: 'clear' }
  | { o: 'hidden'; id: number; hide: boolean }
  | { o: 'lod'; on: boolean }
  | { o: 'prune' }
  | { o: 'play'; id: number; req: number; clip: string; fade?: number; loop?: boolean; startAt?: number; restart?: boolean; speed?: number; events: boolean; ends?: boolean }
  | { o: 'stop'; id: number }
  | { o: 'prefetch'; id: number; clip: string };

/** A batch: the calls in order, then the placements ([id, x, y, z, yaw, at] per entity). */
export interface AvatarBatch { ops: AvatarOp[]; places: Float64Array }

/** What the worker reports with every 4th frame. */
export interface AvatarReport { stats: AvatarStats; live: [number, string, number][] }

/** The worker's answers about avatars. */
export type AvatarReply =
  | { type: 'avatarFacts'; id: number; facts: AvatarFacts }
  | { type: 'avatarPlayed'; req: number; ok: boolean }
  | { type: 'avatarEvent'; req: number; text: string }
  | { type: 'avatarClipEnd'; req: number };

/** Clip requests are numbered across every AvatarsRemote, so a late answer for a replaced one can't match a new one. */
let nextReq = 0;

/** Floats per placement in AvatarBatch.places. */
export const PLACE_STRIDE = 6;

const EMPTY_STATS: AvatarStats = {
  entities: 0, avatars: 0, loading: 0, failed: 0, markers: 0, models: 0, drawn: 0, animatedThisFrame: 0, updateMs: 0, drawCalls: 0, triangles: 0, impostors: 0,
};

interface Item {
  kind: AvatarKind;
  name: string | null;
  look: Appearance;
  pos: V3 | null;
  yaw: number;
  facts: AvatarFacts | null;
  state: string | null;
  speed: number;
  handle?: AvatarCharacter;
}

export class AvatarsRemote implements AvatarsApi {
  log: (s: string) => void = () => {};
  /** For the create panel's RSI library and our own model in the character preview (CPU side only). */
  readonly lib: CharacterLibrary;
  readonly failures = new Map<string, string>();
  readonly hidden = new Set<number>();
  private items = new Map<number, Item>();
  private ops: AvatarOp[] = [];
  private places: number[] = [];
  private flushQueued = false;
  /** Clip requests: answered when the clip starts; with an event listener, kept while the clip plays. */
  private plays = new Map<number, { id: number; ok: (v: boolean) => void; onEvent?: (e: { text: string }) => void; onEnd?: () => void; answered: boolean }>();
  private _stats: AvatarStats = { ...EMPTY_STATS };
  private _lod = true;
  private models = new Map<string, { p: Promise<CharacterModel>; m?: CharacterModel }>();

  /**
   * @param send posts a batch to the worker (transferring `places`)
   * @param settle asks the worker to wait for every load it has (after this batch)
   */
  constructor(store: AssetStore, private send: (b: AvatarBatch) => void, private settle: () => Promise<void>) {
    this.lib = new CharacterLibrary(store);
  }

  get lod() { return this._lod; }
  set lod(v: boolean) { if (v !== this._lod) { this._lod = v; this.queue({ o: 'lod', on: v }); } }

  get stats(): AvatarStats { return this._stats; }

  set(id: number, src: AvatarSource): void {
    const look = appearanceOf(src.kind, src.rsi);
    const old = this.items.get(id);
    // as Avatars.set: same kind and look is only a name change (the worker doesn't need it)
    if (old && old.kind === src.kind && (old.look?.key ?? null) === (look?.key ?? null)) { old.name = src.name ?? old.name; return; }
    const it: Item = old ?? { kind: src.kind, name: null, look, pos: null, yaw: 0, facts: null, state: null, speed: 0 };
    it.kind = src.kind; it.look = look; it.name = src.name ?? it.name; it.facts = null; it.state = null; it.handle = undefined;
    this.items.set(id, it);
    this.queue({ o: 'set', id, kind: src.kind, rsi: src.rsi ? src.rsi.slice() : null, name: it.name });
  }

  place(id: number, pos: V3, yaw: number, at = performance.now()): void {
    const it = this.items.get(id);
    if (!it) return;
    it.pos = [pos[0], pos[1], pos[2]]; it.yaw = yaw;
    this.places.push(id, pos[0], pos[1], pos[2], yaw, at);
  }

  remove(id: number): void {
    if (!this.items.delete(id)) return;
    this.dropListeners(id);
    this.queue({ o: 'remove', id });
  }

  clear(): void {
    this.items.clear();
    this.dropListeners();
    this.queue({ o: 'clear' });
  }

  /** The worker prunes and logs what went; the counts here are unknown (0). */
  prune(): { models: number; textures: number } {
    const used = new Set<string>();
    for (const it of this.items.values()) if (it.look) used.add(it.look.key);
    for (const k of [...this.models.keys()]) if (!used.has(k)) this.models.delete(k);
    this.queue({ o: 'prune' });
    return { models: 0, textures: 0 };
  }

  setHidden(id: number, hide: boolean): void {
    if (this.hidden.has(id) === hide) return;
    if (hide) this.hidden.add(id); else this.hidden.delete(id);
    this.queue({ o: 'hidden', id, hide });
  }

  has(id: number): boolean { return this.items.has(id); }

  /** The entity's character once the worker has loaded it (as Avatars: none while loading, none if it failed). */
  character(id: number): AvatarCharacter | undefined {
    const it = this.items.get(id);
    if (!it?.facts || it.facts.failed) return undefined;
    if (!it.handle) {
      const look = it.look;
      const model = () => (look ? this.model(look) : undefined);
      it.handle = {
        play: (name, o = {}) => this.play(id, name, o),
        stopClip: () => { this.dropListeners(id); this.queue({ o: 'stop', id }); },
        get model() { return model(); },
      };
    }
    return it.handle;
  }

  prefetchClip(id: number, clip: string): void { if (this.items.has(id)) this.queue({ o: 'prefetch', id, clip }); }

  headTop(id: number): number | null {
    const it = this.items.get(id);
    if (!it?.pos) return null;
    const floor = it.pos[1] - POSITION_ABOVE_FLOOR;
    return floor + (it.facts && !it.facts.failed && it.facts.height != null ? it.facts.height : 180);
  }

  /** Every load the worker has, after the calls made so far. */
  async settled(): Promise<void> { this.flush(); await this.settle(); }

  info(id: number): AvatarInfo | null {
    const it = this.items.get(id);
    if (!it) return null;
    const f = it.facts, avatar = !!f && !f.failed;
    return {
      id, kind: it.kind, name: it.name, look: it.look?.key ?? null, model: f?.model ?? null, avatar, failed: f?.failed ?? null,
      state: it.state, speed: it.speed, pos: it.pos, yaw: it.yaw,
      // the worker puts a loaded character's feet at the placed position minus 95 (Avatars.applyTransform)
      feet: avatar && it.pos ? [it.pos[0], it.pos[1] - POSITION_ABOVE_FLOOR, it.pos[2]] : null,
      groundOffset: f?.groundOffset != null ? +f.groundOffset.toFixed(2) : null,
      height: f?.height != null ? +f.height.toFixed(1) : null,
    };
  }

  ids(): number[] { return [...this.items.keys()]; }

  /** Once per frame (where Avatars.update ran): the worker animates; this sends the frame's calls and placements. */
  update(_dt: number, _eye: readonly number[], _viewProj?: Float32Array | null): void { this.flush(); }

  // ---------------------------------------------------------------- from the worker

  receive(m: AvatarReply): void {
    switch (m.type) {
      case 'avatarFacts': {
        const it = this.items.get(m.id);
        // a reply for an appearance this entity no longer has (changed meanwhile) is stale
        if (!it || (it.look?.key ?? null) !== m.facts.key) return;
        it.facts = m.facts;
        if (m.facts.failed) this.failures.set(m.facts.key, m.facts.failed);
        return;
      }
      case 'avatarPlayed': {
        const p = this.plays.get(m.req);
        if (!p) return;
        // the answer comes when the clip starts: its events keep coming while it plays
        p.answered = true;
        if (!m.ok || (!p.onEvent && !p.onEnd)) this.plays.delete(m.req);
        p.ok(m.ok);
        return;
      }
      case 'avatarEvent': this.plays.get(m.req)?.onEvent?.({ text: m.text }); return;
      case 'avatarClipEnd': { const p = this.plays.get(m.req); this.plays.delete(m.req); p?.onEnd?.(); return; }
    }
  }

  report(r: AvatarReport): void {
    this._stats = r.stats;
    for (const [id, state, speed] of r.live) { const it = this.items.get(id); if (it) { it.state = state; it.speed = speed; } }
  }

  // ---------------------------------------------------------------- internals

  private play(id: number, clip: string, o: Parameters<AvatarCharacter['play']>[1] = {}): Promise<boolean> {
    const req = ++nextReq;
    // a new clip on this entity replaces the one playing (as Character.play does): the old one's events stop
    this.dropListeners(id);
    return new Promise<boolean>((ok) => {
      this.plays.set(req, { id, ok, onEvent: o.onEvent, onEnd: o.onEnd, answered: false });
      this.queue({ o: 'play', id, req, clip, fade: o.fade, loop: o.loop, startAt: o.startAt, restart: o.restart, speed: o.speed, events: !!o.onEvent, ends: !!o.onEnd });
    });
  }

  /**
   * Stop delivering the events of an entity's clips (every entity's without `id`). A request not yet answered stays
   * for its answer (the worker sends one for every request); one already answered goes.
   */
  private dropListeners(id?: number): void {
    for (const [req, p] of this.plays) {
      if (id !== undefined && p.id !== id) continue;
      p.onEvent = undefined; p.onEnd = undefined;
      if (p.answered) this.plays.delete(req);
    }
  }

  /** The model of an appearance on this side (the character preview), loaded on first use. */
  private model(look: NonNullable<Appearance>): CharacterModel | undefined {
    let e = this.models.get(look.key);
    if (!e) {
      const p = look.type === 'moa' ? this.lib.loadMoa(look.rid) : this.lib.loadRsi(look.bytes);
      const entry: { p: Promise<CharacterModel>; m?: CharacterModel } = { p };
      p.then((m) => { entry.m = m; }, (err) => this.log(`avatar preview model ${look.key}: ${(err as Error).message}`));
      this.models.set(look.key, entry);
      e = entry;
    }
    return e.m;
  }

  private queue(op: AvatarOp): void {
    this.ops.push(op);
    if (!this.flushQueued) { this.flushQueued = true; queueMicrotask(() => this.flush()); }
  }

  private flush(): void {
    this.flushQueued = false;
    if (!this.ops.length && !this.places.length) return;
    const b: AvatarBatch = { ops: this.ops, places: Float64Array.from(this.places) };
    this.ops = []; this.places.length = 0;
    this.send(b);
  }
}

/** What applyAvatarOps needs of the worker's Avatars. */
export type AvatarsTarget = Pick<AvatarsApi, 'set' | 'remove' | 'clear' | 'setHidden' | 'prune' | 'character' | 'prefetchClip' | 'place'> & { lod: boolean };

/** In the render worker: a batch onto its Avatars, in order; clip results and events go back through `reply`. */
export function applyAvatarOps(a: AvatarsTarget, b: AvatarBatch, reply: (m: AvatarReply) => void, log: (s: string) => void): void {
  for (const op of b.ops) {
    switch (op.o) {
      case 'set': a.set(op.id, { kind: op.kind, rsi: op.rsi, name: op.name }); break;
      case 'remove': a.remove(op.id); break;
      case 'clear': a.clear(); break;
      case 'hidden': a.setHidden(op.id, op.hide); break;
      case 'lod': a.lod = op.on; break;
      case 'prune': { const r = a.prune(); log(`unload (render worker): ${r.models} cached looks and ${r.textures} character textures released`); break; }
      case 'play': {
        const c = a.character(op.id);
        if (!c) { reply({ type: 'avatarPlayed', req: op.req, ok: false }); break; }
        const req = op.req;
        void c.play(op.clip, {
          fade: op.fade, loop: op.loop, startAt: op.startAt, restart: op.restart, speed: op.speed,
          onEvent: op.events ? (e) => reply({ type: 'avatarEvent', req, text: e.text }) : undefined,
          // the page keeps listening for this clip's events until it ends (a looping clip: until replaced or stopped)
          onEnd: op.events || op.ends ? () => reply({ type: 'avatarClipEnd', req }) : undefined,
        }).then((ok) => reply({ type: 'avatarPlayed', req, ok }), () => reply({ type: 'avatarPlayed', req, ok: false }));
        break;
      }
      case 'stop': a.character(op.id)?.stopClip(); break;
      case 'prefetch': a.prefetchClip(op.id, op.clip); break;
    }
  }
  const p = b.places;
  for (let i = 0; i + PLACE_STRIDE <= p.length; i += PLACE_STRIDE) a.place(p[i], [p[i + 1], p[i + 2], p[i + 3]], p[i + 4], p[i + 5]);
}
