/**
 * Death and reconstruct: the stock ReleaseTimer.uia (client.dll viewreleasetimer.cpp) while you are dead.
 *  - "Auto-Reconstruct Timer" (Release_Timer) over Release_Progress, which empties over ui_ReleaseTimeMax seconds: the
 *    client's console variable, registered with the default 590 (client.dll 0x7c941d: push 0x44138000, 590.0f).
 *  - Reconstruct (Release_Button) sends 81 4c (CLIENT_RESPAWN_REQUEST), as does the timer running out: the server has
 *    no timer of its own, so the client reconstructs itself. The server answers with the Loading Area (80 fd, 06).
 *  - VanishingItems stays empty: nothing the server sends names items lost on death.
 * It replaces the plain "Respawn" button the Player window had (HudState.stockRelease hides it).
 */
import type { UiaLayout } from '../../formats/uia';
import { respawnRecord } from '../../net/game';
import { Win, type WinHost } from '../s8social/win';

export const RELEASE_LAYOUT = { rid: 0x60000048, root: 'Release_Base' } as const;
/** ui_ReleaseTimeMax's default (seconds). */
export const RELEASE_TIME_MAX = 590;

export interface ReleaseDeps {
  send(b: Uint8Array, note: string): void;
  dead(): boolean;
  now?(): number;
}

/** The timer's state, apart from the window (testable without a DOM). */
export class ReleaseTimer {
  maxSeconds = RELEASE_TIME_MAX;
  diedAt: number | null = null;
  sent: 'button' | 'auto' | null = null;
  /** The last reconstruct sent (kept after the respawn heal resets `sent`). */
  last: { why: 'button' | 'auto'; at: number } | null = null;
  constructor(private d: ReleaseDeps) {}
  private now() { return this.d.now ? this.d.now() : performance.now(); }
  /** Follows the own death state; true while the window should show. Reconstructs itself at zero. */
  tick(): boolean {
    if (!this.d.dead()) { this.diedAt = null; this.sent = null; return false; }
    this.diedAt ??= this.now();
    if (!this.sent && this.remaining() <= 0) this.reconstruct('auto');
    return true;
  }
  remaining() { return this.diedAt === null ? this.maxSeconds : Math.max(0, this.maxSeconds - (this.now() - this.diedAt) / 1000); }
  fraction() { return this.maxSeconds > 0 ? this.remaining() / this.maxSeconds : 0; }
  reconstruct(why: 'button' | 'auto') {
    if (this.sent || this.diedAt === null) return false;
    this.sent = why;
    this.last = { why, at: this.now() };
    this.d.send(respawnRecord(), `81 4c reconstruct (${why})`);
    return true;
  }
}

export class ReleaseWindow {
  win: Win | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  constructor(private host: WinHost, readonly t: ReleaseTimer, private layout: () => Promise<UiaLayout | null>) {}

  /** Call on every HUD change: opens on death, closes on the respawn heal, runs the countdown in between. */
  async sync() {
    const dead = this.t.tick();
    if (dead && !this.win) {
      const l = await this.layout();
      if (!l || this.win) return;
      const w = (this.win = new Win(this.host, 'release-timer', l, [RELEASE_LAYOUT.root]));
      w.view.onClick('Release_Button', () => { this.t.reconstruct('button'); this.render(); });
    }
    if (dead) {
      this.win?.show(true);
      this.timer ??= setInterval(() => { this.t.tick(); this.render(); if (!this.t.diedAt) this.stop(); }, 250);
    } else { this.win?.show(false); this.stop(); }
    this.render();
  }
  private stop() { if (this.timer) { clearInterval(this.timer); this.timer = null; } }
  render() {
    const w = this.win;
    if (!w?.isOpen) return;
    w.view.progress('Release_Progress', this.t.fraction());
    w.view.disabled('Release_Button', !!this.t.sent);
  }
  reset() { this.stop(); this.win?.show(false); this.win = null; }
}
