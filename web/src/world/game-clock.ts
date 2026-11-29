/**
 * The game clock: which day of the sky calendar it is and how far through that day, from a game time in seconds.
 *
 * From client.dll's cvar registrations (the default is pushed next to each name):
 *   WR_EnvDayLength             3600.0  seconds per game day (the shipped autoexec.cfg has console shortcuts for
 *                                       30 and 3000)
 *   WR_EnvDefaultStartDayOffset 0.33    added to the day count (so t = 0 is ~08:00 on day 0)
 *   WR_EnvStartTimeOfDay        0
 * so  days = t / dayLength + 0.33,  time of day = frac(days),  calendar day = floor(days) mod tsec.days
 * (default.tsec is a 28-day calendar; most event skies have 1 day).
 *
 * Which clock `t` is has not been proven (medium-low confidence). The client's environment code reads a game time
 * that is most likely the server's simulation time (the own-view state updates carry a u32 sim time in ms,
 * src/net/views.ts MoveState.time), so feed it with {@link GameClock.fromSimTime} when it is seen. Without one the
 * clock falls back to wall-clock seconds since the Unix epoch, which at least keeps every browser on the same
 * hour. Between updates the clock advances with the local monotonic clock.
 *
 * URL overrides (testing): `?time=<hours>` pins the time of day (e.g. time=12 for noon, 19.5 for 19:30),
 * `?daylength=<seconds>` changes the day length (e.g. 120 for a two-minute day), `?day=<n>` pins the calendar day.
 */
import type { SkyState } from '../formats/sky';

/** Seconds per game day (WR_EnvDayLength). */
export const DAY_LENGTH_S = 3600;
/** Day offset added to the game time (WR_EnvDefaultStartDayOffset). */
export const START_DAY_OFFSET = 0.33;

export interface ClockReading {
  /** Calendar day, 0 .. days - 1. */
  day: number;
  /** Time of day: 0 = midnight, 0.5 = noon. */
  fraction: number;
}

/** Pure clock maths: game time `t` (s) -> calendar day and time of day. */
export function clockAt(t: number, days = 1, dayLength = DAY_LENGTH_S, offset = START_DAY_OFFSET): ClockReading {
  const d = Math.max(1, Math.round(days) || 1);
  const len = dayLength > 0 ? dayLength : DAY_LENGTH_S;
  const total = t / len + offset;
  const whole = Math.floor(total);
  let fraction = total - whole;
  if (fraction >= 1) fraction = 0; // float edge
  return { day: ((whole % d) + d) % d, fraction };
}

/** "HH:MM" for a time of day. */
export function formatTimeOfDay(fraction: number): string {
  const m = Math.floor((((fraction % 1) + 1) % 1) * 1440 + 1e-6) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

export type ClockSource = 'wall' | 'sim' | 'set';

export interface GameClockOptions {
  dayLength?: number;
  offset?: number;
  /** Pin the time of day (hours, 0..24). */
  fixedHour?: number | null;
  /** Pin the calendar day. */
  fixedDay?: number | null;
  /** Monotonic local clock, ms (default performance.now). */
  monotonic?: () => number;
  /** Wall clock, ms since the epoch (default Date.now). */
  wall?: () => number;
}

export class GameClock {
  dayLength: number;
  offset: number;
  fixedHour: number | null;
  fixedDay: number | null;
  /** Where the current time comes from. */
  source: ClockSource = 'wall';
  private anchor: { t: number; at: number } | null = null;
  private readonly monotonic: () => number;
  private readonly wall: () => number;

  constructor(o: GameClockOptions = {}) {
    this.dayLength = o.dayLength && o.dayLength > 0 ? o.dayLength : DAY_LENGTH_S;
    this.offset = o.offset ?? START_DAY_OFFSET;
    this.fixedHour = o.fixedHour ?? null;
    this.fixedDay = o.fixedDay ?? null;
    this.monotonic = o.monotonic ?? (() => performance.now());
    this.wall = o.wall ?? (() => Date.now());
  }

  /** `?time=<hours>`, `?daylength=<seconds>`, `?day=<n>` (anything unparsable is ignored). */
  static fromUrl(search: string | URLSearchParams, o: GameClockOptions = {}): GameClock {
    const p = typeof search === 'string' ? new URLSearchParams(search) : search;
    const num = (k: string) => { const v = p.get(k); if (v === null || v.trim() === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
    const hour = num('time'), len = num('daylength'), day = num('day');
    return new GameClock({
      ...o,
      fixedHour: hour !== null ? ((hour % 24) + 24) % 24 : o.fixedHour,
      dayLength: len !== null && len > 0 ? len : o.dayLength,
      fixedDay: day !== null ? Math.floor(day) : o.fixedDay,
    });
  }

  /** Set the game time in seconds (advances with the local clock from here on). */
  setTime(seconds: number, atMs = this.monotonic(), source: ClockSource = 'set'): void {
    if (!Number.isFinite(seconds)) return;
    this.anchor = { t: seconds, at: atMs };
    this.source = source;
  }

  /** The server's simulation time in ms (own-view state updates), received at local time `atMs`. */
  fromSimTime(ms: number, atMs = this.monotonic()): void { this.setTime(ms / 1000, atMs, 'sim'); }

  /** Back to the wall clock. */
  useWallClock(): void { this.anchor = null; this.source = 'wall'; }

  /** The game time now, seconds. */
  seconds(nowMs = this.monotonic()): number {
    if (!this.anchor) return this.wall() / 1000;
    return this.anchor.t + (nowMs - this.anchor.at) / 1000;
  }

  /** Calendar day and time of day now, for a calendar of `days` days (the tsec's). */
  read(days = 1, nowMs?: number): ClockReading {
    const r = clockAt(this.seconds(nowMs), days, this.dayLength, this.offset);
    if (this.fixedHour !== null) r.fraction = (((this.fixedHour / 24) % 1) + 1) % 1;
    if (this.fixedDay !== null) { const d = Math.max(1, Math.round(days) || 1); r.day = ((this.fixedDay % d) + d) % d; }
    return r;
  }

  /** "HH:MM" now. */
  timeOfDay(nowMs?: number): string { return formatTimeOfDay(this.read(1, nowMs).fraction); }
}

let shared: GameClock | null = null;
/**
 * The page's game clock (created from the page URL on first use). Every Sky follows it unless given its own, so a
 * page feeds this one instance (play.ts: the server's sim time) and every world it opens uses it.
 */
export function defaultGameClock(): GameClock {
  if (!shared) shared = GameClock.fromUrl(typeof location !== 'undefined' ? location.search : '');
  return shared;
}

/**
 * Night for gameplay (music, lights): the tsec's EXTERIOR_LIGHTS switch (on from ~18:00 to ~06:00 in the stock skies,
 * always on in the Halloween sky), or the sun below the horizon.
 */
export function isNight(state: SkyState | null | undefined): boolean {
  if (!state) return false;
  if (state.exteriorLights) return true;
  const [ew, ns] = state.sun.angles.map((a) => (a * Math.PI) / 180);
  return Math.sin(ew) * Math.sin(ns) < 0;
}
