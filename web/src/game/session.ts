/**
 * The session lifecycle after the first world load (docs/SESSION.md): world changes (hardline travel, respawn through
 * the Loading Area, any other 81 07 the server sends), jack-out and logout, the hardline booth's prompts and elevators.
 * Protocol records: src/net/session.ts. This class is the state machine only: it reads the server's RPCs, answers
 * what the client answers on its own (81 08, 80 fe 01 after a respawn, 80 fe 00 after the jack-out), and asks its
 * host (play.ts) to tear a world down, load the next one, show a prompt or leave the world. Pure TS: unit-tested with
 * synthetic records (tests/session.test.ts).
 *
 * Named actions a key binding or a panel can call (the input agent binds them; play.ts exposes them on mxoPlay.actions):
 *   jackOut()        80 fc 02: the 30 s jack-out from anywhere, then 80 fe 00 and back to character select
 *   travel(…)        81 8e: hardline travel from the booth's hardline to another one
 *   leaveLoadingArea 80 ff: pick a hardline in the Loading Area
 *   confirmExit()    80 fc 00 | 01: answer a booth's 80 fb prompt
 *   pickFloor(n)     81 40: an elevator floor
 */
import { parseLoadWorld } from '../net/protocol';
import * as S from '../net/session';

export type Phase =
  /** Not in a world (character select, or before the first 06). */
  | 'idle'
  /** In a world, walking. */
  | 'world'
  /** 81 07 arrived: the old world is gone, waiting for the next 06. */
  | 'changing'
  /** A 06 arrived after the reset: the host is loading it. */
  | 'loading'
  /** In the Loading Area: no self spawn, the hardline picker is up. */
  | 'loadingArea'
  /** 80 fc 02 sent: the 30 s jack-out runs. */
  | 'jackingOut'
  /** 80 fe 00 sent: leaving the world for character select. */
  | 'leaving';

export interface LoadWorld { metr: string; env: string; district: number | null; loadingArea: boolean }

export interface SessionHost {
  send(rec: Uint8Array): void;
  log(s: string): void;
  /** 81 07: drop the current world (streaming, nav, objects, entities, avatars, combat). */
  unloadWorld(reason: string): void | Promise<void>;
  /** A 06 after the reset: load it, send 05, wait for the self spawn (not in the Loading Area). */
  loadWorld(w: LoadWorld): Promise<void>;
  /** The jack-out finished (80 fd 00 after 80 fe 00): close the world session and go back to character select. */
  leaveWorld(reason: string): void | Promise<void>;
  /** 80 fb: a hardline's prompt; the host shows it and calls confirmExit() (or the e2e does). */
  exitPrompt?(p: { hardline: number; toLoadingArea: boolean }): void;
  /** 81 3f: an elevator panel; the host shows the floor list and calls pickFloor(). */
  elevatorPanel?(p: { sector: number; region: number }): void;
  /** 81 42: the server moved us to the floor picked. */
  elevatorDing?(d: { region: number; sector: number }): void;
  /** Phase changes (for the HUD). */
  phaseChanged?(p: Phase, was: Phase): void;
}

export interface Timeline { at: number; what: string }

/** 30 s: TeleportHandler.JackoutSeconds. */
export const JACKOUT_MS = 30000;

export class GameSession {
  phase: Phase = 'idle';
  /** Every lifecycle step with its time (performance.now()), for the e2e and docs/SESSION.md. */
  readonly timeline: Timeline[] = [];
  /** World loads that came through this state machine (after the first). */
  readonly loads: LoadWorld[] = [];
  /** 6d answers: the hardlines of each district (logical key) the player may travel to. */
  readonly hardlines = new Map<number, number[]>();
  /** The hardline the server last synchronized (80 fa), e.g. the one a respawn returns to. */
  synced: { logical: number; hardline: number } | null = null;
  prompt: { hardline: number; toLoadingArea: boolean; at: number } | null = null;
  panel: { sector: number; region: number; at: number } | null = null;
  jackout: { startedAt: number; finishedAt: number | null } | null = null;
  /** The last jack-out, kept after reset() (for checks). */
  lastJackout: { startedAt: number; finishedAt: number | null } | null = null;
  /**
   * The world generation: bumped when a world is left (81 07, or the jack-out's 80 fe 00). Async work started for one
   * world (sector nav and statics, model and texture loads) takes a token() and drops its result once it is stale, so
   * nothing of the old world is adopted by the next one (docs/SESSION.md, leak check).
   */
  generation = 0;
  /** A world is gone (the host's unload: any world change, character select, logout): later results are stale. */
  bumpGeneration(): number { return ++this.generation; }
  /** A token for work started now: stale() turns true once the world it was started for is left. */
  token(): { gen: number; stale: () => boolean } {
    const gen = this.generation;
    return { gen, stale: () => gen !== this.generation };
  }
  /** Self-view lists dropped by acceptsViews() (for checks). */
  droppedViews = 0;
  /**
   * Whether a self-view list from the server belongs to a world we keep. Between the 81 07 and its 06 the server still
   * sends creations under the old transport's view numbers (seen live: the observer and an NPC 71 ms after the 81 07,
   * created again under new view ids after our 05). Kept, they became ghost entities with avatars that the next
   * unload freed: the leak check's 80 buffers / 25 textures. After 80 fe 00 nothing more belongs to a world either.
   */
  acceptsViews(): boolean { return this.phase !== 'changing' && this.phase !== 'leaving'; }

