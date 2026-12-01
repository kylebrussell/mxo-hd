/**
 * docs/RENDER-WORKER.md, step 3b: doors, booths and props when the render worker draws.
 *
 * `ObjectsRemote` is an `ObjectIndex`: the page keeps every static, the server's object views and their states, the
 * elevator data and the nav gate, so gameplay (use, doors, the gate, elevators, missions) asks the page as before.
 * What the worker's `WorldObjects` needs to draw is forwarded in call order at the end of each task: each sector's
 * statics, the object views' events (a slim copy of the entity), the 08 creations' static ids, clear and reset. The
 * worker reports back what it drew (each shown static's model and clip state, the failures).
 *
 * `PropsRemote` is the page's props layer: picks, use handlers and the candidates come from the page's index and
 * gob catalog; which props are drawn (and their models) comes from the worker's `WorldProps`, which plans and draws
 * them; `refresh` and `playClip` are forwarded.
 */
import type { AssetStore } from '../assets';
import type { Entity } from '../game/entities';
import type { SectorInfo } from '../formats/metr';
import {
  DRAWN_GOIDS, ObjectCatalog, ObjectIndex, objectInfo,
  type ObjectDrawn, type ObjectInfo, type ObjectLook, type StaticObject, type WorldObjectsApi,
} from './objects';
import { nearestWithin, propKind, type PropHandler, type PropInfo, type PropMatch, type PropStats, type PropsApi } from './props';

/** The fields of an object view's entity the worker's WorldObjects reads. */
export interface SlimEntity { view: number; goid: number; kind: Entity['kind']; pos: Entity['pos']; attrs: Record<string, Uint8Array> }

export type ObjectOp =
  | { o: 'statics'; sector: number; list: StaticObject[] }
  | { o: 'entity'; what: 'add' | 'update' | 'remove'; e: SlimEntity }
  | { o: 'creations'; events: { type: 'create'; view: number; staticId: number }[] }
  | { o: 'clear' }
  | { o: 'reset' }
  | { o: 'propsRefresh'; eye: [number, number, number] | null }
  | { o: 'propsClip'; id: string | number; n: number; loop: boolean };

/** What the worker reports with every 8th frame. */
export interface ObjectsReport {
  drawn: number;
  shown: [string, ObjectDrawn][];
  failures?: [string, string][];
  props?: { stats: PropStats; shown?: [string, string | null, string | null][] };
}

const ATTRS = ['Position', 'CurrentState', 'Orientation'] as const;
const slim = (e: Entity): SlimEntity => {
  const attrs: Record<string, Uint8Array> = {};
  for (const k of ATTRS) if (e.attrs[k]) attrs[k] = e.attrs[k].slice();
  return { view: e.view, goid: e.goid, kind: e.kind, pos: e.pos ? [e.pos[0], e.pos[1], e.pos[2]] : null, attrs };
};

export class ObjectsRemote extends ObjectIndex implements WorldObjectsApi {
  catalog: ObjectCatalog | null = null;
  readonly failures = new Map<string, string>();
  readonly onReset = new Set<() => void>();
  private ops: ObjectOp[] = [];
  private flushQueued = false;
  private drawnBy = new Map<string, ObjectDrawn>();
  /** The page's props layer over this index (made by the backend with it). */
  props!: PropsRemote;

  constructor(readonly store: AssetStore, private send: (ops: ObjectOp[]) => void) {
    super();
    ObjectCatalog.open(store).then((c) => { this.catalog = c; }, (e) => this.log(`objects: no gameobjects.gob (${(e as Error).message})`));
  }

  addSector(s: SectorInfo, reader: (rid: number) => Promise<Uint8Array> = (rid) => this.store.read(rid)): Promise<number> {
    return this.readSector(this.store, s, reader);
  }

  override addStatics(sector: number, list: StaticObject[]): void {
    super.addStatics(sector, list);
    this.queue({ o: 'statics', sector, list });
  }

  override onEntity(what: 'add' | 'update' | 'remove', e: Entity): void {
    super.onEntity(what, e);
    if (e.kind === 'object') this.queue({ o: 'entity', what, e: slim(e) });
  }

  override noteCreations(events: readonly { type: string; view?: number; staticId?: number }[]): void {
    super.noteCreations(events);
    const c = events.filter((ev): ev is { type: 'create'; view: number; staticId: number } => ev.type === 'create' && ev.view !== undefined && ev.staticId !== undefined)
      .map((ev) => ({ type: 'create' as const, view: ev.view, staticId: ev.staticId }));
    if (c.length) this.queue({ o: 'creations', events: c });
  }

  /** The worker draws with its own camera each frame: nothing to do here. */
  update(_dt: number, _eye: readonly number[]): void {}

