/**
 * Jump, Hyper Jump, Hyper Speed and run lock: the movement the original client does beyond walking and running.
 * Protocol and rules are mxo-hd's (read-only): hds/world/Structures/JumpRecords.cs, AbilityHandler.ProcessJump /
 * PayHyperJump / JumpTravelEndTime / processHyperJumpCancel, AbilityPackets.SendHyperJumpWithOneStep / SendHyperSpeed,
 * AbilityBuffs (Hyper-Speed 12, Hyper-Sprint 184) and docs/HYPERJUMP-RESOURCE-RECORDS.md.
 *
 *  - Start `80 c2` (41 bytes): f64 x, y, z of the landing point (floor + 95), u16 sector, u16 region ("prefab"),
 *    u16 polygon of that point, f32 peak height, u8 flag (0 jump, 1 Hyper Jump), u32 client tick sample
 *    (GetTickCount in the stock client).
 *  - The server answers an accepted start with an own-view delta (`03 01`, view 2: JumpPeakHeight, JumpFlags 4,
 *    JumpDestination, JumpEndTime in sim ms, InnerStrengthAvailable) and one `80 c3 <u32 tick>` clock echo in the same
 *    timed view list. A Hyper Jump is refused without the loaded ability (11, or 566 beta), in combat, or below its 20
 *    Inner Strength: no echo, and an ability refusal instead. Ordinary jumps cost nothing and are always accepted
 *    while the character can move.
 *  - Cancel `80 c4` (32 bytes): the same destination and nav fields, no tick. The server treats one sent inside the
 *    flight as a redirect; after the end time it is ignored.
 *
 * Retail numbers (mxo-hd research/packet-dumps/community-intake, the movement captures: the Rajko
 * "JumpingAloneInWhiteHallways" log and crashover2k proxy_003/024/026, every 80 c2 with the position sent before it):
 *  - ordinary jump: peak 187, flag 0; running jumps land 424-480 units ahead, a standing jump on the spot;
 *  - Hyper Jump: peak 10300 (one 245.8), flag 1; forward jumps land 6440-7964 units away, the native default distance
 *    clamp(900 + 100 s, 900, 8000) for Super Jump total s, so 8000 is the range used here.
 * Flight time follows the server's JumpTravelEndTime: 2 sqrt(2h / 981) s (at least 0.5) for jumps and short or
 * vertical hyper jumps, horizontal / 800 s for travelling hyper jumps (400..8000 units). The arc is the server's own
 * Route.PositionAt: a straight line plus 4 h p (1 - p).
 *
 * Hyper Speed is an ability (12, cast from the hot bar): the server sends own-view MovementScale 0.45 (Hyper-Sprint
 * 0.15) and EffectID 0x28000656; ground speed is the base speed times (1 + MovementScale) until the server sends 0.
 */
export type V3 = [number, number, number];

export const JUMP_PEAK = 187;
/** Horizontal reach of a running jump (retail 424-480). */
export const JUMP_REACH = 460;
/** A walking jump carries a third of that (a guess: no walking jump in the captures). */
export const WALK_JUMP_REACH = 150;
export const HYPER_PEAK = 10300;
/** Aimed Hyper Jump peak height above the chord (`client.dll HyperJumpAimedPeakHeight`, default `0x447a0000 = 1000.0`, `0x62b1d76c`). */
export const HYPER_AIMED_PEAK = 1000;
export const HYPER_RANGE = 8000;
/** Maximum allowed vertical delta for a Hyper Jump (`client.dll HyperJumpMaxHeight`, default `0x469c4000 = 20000.0`). */
export const HYPER_MAX_HEIGHT = 20000;
/** Native Super Jump distance & height limits (`client.dll 0x62662e00`, defaults 900+100*s ≤ 8000 and 300+400*s ≤ 20000). */
export function hyperJumpLimits(skillLevel?: number): { maxDist: number; maxHeight: number } {
  if (skillLevel === undefined || !Number.isFinite(skillLevel)) return { maxDist: HYPER_RANGE, maxHeight: HYPER_MAX_HEIGHT };
  const s = Math.max(0, skillLevel);
  return {
    maxDist: Math.max(900, Math.min(HYPER_RANGE, 900 + 100 * s)),
    maxHeight: Math.max(300, Math.min(HYPER_MAX_HEIGHT, 300 + 400 * s)),
  };
}
/** Below this a hyper jump counts as vertical (the server's TravelUnitsPerSecond / 2). */
export const HYPER_MIN_TRAVEL = 400;
export const HYPER_TRAVEL_UPS = 800;
export const GRAVITY = 981;
/** The Inner Strength a Hyper Jump costs (AbilityCosts for 11 / 566). */
export const HYPER_JUMP_COST = 20;
export const HYPER_JUMP_ABILITY = 11;
export const HYPER_JUMP_BETA = 566;
export const HYPER_SPEED_ABILITY = 12;
export const HYPER_SPRINT_ABILITY = 184;
/** How long a Hyper Jump waits for the server's echo before it counts as refused. */
export const ACCEPT_TIMEOUT_MS = 2000;