  /** Why the last world change started: 'travel', 'respawn', 'loadingArea', 'server'. */
  private reason = 'server';
  private chain: Promise<void> = Promise.resolve();
  private now: () => number;

  constructor(private host: SessionHost, o: { now?: () => number } = {}) {
    this.now = o.now ?? (() => performance.now());
  }

  private set(p: Phase) {
    if (p === this.phase) return;
    const was = this.phase;
    this.phase = p;
    this.note(`phase ${was} -> ${p}`);
    this.host.phaseChanged?.(p, was);
  }

  private note(what: string) {
    this.timeline.push({ at: this.now(), what });
    if (this.timeline.length > 500) this.timeline.splice(0, 100);
    this.host.log(`session: ${what}`);
  }

  private send(rec: Uint8Array, what: string) {
    this.note(`-> ${what}`);
    this.host.send(rec);
  }

  /** The host finished its first world load (play.ts enterWorld). */
  entered() { this.set('world'); }
  /** The host is at character select (or closed the connection). */
  reset() { this.set('idle'); this.prompt = null; this.panel = null; this.jackout = null; this.hardlines.clear(); }

  /** Runs host steps one after another (an 06 must not load before the unload of the old world has finished). */
  private queue(f: () => void | Promise<void>): Promise<void> {
    const p = this.chain.then(f);
    this.chain = p.catch((e) => this.host.log(`session: ${(e as Error).message}`));
    return p;
  }
  /** Resolves once every queued host step has run. */
  settled(): Promise<void> { return this.chain; }

  /** Every RPC record the server sends this client, in order. */
  onRpc(rec: Uint8Array): void {
    if (S.isWorldReset(rec)) {
      // 81 07: unload; answer 81 08 at once (the server waits for it before it resets the transport).
      if (this.phase === 'idle') return;
      this.note(`<- 81 07 world reset (${this.reason})`);
      this.send(S.readyWorldChangeRecord(), '81 08 ready for the world change');
      this.generation++;
      this.set('changing');
      this.prompt = null; this.panel = null;
      const why = this.reason;
      void this.queue(() => this.host.unloadWorld(why));
      return;
    }
    if (S.isLoadingAreaTransition(rec)) { this.note('<- 81 09 Loading Area'); return; }
    if (rec[0] === 0x06 && this.phase === 'changing') {
      const w = parseLoadWorld(rec);
      if (!w) return;
      const district = S.loadWorldDistrict(rec);
      const lw: LoadWorld = { ...w, district, loadingArea: district === S.LOADING_AREA };
      this.note(`<- 06 ${w.metr} (district ${district})`);
      this.loads.push(lw);
      this.set('loading');
      void this.queue(async () => {
        try {
          await this.host.loadWorld(lw);
        } catch (e) {
          // Stay out of `loading` so jack-out works; don't rethrow (queue() would log this again).
          this.host.log(`session: ${(e as Error).message}`);
          this.reason = 'server';
          this.set('world');
          return;
        }
        this.reason = 'server';
        this.set(lw.loadingArea ? 'loadingArea' : 'world');
      });
      return;
    }
    if (this.phase === 'jackingOut' && S.isJackoutCancelled(rec)) {
      this.note('<- 2e 07 jack-out cancelled');
      this.jackout = null;
      this.set('world');
      return;
    }
    const fin = S.parseExitFinish(rec);
    if (fin) {
      this.note(`<- 80 fd ${fin}`);
      if (fin === 'quit') {
        if (this.phase === 'leaving') return; // the second 80 fd, after our 80 fe 00
        if (this.jackout) { this.jackout.finishedAt = this.now(); this.lastJackout = { ...this.jackout }; }
        this.send(S.gameFinishRecord(0), '80 fe 00 quit');
        this.generation++;
        this.set('leaving');
        // Success stays in `leaving`: the host's leaveToSelect calls reset(). A throw never gets there, so recover
        // here — and don't rethrow, or queue() logs the same line again.
        void this.queue(async () => {
          try {
            await this.host.leaveWorld('jack-out');
          } catch (e) {
            this.host.log(`session: ${(e as Error).message}`);
            this.set('idle');
          }
        });
      } else {
        // Respawn (after 81 4c) or "exit to the Loading Area" at a hardline: the client confirms on its own.
        this.reason = fin === 'respawn' ? 'respawn' : 'loadingArea';
        this.send(S.gameFinishRecord(1), '80 fe 01 to the Loading Area');
      }
      return;
    }
    const prompt = S.parseExitPrompt(rec);
    if (prompt) {
      this.prompt = { ...prompt, at: this.now() };
      this.note(`<- 80 fb hardline ${prompt.hardline} ${prompt.toLoadingArea ? 'exit to the Loading Area' : 'jack out'}?`);
      this.host.exitPrompt?.(prompt);
      return;
    }
    const sync = S.parseHardlineSync(rec);
    if (sync) { this.synced = { logical: sync.logical, hardline: sync.hardline }; return; }
    const status = S.parseHardlineStatus(rec);
    if (status) { this.hardlines.set(status.logical, status.hardlines); return; }
    const panel = S.parseElevatorPanel(rec);
    if (panel) {
      this.panel = { ...panel, at: this.now() };
      this.note(`<- 81 3f elevator panel, sector ${panel.sector} region ${panel.region}`);
      this.host.elevatorPanel?.(panel);
      return;
    }
    const ding = S.parseElevatorDing(rec);
    if (ding) {
      this.note(`<- 81 42 elevator at region ${ding.region}`);
      this.panel = null;
      this.host.elevatorDing?.(ding);
    }
  }

