import { describe, expect, it } from 'vitest';
import { workerE2e, type WorkerE2eHost } from '../src/render/worker-e2e';

/** docs/RENDER-WORKER.md "Checks": ?e2e=worker's steps against a scripted page. */
function host(o: { clipPlays?: boolean; previewModel?: string | null; props?: number; fight?: Record<string, any>; plates?: number } = {}) {
  const emotes: { at: number; view: number; action: number; name?: string; clip?: string; played: boolean }[] = [];
  const preview = { frames: 0, model: null as string | null, canvases: 0, rendering: false, targets: [] as never[] };
  const windows: string[] = [];
  let open: string | null = null;
  let now = 1000;
  const h: WorkerE2eHost = {
    now: () => now,
    backend: () => 'worker', log: () => {}, sleep: async (ms) => {
      now += ms;
      // the page's clock: an open window draws frames, an emote's clip finishes
      if (open) { preview.frames += 3; preview.model = o.previewModel === undefined ? 'male small_male' : o.previewModel; preview.canvases = 1; }
      for (const e of emotes) if (o.clipPlays !== false) e.played = true;
    },
    chat: (t) => { if (t === '/clap') emotes.push({ at: now + 1, view: 2, action: 4, name: 'clap', clip: 'Stand_Emote_Clap', played: false }); },
    emotes: () => emotes,
    window: (w, v) => { windows.push(`${w}:${v}`); open = v ? w : null; },
    preview: () => preview,
    props: () => ({ drawnNear: () => new Array(o.props ?? 3).fill({}), stats: () => ({ drawn: o.props ?? 3, drawCalls: 9, failed: 0 }) }),
    feet: () => [0, 0, 0],
    fight: async () => o.fight ?? { pass: true, checks: { clips: { requested: 12, played: 12, missing: [], noCharacter: 0 }, controller: { clipEvents: 30 }, fx: { played: 9, failures: 0, framesDrawn: 40 } }, passParts: { clipsOk: true } },
    plates: () => ({ tested: o.plates ?? 5, occluded: 1, ms: 0.4, shown: 6 }),
    viewProj: () => (o.plates === 0 ? null : new Float32Array(16)),
  };
  return { h, windows };
}

describe('?e2e=worker', () => {
  it('passes when the emote plays, both previews draw, props are drawn and the fight\'s clips all played', async () => {
    const { h, windows } = host();
    const r = await workerE2e(h);
    expect(r.pass).toBe(true);
    expect(r.backend).toBe('worker');
    expect(r.emote).toMatchObject({ pass: true, clip: 'Stand_Emote_Clap', played: true });
    expect([r.preview.character.pass, r.preview.inventory.pass, r.preview.character.model]).toEqual([true, true, 'male small_male']);
    expect(windows).toEqual(['character:true', 'character:false', 'inventory:true', 'inventory:false']);
    expect(r.props).toMatchObject({ pass: true, near: 3 });
    expect(r.combat).toMatchObject({ pass: true, clips: { requested: 12, played: 12 }, clipEvents: 30, fx: { played: 9, framesDrawn: 40 } });
    expect(r.plates).toMatchObject({ pass: true, tested: 5, occluded: 1, viewProj: true });
  });

  it('fails the step that broke and says why', async () => {
    const r = await workerE2e(host({ clipPlays: false, previewModel: null, props: 0, plates: 0, fight: { pass: false, error: 'no NPC near', checks: { clips: { requested: 4, played: 2, missing: [], noCharacter: 2 } } } }).h);
    expect(r.pass).toBe(false);
    expect([r.emote.pass, r.preview.pass, r.props.pass, r.plates.pass, r.combat.pass]).toEqual([false, false, false, false, false]);
    expect(r.combat).toMatchObject({ clips: { noCharacter: 2 }, error: 'no NPC near' });
  });

  it('a fight that passes without any effect drawn fails the combat step (step 3c: the FX reach the screen)', async () => {
    const r = await workerE2e(host({ fight: { pass: true, checks: { clips: { requested: 2, played: 2, missing: [], noCharacter: 0 }, fx: { played: 3, failures: 0, framesDrawn: 0 } } } }).h);
    expect([r.combat.pass, r.pass]).toEqual([false, false]);
  });

  it('&combat=0 leaves the fight out', async () => {
    const r = await workerE2e(host().h, { combat: false });
    expect([r.pass, 'combat' in r]).toEqual([true, false]);
  });
});
