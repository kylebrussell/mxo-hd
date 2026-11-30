/**
 * One HUD view at a time across rebuilds (bitmap fonts, second hotbar). A build takes several frames (it yields between
 * sections, docs/PERF.md "Laptop load, step 5") and draws into the shared root, so builds never overlap: changes made
 * while one runs are folded into a single build after it, which reads the latest prefs.
 */
export class HudRebuilds<V extends { close(keepArt: boolean): void }> {
  private running: Promise<void> | null = null;
  private again = false;
  private dead = false;

  constructor(
    public view: V,
    private build: () => Promise<V>,
    /** `leave`: the old view is about to close (take its panels and open windows); `enter`: the new one is up. */
    private swap: { leave(old: V): void; enter(next: V): void },
  ) {}

  /** Rebuild now, or once more after the build in progress. Resolves when no build is left to run. */
  request(): Promise<void> {
    if (this.dead) return Promise.resolve();
    if (this.running) { this.again = true; return this.running; }
    const run = async () => {
      do {
        this.again = false;
        this.swap.leave(this.view);
        this.view.close(true);
        const next = await this.build();
        if (this.dead) { next.close(false); return; }
        this.view = next;
        this.swap.enter(next);
      } while (this.again && !this.dead);
    };
    this.running = run().finally(() => { this.running = null; });
    return this.running;
  }

  /** The view goes for good; a build in progress closes its view when it finishes. */
  destroy(): void {
    if (this.dead) return;
    this.dead = true;
    if (!this.running) this.view.close(false);
  }
}