  info(o: StaticObject): ObjectInfo { return objectInfo(this, o, this.drawnBy.get(o.key)); }

  clear(): void {
    this.views.clear();
    this.drawnBy.clear();
    this.queue({ o: 'clear' });
  }

  reset(): void {
    this.views.clear();
    this.resetIndex();
    this.transport.clear();
    this.drawnBy.clear();
    this.queue({ o: 'reset' });
    for (const f of this.onReset) f();
  }

  /** The worker's report (every 8th frame). */
  report(r: ObjectsReport): void {
    this.drawnBy = new Map(r.shown);
    this.stats.drawn = r.drawn;
    if (r.failures) for (const [k, v] of r.failures) this.failures.set(k, v);
    if (r.props) this.props?.report(r.props);
  }

  /** @internal PropsRemote's forwarded calls */
  queue(op: ObjectOp): void {
    this.ops.push(op);
    if (!this.flushQueued) { this.flushQueued = true; queueMicrotask(() => this.flush()); }
  }

  /** Sends what is queued now (also at the end of the task that queued it). */
  flush(): void {
    this.flushQueued = false;
    if (!this.ops.length) return;
    const ops = this.ops;
    this.ops = [];
    this.send(ops);
  }
}

/** The page's props layer in worker mode. */
export class PropsRemote implements PropsApi {
  log: (s: string) => void = () => {};
  readonly failures = new Map<number, string>();
  private looks = new Map<number, ObjectLook | null>();
  private lookLoading = new Set<number>();
  private handlers: { match: PropMatch; handler: PropHandler }[] = [];
  private shown = new Map<string, { model: string | null; failed: string | null }>();
  private lastStats: PropStats | null = null;
  private cand: { key: string; list: StaticObject[] } | null = null;
  private byKey: { n: number; map: Map<string, StaticObject> } = { n: -1, map: new Map() };
  private resetHook = () => this.reset();

  constructor(readonly objects: ObjectsRemote) {
    objects.props = this;
    objects.onReset.add(this.resetHook);
  }

  private look(goid: number): ObjectLook | null | undefined {
    if (this.looks.has(goid)) return this.looks.get(goid);
    const cat = this.objects.catalog;
    if (cat && !this.lookLoading.has(goid)) {
      this.lookLoading.add(goid);
      cat.look(goid).then((l) => this.looks.set(goid, l), () => this.looks.set(goid, null)).finally(() => this.lookLoading.delete(goid));
    }
    return undefined;
  }

  /** As WorldProps.candidates: every prop static whose look has loaded (doors, booths, model-less statics left out). */
  candidates(): StaticObject[] {
    const key = `${this.objects.statics.length}:${this.looks.size}:${this.objects.catalog ? 1 : 0}`;
    if (this.cand?.key === key) return this.cand.list;
    const list: StaticObject[] = [];
    for (const s of this.objects.statics) {
      if (s.door || DRAWN_GOIDS.has(s.goid)) continue;
      const l = this.look(s.goid);
      if (l && propKind(s, l) === 'prop') list.push(s);
    }
    this.cand = { key: `${this.objects.statics.length}:${this.looks.size}:${this.objects.catalog ? 1 : 0}`, list };
    return list;
  }

  private staticOf(key: string): StaticObject | undefined {
    if (this.byKey.n !== this.objects.statics.length) {
      this.byKey = { n: this.objects.statics.length, map: new Map(this.objects.statics.map((s) => [s.key, s])) };
    }
    return this.byKey.map.get(key);
  }

  private info(o: StaticObject, from?: readonly number[]): PropInfo {
    const s = this.shown.get(o.key);
    if (!this.looks.has(o.goid)) this.look(o.goid);
    return {
      key: o.key, mxoId: o.mxoId, goid: o.goid, name: this.looks.get(o.goid)?.name ?? '', static: o, pos: o.pos, yaw: o.yaw,
      drawn: !!s?.model, model: s?.model ?? null,
      ...(from ? { distance: Math.hypot(o.pos[0] - from[0], o.pos[2] - from[2]) } : {}),
    };
  }

  /** Asks the worker to re-plan now (around `eye`, else its last eye). */
  refresh(eye: readonly number[] | null = null): void {
    this.objects.queue({ o: 'propsRefresh', eye: eye ? [eye[0], eye[1], eye[2]] : null });
  }

  /** The worker's last numbers; `drawnNear` from the worker's last shown set. */
  stats(near?: readonly number[], radius = 1500): PropStats {
    const base = this.lastStats ?? {
      enabled: true, statics: this.objects.statics.length, props: this.candidates().length, radius: 0, shown: 0, drawn: 0, loading: 0, failed: 0, models: 0,
      drawCalls: 0, triangles: 0, culled: 0, byName: {}, failures: {},
    };
    return { ...base, ...(near ? { drawnNear: this.drawnNear(near, radius).length } : {}) };
  }

