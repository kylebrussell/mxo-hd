/**
 * The subway map's state, driven by the server's records only (src/net/subway.ts) and the district's own NETS data
 * (src/formats/nets.ts). No DOM: ./subway-window.ts draws it, tests drive it directly.
 *
 * What the stock client does (mxo-hd docs/CLIENT-ACTIONS.md "Subway in detail", client.dll viewsubwaymap.cpp):
 *  - 81 3a: open the map at the line and connector within 2000 units of the position, and answer 81 3d; with no
 *    connector there the map stays shut;
 *  - 81 3e: the departure countdown (m:ss), starting at 60 and taking only lower values; at 0 "The subway is now
 *    leaving the station... sorry, but you missed it!", 81 3b, and the map closes;
 *  - clicking a link connector ("Downtown", "Richland", "International District") switches the map to that district's
 *    line of the same name; the player can't pick their own station; Accept sends 81 3c and closes the map;
 *  - Cancel sends 81 3b and closes the map.
 */
import { connectorNear, subwayWorld, type SubwayConnector, type SubwayLine } from '../../formats/nets';
import * as W from '../../net/subway';

export interface StationRef { world: number; line: number; connector: number }
export const sameStation = (a: StationRef | null | undefined, b: StationRef | null | undefined) =>
  !!a && !!b && a.world === b.world && a.line === b.line && a.connector === b.connector;

export interface SubwayDeps {
  send(rec: Uint8Array, note: string): void;
  /** The universe world id (12, 7, 169) of the district we are in now, or null outside the cities. */
  world(): number | null;
  /** A district's lines from its .metr (cached by the caller). */
  lines(world: number): Promise<SubwayLine[]>;
  /** A chat system line. */
  sys(text: string): void;
  /** A client string, when the install has it. */
  str?(id: number): string | undefined;
  changed?(): void;
}

/** stringtable_client 0x32000004, the client's line when the countdown runs out. */
export const MISSED_STRING = 0x32000004;
export const MISSED_TEXT = 'The subway is now leaving the station... sorry, but you missed it!';

export interface SubwayView {
  /** The district shown and its lines. */
  world: number;
  lines: SubwayLine[];
  /** Line index shown first (the one we stand on, or the one the link connector named). */
  focusLine: number;
}

export class SubwayMap {
  /** Where the map opened (our station); null when the map is shut. */
  here: StationRef | null = null;
  view: SubwayView | null = null;
  /** Districts shown before this one (the Back button). */
  history: SubwayView[] = [];
  selected: StationRef | null = null;
  countdown = W.SUBWAY_DEPARTURE;
  /** What happened, for e2e checks and evidence. */
  log: { at: number; what: string }[] = [];
  /** Why the last 81 3a didn't open the map (no connector near, no district), for checks. */
  refused: string | null = null;
  private opening = 0;

  constructor(private deps: SubwayDeps) {}

  get isOpen() { return !!this.view; }
  private note(what: string) { this.log.push({ at: performance.now(), what }); if (this.log.length > 200) this.log.shift(); }
  private changed() { this.deps.changed?.(); }

  /** Every server record (the caller filters nothing). Returns true when it was a subway record. */
  onRpc(rec: Uint8Array): boolean {
    const at = W.parseSubwayOpen(rec);
    if (at) { void this.open(at); return true; }
    const s = W.parseSubwayCountdown(rec);
    if (s !== null) { this.onCountdown(s); return true; }
    // 81 07: the world is unloading (a ride, a hardline, a death): the map goes with it, nothing to send.
    if (rec.length >= 2 && rec[0] === 0x81 && rec[1] === 0x07 && this.view) { this.close('world change'); return false; }
    return false;
  }

  async open(pos: [number, number, number]) {
    const token = ++this.opening;
    const world = this.deps.world();
    this.note(`<- 81 3a ${pos.map((v) => v.toFixed(0)).join(', ')}`);
    if (world == null) { this.refused = 'not in a city with subways'; this.note(this.refused); return false; }
    const lines = await this.deps.lines(world);
    if (token !== this.opening) return false;
    const hit = connectorNear(lines, pos);
    if (!hit) { this.refused = `no subway connector within 2000 of ${pos.map((v) => v.toFixed(0)).join(', ')}`; this.note(this.refused); this.changed(); return false; }
    this.refused = null;
    this.here = { world, line: hit.line.index, connector: hit.connector.index };
    this.view = { world, lines, focusLine: hit.line.index };
    this.history = [];
    this.selected = null;
    this.countdown = W.SUBWAY_DEPARTURE;
    this.deps.send(W.subwayMapOpenRecord(), '81 3d the map is open');
    this.note(`open at ${world}/${hit.line.index}/${hit.connector.index}`);
    this.changed();
    return true;
  }

  onCountdown(s: number) {
    if (!this.view) return;
    if (s < this.countdown) this.countdown = s;
    if (this.countdown <= 0) {
      this.deps.sys(this.deps.str?.(MISSED_STRING) ?? MISSED_TEXT);
      this.deps.send(W.subwayCancelRecord(), '81 3b the train left');
      this.close('missed');
      return;
    }
    this.changed();
  }

  /** Clicks a connector of the shown district: a link switches districts, a station is selected. */
  async pick(line: number, connector: number) {
    const v = this.view;
    if (!v) return;
    const l = v.lines.find((x) => x.index === line);
    const c = l?.connectors.find((x) => x.index === connector);
    if (!l || !c) return;
    if (c.link && c.link !== v.world && subwayWorld(c.link)) {
      const lines = await this.deps.lines(c.link);
      if (this.view !== v) return;
      // The other district's line with the same name, else its first named line.
      const same = lines.find((x) => x.nameId === l.nameId && x.connectors.length) ?? lines.find((x) => x.nameId && x.connectors.length);
      if (!same) return;
      this.history.push(v);
      this.view = { world: c.link, lines, focusLine: same.index };
      this.selected = null;
      this.note(`map switched to world ${c.link} line ${same.index}`);
      this.changed();
      return;
    }
    const ref = { world: v.world, line, connector };
    if (sameStation(ref, this.here)) return; // the client won't let you pick your own station
    if (!isStation(l, c, v.world)) return;
    this.selected = ref;
    this.changed();
  }

  back() {
    const prev = this.history.pop();
    if (!prev || !this.view) return;
    this.view = prev;
    this.selected = null;
    this.changed();
  }

  /** Accept: ride to the selected station. */
  go(): boolean {
    const s = this.selected;
    if (!this.view || !s) return false;
    this.deps.send(W.subwayPickRecord(s.world, s.line, s.connector), `81 3c ride to ${s.world}/${s.line}/${s.connector}`);
    this.close('ride');
    return true;
  }

  cancel() {
    if (!this.view) return;
    this.deps.send(W.subwayCancelRecord(), '81 3b cancel');
    this.close('cancel');
  }

  private close(why: string) {
    this.view = null; this.history = []; this.selected = null; this.here = null;
    this.note(`closed (${why})`);
    this.changed();
  }
}

/**
 * A station the map lets you ride to: a connector of a named line that isn't a link to another district (a link that
 * names its own world, Richland - Tabor Park [ Yellow Line ], is an ordinary station). As the server's
 * SubwayStation.IsStation.
 */
export const isStation = (l: SubwayLine, c: SubwayConnector, world: number) => !!l.nameId && !(c.link && c.link !== world);
