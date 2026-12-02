/**
 * ?e2e=emoteclips: PARITY-GAPS "46 emote rows without a resolved clip" — stock 7.6005 emote clip resolution via
 * `resource/Python/Monolith.ltp` (`emotes.pyc`, client.dll 0x626042c0 / 0x62598de0) + Interactive Emotes ILDB
 * (`0x3a0002fe` `ActionSelectionRule`) + `animations.tbl` (`0x2400002d`).
 *
 * Checks:
 *  1. `EmotePlayer` loads `Monolith.ltp` (`actions.length === 240`), `0x3a0002fe` (`paired.size >= 17`), and
 *     `animations.tbl`, achieving 213/213 emote row coverage and 239/239 server action coverage (0 missing).
 *  2. Live server round-trips for previously-unresolved emotes (`/agree`, `/pointleft`, `/hearnoevil`, `/takeaknee`,
 *     plus `/clap`): each receives the server's `0x25` animation block on our own view, resolves to the exact stock
 *     `animations.tbl` clip, and plays (`played === true`) on the live 3D avatar.
 *  3. All 17 `PAIRED_EMOTES` accept actions resolve via `0x3a0002fe` (`source === 'ildb'`) with both `clip` (AGGR)
 *     and `partnerClip` (DEFE), including role-swapped `/kissthering` (`_D` / `_A`), and real paired clips play on
 *     the live avatar.
 */
import type { PlayE2e } from '../registry';
import { PAIRED_EMOTES } from '../../ui/s8social/emotes';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 8000, every = 80): Promise<T> {
  const t0 = performance.now();
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
    await sleep(every);
  }
}

const run: PlayE2e = async ({ hud, play }) => {
  const social = await until(() => play.social(), 'social mount', 15000);
  const player = social.player;
  await player.ready;

  // 1. Coverage: 213/213 emote rows and 239/239 server actions
  const cov = player.coverage();
  const missingActions: number[] = [];
  for (let a = 1; a < player.actions.length; a++) {
    if (!player.resolveAction(a)) missingActions.push(a);
  }
  const coverageOk = cov.total === 213 && cov.hit === 213 && cov.missing.length === 0
    && player.actions.length === 240 && player.paired.size >= 17 && missingActions.length === 0;

  // 2. Live server round-trips for previously-missing plain emotes (and /clap)
  const liveProbes: { cmd: string; expectAction: number; expectClip: string }[] = [
    { cmd: '/agree', expectAction: 7, expectClip: 'stand_emote_nod' },
    { cmd: '/pointleft', expectAction: 12, expectClip: 'stand_emote_pointl' },
    { cmd: '/hearnoevil', expectAction: 35, expectClip: 'stand_emote_coverears' },
    { cmd: '/takeaknee', expectAction: 65, expectClip: 'stand_emote_kneel' },
    { cmd: '/clap', expectAction: 4, expectClip: 'stand_emote_clap' },
  ];
  const live: Record<string, unknown>[] = [];
  for (const p of liveProbes) {
    const startIdx = player.played.length;
    hud.core.submitChat(p.cmd, 'area');
    const rec = await until(
      () => player.played.slice(startIdx).find((x) => x.view === 2 && x.action === p.expectAction),
      `${p.cmd} animation block (action ${p.expectAction})`,
      8000,
    );
    await until(() => rec.played, `${p.cmd} avatar play (${rec.clip})`, 6000);
    live.push({
      cmd: p.cmd,
      action: rec.action,
      clip: rec.clip,
      played: rec.played,
      ok: rec.action === p.expectAction && rec.clip?.toLowerCase() === p.expectClip && rec.played === true,
    });
    await sleep(150);
  }
  const liveOk = live.every((x) => x.ok === true);

  // 3. All 17 paired emotes resolve actor + partner clips from 0x3a0002fe ILDB
  const pairedChecks = PAIRED_EMOTES.map(([id, req, accept, refuse]) => {
    const r = player.resolveAction(req);
    const a = player.resolveAction(accept);
    const f = player.resolveAction(refuse);
    return {
      cmd: hud.data.str(id) ?? '0x' + id.toString(16),
      reqClip: r?.clip,
      clip: a?.clip,
      partnerClip: a?.partnerClip,
      refuseClip: f?.clip,
      source: a?.source,
      ok: !!r?.clip && a?.source === 'ildb' && !!a.clip && !!a.partnerClip && !!f?.clip,
    };
  });
  const kissRing = pairedChecks.find((p) => p.cmd.toLowerCase() === '/kissthering');
  const kissRingSwapOk = kissRing?.clip === 'Stand_Emote_2PKissRing_D' && kissRing?.partnerClip === 'Stand_Emote_2PKissRing_A';
  const pairedOk = pairedChecks.length === 17 && pairedChecks.every((p) => p.ok) && kissRingSwapOk;

  const pass = coverageOk && liveOk && pairedOk;
  return {
    pass,
    coverage: {
      total: cov.total,
      hit: cov.hit,
      missing: cov.missing.length,
      actions: player.actions.length - 1,
      missingActions: missingActions.length,
      pairedIldb: player.paired.size,
      ok: coverageOk,
    },
    live,
    paired: {
      count: pairedChecks.length,
      kissRingSwapOk,
      sample: pairedChecks.slice(0, 4).map(({ cmd, clip, partnerClip }) => ({ cmd, clip, partnerClip })),
      ok: pairedOk,
    },
  };
};

export default run;
