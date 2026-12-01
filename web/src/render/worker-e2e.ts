/**
 * `?e2e=worker` (docs/RENDER-WORKER.md "Checks"): what the render worker changed on the page, checked headless. It
 * runs after the generic world e2e (character select, avatarCheck, the indoor door check) and adds:
 *
 * - **emote**: `/clap`; our own view's emote block arrives and its clip plays on our character (the clip result comes
 *   back from whichever thread animates it);
 * - **preview**: the Status window (`character`) and the Inventory paper doll draw our character on the page
 *   (CharacterPreview: frames drawn, the model, its canvases);
 * - **props**: props drawn near us (the props layer's numbers, from the worker in worker mode);
 * - **plates**: the nameplate occlusion test answers (step 3c: in the worker, against its depth buffer) and the camera
 *   matrices the page projects with (nameplates, picking a character, the combat UI) are there;
 * - **combat**: a fight (src/combat/e2e.ts), its clip counts (requested, played, missing, without a character) and its
 *   effects (step 3c: played on the page's request, drawn in the worker; at least one drew).
 *
 * It reports which backend drew, so the same URL with `&worker=0` and `&worker=1` gives the pair.
 */
export interface WorkerE2eHost {
  backend(): string | undefined;
  log(s: string): void;
  sleep(ms: number): Promise<unknown>;
  /** The clock the waits are timed by (tests); performance.now by default. */
  now?(): number;
  chat(text: string): void;
  /** The emote player's records (src/ui/s8social/emote-player.ts). */
  emotes(): readonly { at: number; view: number; action: number; name?: string; clip?: string; played: boolean }[] | undefined;
  window(name: 'character' | 'inventory', open: boolean): void;
  preview(): { frames: number; model: string | null; canvases: number; rendering: boolean; targets: { widget?: string; width: number; height: number; frames: number }[] } | undefined;
  props(): { drawnNear(pos: readonly number[], r?: number): unknown[]; stats(near?: readonly number[], r?: number): Record<string, unknown> } | undefined;
  feet(): readonly number[] | null;
  fight(): Promise<Record<string, any>>;
  /** The nameplate occlusion test's last answer, and how many plates were up this frame. */
  plates(): { tested: number; occluded: number; ms: number; shown: number } | undefined;
  viewProj(): Float32Array | null;
}

let clock: () => number = () => performance.now();
async function until<T>(f: () => T | undefined | null | false, ms: number, sleep: (ms: number) => Promise<unknown>): Promise<T | null> {
  const end = clock() + ms;
  for (;;) {
    const v = f();
    if (v) return v;
    if (clock() > end) return null;
    await sleep(100);
  }
}

export async function workerE2e(h: WorkerE2eHost, o: { combat?: boolean } = {}): Promise<Record<string, any>> {
  clock = h.now ? () => h.now!() : () => performance.now();
  const out: Record<string, any> = { backend: h.backend() };
  const step = async (name: string, f: () => Promise<Record<string, any>>) => {
    try { out[name] = await f(); } catch (e) { out[name] = { pass: false, error: (e as Error).message }; }
    h.log(`worker e2e ${name}: ${out[name].pass ? 'pass' : 'FAIL'}`);
  };

  await step('emote', async () => {
    const t = clock();
    h.chat('/clap');
    const own = await until(() => h.emotes()?.find((p) => p.at > t && p.view === 2), 8000, h.sleep);
    if (!own) return { pass: false, error: "no emote block on our own view (/clap)" };
    const played = await until(() => own.played, 4000, h.sleep);
    return { pass: !!own.clip && !!played, name: own.name ?? null, clip: own.clip ?? null, played: own.played };
  });

  await step('preview', async () => {
    const res: Record<string, any> = {};
    for (const w of ['character', 'inventory'] as const) {
      const f0 = h.preview()?.frames ?? 0;
      h.window(w, true);
      const drawn = await until(() => { const p = h.preview(); return p && p.frames >= f0 + 5 && p.model && p.canvases > 0 ? p : null; }, 8000, h.sleep);
      const p = h.preview();
      res[w] = { frames: p ? p.frames - f0 : 0, model: p?.model ?? null, canvases: p?.canvases ?? 0, targets: p?.targets ?? [], pass: !!drawn };
      h.window(w, false);
      await h.sleep(300);
    }
    return { ...res, pass: res.character.pass && res.inventory.pass };
  });

  await step('props', async () => {
    const f = h.feet();
    const p = h.props();
    if (!f || !p) return { pass: false, error: 'no props layer or position' };
    const near = await until(() => (p.drawnNear(f, 4000).length ? p.drawnNear(f, 4000) : null), 10000, h.sleep);
    const s = p.stats(f, 4000);
    return { pass: !!near, near: near?.length ?? 0, drawn: s.drawn, drawCalls: s.drawCalls, failed: s.failed };
  });

  await step('plates', async () => {
    const t = await until(() => { const p = h.plates(); return p && p.tested > 0 ? p : null; }, 8000, h.sleep);
    const vp = h.viewProj();
    const p = h.plates();
    return { pass: !!t && !!vp, tested: p?.tested ?? 0, occluded: p?.occluded ?? 0, shown: p?.shown ?? 0, ms: p?.ms ?? null, viewProj: !!vp };
  });

  if (o.combat !== false) {
    await step('combat', async () => {
      const r = await h.fight();
      const c = r.checks?.clips ?? r.clips ?? null;
      // the effects: played (the controller's requests) and drawn (the FX layer, wherever it draws)
      const fx = r.checks?.fx ?? null;
      // the clips' .ana events (hit timing) come back from the thread that animates the fighters
      const fxOk = !!fx && fx.played > 0 && fx.framesDrawn > 0;
      return { pass: !!r.pass && fxOk, clips: c, clipEvents: r.checks?.controller?.clipEvents ?? null, fx, passParts: r.passParts ?? null,
        melee: r.melee ?? null, gun: r.gun ?? null, error: r.error ?? null };
    });
  }

  out.pass = ['emote', 'preview', 'props', 'plates', ...(o.combat !== false ? ['combat'] : [])].every((k) => out[k]?.pass);
  return out;
}
