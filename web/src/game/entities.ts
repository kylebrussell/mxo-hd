/**
 * Other entities (players, NPCs, objects) as this client sees them: one per server view id, created, updated and
 * deleted from the parsed 03 lists (src/net/views.ts), with a snapshot buffer for smooth remote movement.
 *
 * Interpolation: an entity is drawn `delay` behind the newest data, between the two snapshots around that time.
 * The delay adapts to how often the entity is updated: players send 10 Hz (about 100-120 ms), the server moves NPCs
 * on its 500 ms visibility pass (about 600 ms), so both move smoothly instead of stepping. Past the newest snapshot
 * the entity is extrapolated along its last velocity for at most `maxExtrapolateMs`, then eased back to the last
 * position the server gave (an entity that stopped sends nothing more).
 */
import {
  CreationHint, GOID_NPC, ViewContext, GOID_PLAYER, OWN_VIEW, ViewEvent, ViewParse, attrPosition, attrString, parseViewList,
} from '../net/views';

export type V3 = [number, number, number];
export type EntityKind = 'player' | 'npc' | 'object';

/** t: where the snapshot sits on the entity timeline; arrived: when it came in. */
export interface Snapshot { t: number; pos: V3; yaw?: number; arrived?: number }

export interface Entity {
  view: number;
  goid: number;
  kind: EntityKind;
  spawn: number;
  name: string | null;
  /** Latest server position (server convention: 95 above the floor) and yaw byte. */
  pos: V3 | null;
  yaw: number | null;
  attrs: Record<string, Uint8Array>;
  created: number;
  updated: number;
  updates: number;
  snaps: Snapshot[];
  action?: number;
  dead?: boolean;
  /** The delay this entity is drawn with now: eased towards delayOf(), so a changing rate never jumps the clock. */
  drawDelay?: { ms: number; at: number };
}

export type EntityListener = (what: 'add' | 'update' | 'remove', e: Entity) => void;

export const kindOf = (goid: number): EntityKind => (goid === GOID_PLAYER ? 'player' : goid === GOID_NPC ? 'npc' : 'object');

/** A jump this large between two updates is a teleport: no interpolation across it. */
const TELEPORT = 1500;
const KEEP_SNAPS = 24;

export class EntityStore {
  readonly entities = new Map<number, Entity>();
  /** Creations the proxy decoded, waiting to be matched to bytes (objects without a built-in schema). */
  readonly hints: CreationHint[] = [];
  readonly listeners = new Set<EntityListener>();
  baseDelayMs = 100;
  maxDelayMs = 1000;
  maxExtrapolateMs = 150;
  readonly stats = { sections: 0, events: 0, errors: 0, skipped: 0, closings: 0, creates: 0, deletes: 0, updates: 0, guessed: 0, ownUpdates: 0 };
  readonly lastErrors: string[] = [];
  /** The server's last word on our own view (2), e.g. a position correction. */
  own: { at: number; ev: Extract<ViewEvent, { type: 'update' }> } | null = null;

  /** Readers for classes without a built-in schema, by goid (Stage 6 combat: `{ [55]: combatParts }`). */
  parts?: ViewContext['parts'];
  /** Called with each parsed 03 list after it is applied (Stage 6 combat reads its events from here). */
  readonly parsed = new Set<(r: ViewParse, list: Uint8Array) => void>();

  on(l: EntityListener) { this.listeners.add(l); return () => this.listeners.delete(l); }
  private emit(what: 'add' | 'update' | 'remove', e: Entity) { for (const l of this.listeners) l(what, e); }