  drawnNear(pos: readonly number[], radius = 1500): PropInfo[] {
    const out: PropInfo[] = [];
    for (const [key, s] of this.shown) {
      const o = s.model ? this.staticOf(key) : undefined;
      if (o && Math.hypot(o.pos[0] - pos[0], o.pos[2] - pos[2]) <= radius) out.push(this.info(o, pos));
    }
    return out.sort((a, b) => a.distance! - b.distance!);
  }

  pick(pos: readonly number[], radius = 250, filter?: (p: PropInfo) => boolean, height = 250): PropInfo | null {
    for (const { item } of nearestWithin(this.candidates(), pos, radius, height, Infinity)) {
      const p = this.info(item, pos);
      if (!filter || filter(p)) return p;
    }
    return null;
  }

  onUse(match: PropMatch, handler: PropHandler): () => void {
    const h = { match, handler };
    this.handlers.push(h);
    return () => { const i = this.handlers.indexOf(h); if (i >= 0) this.handlers.splice(i, 1); };
  }

  private handlerFor(p: PropInfo): PropHandler | undefined {
    return this.handlers.find((h) => (typeof h.match === 'number' ? h.match === p.goid : h.match(p)))?.handler;
  }

  async use(pos: readonly number[], radius = 250, height = 250): Promise<PropInfo | null> {
    const p = this.pick(pos, radius, (x) => !!this.handlerFor(x), height);
    if (!p) return null;
    await this.handlerFor(p)!(p);
    return p;
  }

  /** Forwarded; true when the prop is drawn as far as the worker last said (the worker checks the clip). */
  playClip(id: string | number, n: number, loop = false): boolean {
    const drawn = [...this.shown].some(([key, s]) => !!s.model && (typeof id === 'string' ? key === id : this.staticOf(key)?.mxoId === id));
    if (drawn) this.objects.queue({ o: 'propsClip', id, n, loop });
    return drawn;
  }

  reset(): void { this.shown.clear(); this.lastStats = null; }

  dispose(): void { this.reset(); this.objects.onReset.delete(this.resetHook); }

  /** @internal the worker's report */
  report(r: NonNullable<ObjectsReport['props']>): void {
    this.lastStats = r.stats;
    for (const [k, v] of Object.entries(r.stats.failures ?? {})) this.failures.set(Number(k), v as string);
    if (r.shown) this.shown = new Map(r.shown.map(([key, model, failed]) => [key, { model, failed }]));
  }
}

/** What applyObjectOps needs of the worker's objects and props layers. */
export interface ObjectsTarget {
  objects: Pick<ObjectIndex, 'addStatics' | 'onEntity' | 'noteCreations'> & { clear(): void; reset(): void };
  props?: { refresh(eye?: readonly number[] | null): void; playClip(id: string | number, n: number, loop?: boolean): boolean };
  /** The entity copies by view (the worker's stand-in for the page's entity store). */
  entities: Map<number, Entity>;
}

/** In the render worker: a batch onto its WorldObjects and WorldProps, in order. */
export function applyObjectOps(t: ObjectsTarget, ops: ObjectOp[]): void {
  for (const op of ops) {
    switch (op.o) {
      case 'statics': t.objects.addStatics(op.sector, op.list); break;
      case 'entity': {
        const e = op.e;
        let cur = t.entities.get(e.view);
        if (op.what === 'remove') { t.objects.onEntity('remove', cur ?? asEntity(e)); t.entities.delete(e.view); break; }
        // WorldObjects keeps the entity of a view and reads its position and attributes when it plans: update it in place
        if (cur) { cur.goid = e.goid; cur.pos = e.pos; cur.attrs = e.attrs; } else { cur = asEntity(e); t.entities.set(e.view, cur); }
        t.objects.onEntity(op.what, cur);
        break;
      }
      case 'creations': t.objects.noteCreations(op.events); break;
      case 'clear': t.objects.clear(); t.entities.clear(); break;
      case 'reset': t.objects.reset(); t.entities.clear(); break;
      case 'propsRefresh': t.props?.refresh(op.eye ?? undefined); break;
      case 'propsClip': t.props?.playClip(op.id, op.n, op.loop); break;
    }
  }
}

const asEntity = (e: SlimEntity): Entity => ({
  view: e.view, goid: e.goid, kind: e.kind, spawn: 0, name: null, pos: e.pos, yaw: null, attrs: e.attrs, created: 0, updated: 0, updates: 0, snaps: [],
});