/** The server's JumpArcSeconds. */
export function jumpArcSeconds(peak: number): number {
  const h = Math.max(0, Number.isFinite(peak) ? peak : 0);
  return Math.max(0.5, 2 * Math.sqrt((2 * h) / GRAVITY));
}

/** The server's JumpTravelEndTime minus the start, in seconds. */
export function jumpSeconds(peak: number, horizontal: number, hyper: boolean): number {
  if (!hyper || !Number.isFinite(horizontal) || horizontal < HYPER_MIN_TRAVEL || horizontal > HYPER_RANGE) return jumpArcSeconds(peak);
  const t = horizontal / HYPER_TRAVEL_UPS;
  return Math.fround(peak) === HYPER_PEAK ? t : Math.max(t, jumpArcSeconds(peak));
}

/** The server's Route.PositionAt: the line from `from` to `to` plus a parabola of height `peak`, p in 0..1. */
export function arcPosition(from: V3, to: V3, peak: number, p: number): V3 {
  const k = Math.max(0, Math.min(1, p));
  const arc = 4 * peak * k * (1 - k);
  return [from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k + arc, from[2] + (to[2] - from[2]) * k];
}

export interface NavPoint { sector: number; region: number; polygon: number }
export interface JumpStart { dest: V3; nav: NavPoint; peak: number; hyper: boolean; tick: number }

/** `80 c2`: the jump start record (41 bytes). */
export function encodeJumpStart(s: JumpStart): Uint8Array {
  const b = new Uint8Array(41), v = new DataView(b.buffer);
  b[0] = 0x80; b[1] = 0xc2;
  v.setFloat64(2, s.dest[0], true); v.setFloat64(10, s.dest[1], true); v.setFloat64(18, s.dest[2], true);
  v.setUint16(26, s.nav.sector, true); v.setUint16(28, s.nav.region, true); v.setUint16(30, s.nav.polygon, true);
  v.setFloat32(32, s.peak, true);
  b[36] = s.hyper ? 1 : 0;
  v.setUint32(37, s.tick >>> 0, true);
  return b;
}

/** `80 c4`: the cancel / redirect record (32 bytes, no tick). */
export function encodeJumpCancel(dest: V3, nav: NavPoint): Uint8Array {
  const b = new Uint8Array(32), v = new DataView(b.buffer);
  b[0] = 0x80; b[1] = 0xc4;
  v.setFloat64(2, dest[0], true); v.setFloat64(10, dest[1], true); v.setFloat64(18, dest[2], true);
  v.setUint16(26, nav.sector, true); v.setUint16(28, nav.region, true); v.setUint16(30, nav.polygon, true);
  return b;
}

export function parseJumpStart(b: Uint8Array): JumpStart | null {
  if (b.length !== 41 || b[0] !== 0x80 || b[1] !== 0xc2) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return {
    dest: [v.getFloat64(2, true), v.getFloat64(10, true), v.getFloat64(18, true)],
    nav: { sector: v.getUint16(26, true), region: v.getUint16(28, true), polygon: v.getUint16(30, true) },
    peak: v.getFloat32(32, true), hyper: b[36] === 1, tick: v.getUint32(37, true),
  };
}

/** `80 c3 <u32>`: the server's echo of the start's tick sample. */
export function parseClockEcho(b: Uint8Array): number | null {
  if (b.length !== 6 || b[0] !== 0x80 || b[1] !== 0xc3) return null;
  return new DataView(b.buffer, b.byteOffset, 6).getUint32(2, true);
}