  // ------------------------------------------------------------ actions

  /** 80 fc 02: the 30 s jack-out (TeleportHandler case 02; the server sends 80 fd when it is over). */
  jackOut(): boolean {
    if (this.phase !== 'world') return false;
    this.jackout = { startedAt: this.now(), finishedAt: null };
    this.send(S.exitConfirmRecord(S.JACKOUT_START), '80 fc 02 jack out');
    this.set('jackingOut');
    return true;
  }
  /** Seconds left of a running jack-out. */
  jackoutLeft(): number | null {
    return this.phase === 'jackingOut' && this.jackout ? Math.max(0, (JACKOUT_MS - (this.now() - this.jackout.startedAt)) / 1000) : null;
  }

  /** 81 8e: hardline travel. `from` is the hardline of the booth used (in the current district). */
  travel(from: { logical: number; hardline: number }, to: { logical: number; hardline: number }): boolean {
    if (this.phase !== 'world') return false;
    this.reason = 'travel';
    this.send(S.hardlineTeleportRecord(from.hardline, from.logical, to.hardline, to.logical),
      `81 8e hardline ${from.logical}/${from.hardline} -> ${to.logical}/${to.hardline}`);
    return true;
  }

  /** 80 ff: leave the Loading Area at a hardline. */
  leaveLoadingArea(to: { logical: number; hardline: number }): boolean {
    if (this.phase !== 'loadingArea') return false;
    this.reason = 'travel';
    this.send(S.laSelectRecord(to.logical, to.hardline), `80 ff hardline ${to.logical}/${to.hardline}`);
    return true;
  }

  /** 6c: ask which hardlines of a district the map may show (the 6d answer lands in `hardlines`). */
  requestHardlines(logical: number) { this.host.send(S.hardlineStatusRecord(logical)); }

  /** Answers a booth's 80 fb prompt: 80 fc 00 (jack out here) or 80 fc 01 (exit to the Loading Area). */
  confirmExit(): boolean {
    const p = this.prompt;
    if (!p) return false;
    this.prompt = null;
    if (!p.toLoadingArea) this.jackout = { startedAt: this.now(), finishedAt: null };
    this.send(S.exitConfirmRecord(p.toLoadingArea ? 1 : 0), p.toLoadingArea ? '80 fc 01 exit to the Loading Area' : '80 fc 00 jack out here');
    if (!p.toLoadingArea) this.set('jackingOut');
    return true;
  }
  cancelExit() { this.prompt = null; }

  /** 81 40: a floor of the elevator panel the server showed (1 = the bottom floor). */
  pickFloor(button: number): boolean {
    if (!this.panel) return false;
    this.send(S.elevatorFloorRecord(button), `81 40 floor ${button}`);
    return true;
  }
  closePanel() { if (this.panel) { this.panel = null; this.host.send(S.elevatorCloseRecord()); } }
}