  /** Parses one 03 list and applies it. */
  ingest(section: Uint8Array, now: number): ViewParse {
    const r = parseViewList(section, { goidOf: (v) => this.entities.get(v)?.goid, hints: this.hints, parts: this.parts });
    this.stats.sections++;
    this.stats.errors += r.errors.length;
    this.stats.skipped += r.skipped;
    // Closing view ids read past (mxo-hd before PR 1207 ended sendPlayerAnimation with one; 0 on newer builds).
    this.stats.closings += r.closings ?? 0;
    for (const er of r.errors) {
      this.lastErrors.push(`${er.reason} @${er.offset}`);
      if (this.lastErrors.length > 20) this.lastErrors.shift();
    }
    for (const ev of r.events) this.apply(ev, now);
    for (const f of this.parsed) f(r, section);
    return r;
  }

  apply(ev: ViewEvent, now: number) {
    this.stats.events++;
    if (ev.type === 'create') {
      if (ev.view === OWN_VIEW) return;
      this.stats.creates++;
      const old = this.entities.get(ev.view);
      if (old) { this.entities.delete(ev.view); this.emit('remove', old); }
      const pos = attrPosition(ev.attrs.Position);
      const yawAttr = ev.attrs.YawInterval ?? ev.attrs['Yaw Interval'];
      const e: Entity = {
        view: ev.view, goid: ev.goid, kind: kindOf(ev.goid), spawn: ev.spawn,
        name: attrString(ev.attrs.CharacterName), pos, yaw: yawAttr ? yawAttr[0] : null, attrs: { ...ev.attrs },
        created: now, updated: now, updates: 0, snaps: pos ? [{ t: now, pos, yaw: yawAttr?.[0] }] : [],
        dead: ev.attrs.IsDead ? ev.attrs.IsDead[0] !== 0 : undefined,
      };
      this.entities.set(ev.view, e);
      this.emit('add', e);
    } else if (ev.type === 'delete') {
      for (const v of ev.views) {
        const e = this.entities.get(v);
        if (!e) continue;
        this.stats.deletes++;
        this.entities.delete(v);
        this.emit('remove', e);
      }
    } else if (ev.type === 'update') {
      if (ev.guessed) this.stats.guessed++;
      if (ev.view === OWN_VIEW) { this.stats.ownUpdates++; this.own = { at: now, ev }; return; }
      const e = this.entities.get(ev.view);
      if (!e) return;
      this.stats.updates++;
      e.updated = now; e.updates++;
      if (ev.attrs) {
        Object.assign(e.attrs, ev.attrs);
        if (ev.attrs.IsDead) e.dead = ev.attrs.IsDead[0] !== 0;
      }
      const s = ev.state;
      if (s) {
        if (s.action !== undefined) e.action = s.action;
        if (s.yaw !== undefined) e.yaw = s.yaw;
        if (s.pos) {
          const last = e.snaps[e.snaps.length - 1];
          if (last && Math.hypot(s.pos[0] - last.pos[0], s.pos[2] - last.pos[2]) > TELEPORT) e.snaps.length = 0;
          e.pos = s.pos;
          e.snaps.push({ t: this.stamp(e, now), pos: s.pos, yaw: e.yaw ?? undefined, arrived: now });
          if (e.snaps.length > KEEP_SNAPS) e.snaps.splice(0, e.snaps.length - KEEP_SNAPS);
        } else if (s.yaw !== undefined && e.pos) {
          e.snaps.push({ t: this.stamp(e, now), pos: e.pos, yaw: s.yaw, arrived: now });
          if (e.snaps.length > KEEP_SNAPS) e.snaps.shift();
        }
      }
      this.emit('update', e);
    }
  }

  /**
   * The time a new snapshot is placed at. Updates are sent at a steady rate but arrive bunched (two in one packet,
   * then a gap), and interpolating by arrival time turns that into speed jitter. So the timeline advances by the
   * usual interval and is only pulled 15% of the way towards each arrival time (a low-pass filter), never straying
   * more than one interval from it.
   */
  private stamp(e: Entity, now: number): number {
    const avg = this.interval(e), last = e.snaps[e.snaps.length - 1];
    if (!avg || !last || now - (last.arrived ?? last.t) > 3 * avg) return now; // the first update after a pause
    const expected = last.t + avg;
    const t = expected + 0.15 * (now - expected);
    return Math.max(last.t + 0.25 * avg, Math.min(now + avg, Math.max(now - avg, t)));
  }