/** The own-view jump attributes the server sends with an accepted start (raw attribute bytes by name). */
export interface JumpAttrs { peak?: number; flags?: number; endMs?: number; dest?: V3; innerStrength?: number; movementScale?: number }
export function readJumpAttrs(a: Record<string, Uint8Array | undefined>): JumpAttrs {
  const dv = (u: Uint8Array) => new DataView(u.buffer, u.byteOffset, u.byteLength);
  const out: JumpAttrs = {};
  if (a.JumpPeakHeight?.length === 4) out.peak = dv(a.JumpPeakHeight).getFloat32(0, true);
  if (a.JumpFlags?.length === 2) out.flags = dv(a.JumpFlags).getUint16(0, true);
  if (a.JumpEndTime?.length === 4) out.endMs = dv(a.JumpEndTime).getUint32(0, true);
  if (a.JumpDestination?.length === 24) { const d = dv(a.JumpDestination); out.dest = [d.getFloat64(0, true), d.getFloat64(8, true), d.getFloat64(16, true)]; }
  if (a.InnerStrengthAvailable?.length === 2) out.innerStrength = dv(a.InnerStrengthAvailable).getUint16(0, true);
  if (a.MovementScale?.length === 4) out.movementScale = dv(a.MovementScale).getFloat32(0, true);
  return out;
}

/** What the controller needs of the nav mesh: the landing point for a jump from `from` towards `to`. */
export interface JumpNav {
  /** The walkable point (floor + 95) nearest `to` that the flight can reach from `from`, with its nav ids. */
  landing(from: V3, to: V3, peak: number): { pos: V3; nav: NavPoint } | null;
}

export type JumpKind = 'jump' | 'hyper';
export interface Flight {
  kind: JumpKind; from: V3; to: V3; peak: number; nav: NavPoint; tick: number;
  /** Local ms (performance.now) when the flight started, and its length in seconds. */
  start: number; seconds: number;
  /** The server accepted it: the clock echo came back. */
  echoed: boolean;
  /** The own-view delta that came with the acceptance. */
  server: JumpAttrs | null;
}
export interface JumpRecord extends Omit<Flight, 'start'> { sentAt: number; startedAt: number | null; refused?: string; landedAt?: number; landed?: V3; echoMs?: number }

export interface MovementOptions {
  send: (rec: Uint8Array) => void;
  now?: () => number;
  log?: (s: string) => void;
  /** Hyper Jump preconditions the client can see (loaded ability, combat, IS); a string refuses with that reason. */
  canHyperJump?: () => true | string;
}

/**
 * The movement state: flights, run lock and the server's movement scale. play.ts asks it for the ground speed, starts
 * jumps from the input actions, and while `flying` takes the position from `step` instead of walking.
 */
export class MovementController {
  runLock = false;
  /** Own-view MovementScale (Hyper Speed 0.45, Hyper-Sprint 0.15, 0 off). */
  movementScale = 0;
  flight: Flight | null = null;
  /** A Hyper Jump sent and waiting for the server's echo before it takes off. */
  pending: (Flight & { sentAt: number }) | null = null;
  readonly jumps: JumpRecord[] = [];
  readonly stats = { jumps: 0, hyperJumps: 0, refused: 0, echoes: 0, landed: 0, scaleChanges: 0 };
  private readonly now: () => number;

  constructor(private o: MovementOptions) { this.now = o.now ?? (() => performance.now()); }

  get flying(): boolean { return !!this.flight; }
  get busy(): boolean { return !!this.flight || !!this.pending; }

  /** Ground speed for walk / run (run lock inverts the run key, as the original's Run Lock does). */
  speed(runHeld: boolean, walk: number, run: number): number {
    const running = this.runLock ? !runHeld : runHeld;
    return (running ? run : walk) * (1 + Math.max(-0.95, this.movementScale));
  }
  running(runHeld: boolean): boolean { return this.runLock ? !runHeld : runHeld; }

  toggleRunLock(): boolean { this.runLock = !this.runLock; this.o.log?.(`run lock ${this.runLock ? 'on' : 'off'}`); return this.runLock; }

  /** A tick sample like the stock client's GetTickCount (ms, u32). */
  tick(): number { return Math.floor(this.now()) >>> 0; }