  /** The entity's usual update interval: the mean of its last eight arrival gaps, ignoring pauses (maxDelayMs or more). */
  interval(e: Entity): number | null {
    const s = e.snaps;
    let sum = 0, k = 0;
    for (let i = s.length - 1; i > 0 && k < 8; i--) {
      const d = (s[i].arrived ?? s[i].t) - (s[i - 1].arrived ?? s[i - 1].t);
      if (d >= this.maxDelayMs) break;
      sum += d; k++;
    }
    return k >= 2 && sum > 0 ? sum / k : null;
  }

  /** How far behind the newest data this entity is drawn: the base delay, or more for sparsely updated ones. */
  delayOf(e: Entity): number {
    const avg = this.interval(e);
    return avg ? Math.max(this.baseDelayMs, Math.min(this.maxDelayMs, avg * 1.2)) : this.baseDelayMs;
  }

  /**
   * The delay eased towards its target at 10% of elapsed time: the entity's clock runs between 0.9x and 1.1x
   * real time while the update rate changes, instead of jumping.
   */
  easedDelay(e: Entity, now: number): number {
    const target = this.delayOf(e), d = e.drawDelay;
    if (!d || now < d.at) { e.drawDelay = { ms: target, at: now }; return target; }
    const step = (now - d.at) * 0.1;
    d.ms = d.ms < target ? Math.min(target, d.ms + step) : Math.max(target, d.ms - step);
    d.at = now;
    return d.ms;
  }

  /** Where to draw the entity at `now` (interpolated, then bounded extrapolation); yaw in u8 units. */
  sample(e: Entity, now: number): { pos: V3; yaw: number } | null {
    const s = e.snaps;
    if (!s.length) return e.pos ? { pos: e.pos, yaw: e.yaw ?? 0 } : null;
    const t = now - this.easedDelay(e, now);
    if (s.length === 1 || t <= s[0].t) return { pos: s[0].pos, yaw: s[0].yaw ?? e.yaw ?? 0 };
    for (let i = s.length - 1; i > 0; i--) {
      const a = s[i - 1], b = s[i];
      if (t >= a.t && t <= b.t) {
        const f = b.t > a.t ? (t - a.t) / (b.t - a.t) : 1;
        return { pos: lerp3(a.pos, b.pos, f), yaw: lerpYaw(a.yaw ?? e.yaw ?? 0, b.yaw ?? e.yaw ?? 0, f) };
      }
    }
    // Past the newest snapshot.
    const a = s[s.length - 2], b = s[s.length - 1];
    const over = t - b.t, span = b.t - a.t;
    const yaw = b.yaw ?? e.yaw ?? 0;
    if (span <= 0 || span > 2 * this.delayOf(e)) return { pos: b.pos, yaw };
    const v: V3 = [(b.pos[0] - a.pos[0]) / span, (b.pos[1] - a.pos[1]) / span, (b.pos[2] - a.pos[2]) / span];
    const m = this.maxExtrapolateMs;
    // Ahead by up to m, then back to the last known position over another m.
    const ahead = over <= m ? over : Math.max(0, 2 * m - over);
    return { pos: [b.pos[0] + v[0] * ahead, b.pos[1] + v[1] * ahead, b.pos[2] + v[2] * ahead], yaw };
  }

  clear() {
    for (const e of [...this.entities.values()]) { this.entities.delete(e.view); this.emit('remove', e); }
    this.hints.length = 0;
  }
}

const lerp3 = (a: V3, b: V3, f: number): V3 => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
/** u8 yaw (256 per turn), the short way round. */
export const lerpYaw = (a: number, b: number, f: number) => {
  let d = ((b - a) % 256 + 256) % 256;
  if (d > 128) d -= 256;
  return ((a + d * f) % 256 + 256) % 256;
};