  /**
   * Start a jump from `feet` heading `dir` (a horizontal unit vector, zero length for straight up). `moving` is how
   * far through walk (0..1) to run (1) the character is going. Returns the record, or a refusal string.
   */
  jump(kind: JumpKind, feet: V3, dir: [number, number], moving: number, nav: JumpNav): JumpRecord | string {
    if (this.busy) return 'already in the air';
    if (kind === 'hyper') { const ok = this.o.canHyperJump?.() ?? true; if (ok !== true) { this.stats.refused++; return ok; } }
    const peak = kind === 'hyper' ? HYPER_PEAK : JUMP_PEAK;
    const reach = kind === 'hyper' ? HYPER_RANGE : moving <= 0 ? 0 : moving >= 1 ? JUMP_REACH : WALK_JUMP_REACH;
    const l = Math.hypot(dir[0], dir[1]);
    const ux = l > 1e-6 ? dir[0] / l : 0, uz = l > 1e-6 ? dir[1] / l : 0;
    const target: V3 = [feet[0] + ux * reach, feet[1], feet[2] + uz * reach];
    const land = nav.landing(feet, target, peak);
    if (!land) { this.stats.refused++; return 'no floor to land on'; }
    return this.launch(kind, feet, land.pos, land.nav, peak);
  }

  /**
   * Start an aimed jump directly to a pre-validated landing point `dest` (floor + 95) and its `nav` polygon
   * (`client.dll 0x62220450` → `0x6221ffe0`, `peak = HYPER_AIMED_PEAK = 1000.0`, `flag = 1`).
   */
  jumpTo(kind: JumpKind, feet: V3, dest: V3, nav: NavPoint, peak = kind === 'hyper' ? HYPER_AIMED_PEAK : JUMP_PEAK): JumpRecord | string {
    if (this.busy) return 'already in the air';
    if (kind === 'hyper') { const ok = this.o.canHyperJump?.() ?? true; if (ok !== true) { this.stats.refused++; return ok; } }
    return this.launch(kind, feet, dest, nav, peak);
  }

  private launch(kind: JumpKind, feet: V3, dest: V3, nav: NavPoint, peak: number): JumpRecord {
    const horizontal = Math.hypot(dest[0] - feet[0], dest[2] - feet[2]);
    const f: Flight = { kind, from: [...feet], to: [...dest], peak, nav: { ...nav }, tick: this.tick(), start: 0, seconds: jumpSeconds(peak, horizontal, kind === 'hyper'), echoed: false, server: null };
    const sentAt = this.now();
    this.o.send(encodeJumpStart({ dest: f.to, nav: f.nav, peak, hyper: kind === 'hyper', tick: f.tick }));
    const rec: JumpRecord = { kind, from: f.from, to: f.to, peak, nav: f.nav, tick: f.tick, seconds: f.seconds, echoed: false, server: null, sentAt, startedAt: null };
    this.jumps.push(rec);
    if (this.jumps.length > 50) this.jumps.shift();
    if (kind === 'hyper') { this.stats.hyperJumps++; this.pending = { ...f, sentAt }; }
    else { this.stats.jumps++; f.start = sentAt; rec.startedAt = sentAt; this.flight = f; }
    this.o.log?.(`${kind === 'hyper' ? 'hyper jump' : 'jump'} to ${f.to.map((v) => v.toFixed(0)).join(', ')} (${horizontal.toFixed(0)} away, peak ${peak}, ${f.seconds.toFixed(2)} s, nav ${f.nav.sector}/${f.nav.region}/${f.nav.polygon})`);
    return rec;
  }

  private record(tick: number) { for (let i = this.jumps.length - 1; i >= 0; i--) if (this.jumps[i].tick === tick) return this.jumps[i]; return undefined; }

  /** Every server RPC: the `80 c3` echo accepts the jump whose tick it carries. */
  onRpc(b: Uint8Array): boolean {
    const tick = parseClockEcho(b);
    if (tick === null) return false;
    this.stats.echoes++;
    const rec = this.record(tick);
    if (rec) { rec.echoed = true; rec.echoMs = Math.round(this.now() - rec.sentAt); }
    const p = this.pending;
    if (p && p.tick === tick) {
      p.echoed = true;
      const start = this.now();
      this.flight = { ...p, start };
      this.pending = null;
      if (rec) rec.startedAt = start;
    } else if (this.flight && this.flight.tick === tick) this.flight.echoed = true;
    return true;
  }

  /** Own-view attributes from the server (MovementScale, the jump delta). */
  onOwnAttrs(a: Record<string, Uint8Array | undefined>): void {
    const j = readJumpAttrs(a);
    if (j.movementScale !== undefined && j.movementScale !== this.movementScale) {
      this.movementScale = Number.isFinite(j.movementScale) ? j.movementScale : 0;
      this.stats.scaleChanges++;
      this.o.log?.(`movement scale ${this.movementScale.toFixed(2)} (server)`);
    }
    if (j.dest || j.endMs !== undefined) {
      const f = this.pending ?? this.flight;
      if (f) { f.server = j; const r = this.record(f.tick); if (r) r.server = j; }
    }
  }

  /** The server moved us (a correction, a world change, death): any flight is over. */
  abort(reason: string): void {
    if (!this.busy) return;
    const f = this.flight ?? this.pending!;
    const r = this.record(f.tick);
    if (r && !r.landedAt) r.refused = reason;
    this.flight = null; this.pending = null;
    this.o.log?.(`jump stopped: ${reason}`);
  }

  /**
   * One frame. While flying returns the position on the arc (and `landed` on the frame it ends); a pending Hyper Jump
   * that the server did not echo in time counts as refused.
   */
  step(): { pos: V3 | null; landed: boolean; refused?: string } {
    const now = this.now();
    if (this.pending && now - this.pending.sentAt > ACCEPT_TIMEOUT_MS) {
      const r = this.record(this.pending.tick);
      if (r) r.refused = 'no answer from the server (refused)';
      this.pending = null; this.stats.refused++;
      this.o.log?.('hyper jump: the server did not accept it');
      return { pos: null, landed: false, refused: 'not accepted' };
    }
    const f = this.flight;
    if (!f) return { pos: null, landed: false };
    const p = (now - f.start) / 1000 / f.seconds;
    if (p >= 1) {
      this.flight = null; this.stats.landed++;
      const r = this.record(f.tick);
      if (r) { r.landedAt = now; r.landed = [...f.to]; }
      return { pos: [...f.to], landed: true };
    }
    return { pos: arcPosition(f.from, f.to, f.peak, p), landed: false };
  }

  /** 0..1 through the current flight (for the animation), or null. */
  progress(): number | null { const f = this.flight; return f ? Math.min(1, (this.now() - f.start) / 1000 / f.seconds) : null; }
}

/** What navLanding needs of src/world/nav.ts's NavWorld (kept structural so this module stays free of it). */
export interface NavLike {
  current: unknown; vy: number;
  move(from: V3, to: V3, dt: number, rules: { stepUp: number; stepDown: number; gravity: number; maxFall: number }): { pos: V3; hit: { sector: { info: { index: number } }; polygon: number } | null };
  locate(x: number, y: number, z: number): { sector: { info: { index: number } }; polygon: number } | null;
}

/**
 * Landing points on the nav mesh: walk the line from takeoff to the target in short legs over the mesh (walls slide,
 * closed doors stop, any floor up to the peak higher or any drop counts), so a jump never lands through a wall.
 * `serverRegion` maps a hit to the server's region number (NavWorld.serverRegion).
 */
export function navLanding(nav: NavLike, serverRegion: (hit: any) => number, leg = 200): JumpNav {
  return {
    landing(from, to, peak) {
      const saved = { current: nav.current, vy: nav.vy };
      const rules = { stepUp: Math.max(60, peak), stepDown: 1e7, gravity: 0, maxFall: 0 };
      try {
        let at: V3 = [...from];
        const d = Math.hypot(to[0] - from[0], to[2] - from[2]);
        const n = Math.max(1, Math.ceil(d / leg));
        let hit = null as ReturnType<NavLike['locate']>;
        for (let i = 1; i <= n; i++) {
          const k = i / n;
          const r = nav.move(at, [from[0] + (to[0] - from[0]) * k, at[1], from[2] + (to[2] - from[2]) * k], 0, rules);
          if (!r.hit) break;
          at = r.pos; hit = r.hit;
        }
        hit ??= nav.locate(at[0], at[1], at[2]);
        if (!hit) return null;
        return { pos: at, nav: { sector: hit.sector.info.index, region: serverRegion(hit), polygon: hit.polygon } };
      } finally { nav.current = saved.current; nav.vy = saved.vy; }
    },
  };
}
