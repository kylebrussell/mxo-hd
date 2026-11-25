# Progress log

One entry per milestone: stage, what works, evidence, what's open. Newest first. Evidence with game textures
(screenshots) lives outside the repo, in the session notes folder, under `<stage>-evidence/`.

## 2026-11-24: parallel stages started

- **Stage:** all remaining roadmap stages, in parallel git worktrees under `.worktrees/` (gitignored), one branch each:
  `stage1` (world completeness), `stage3` (characters), `stage4` (other entities, `03` parsing, nav), `stage5` (UI/HUD,
  margin forwarding), `stage6` (combat groundwork: `.ilb`, combat RPCs, FX). Each merges into `master` when it lands;
  Stage 7 polish follows.
- **Plumbing:** `MXO_VITE_PORT`, `MXO_PROXY_PORT` and `MXO_PROXY_DB_LABEL` so several proxies and disposable servers run
  side by side without sharing ports or throwaway databases (`--drop-leftovers` only drops its own label's databases).
- **Server proposals:** started `docs/SERVER-PROPOSALS.md` with movement validation and prompt character release.

## 2026-11-24: Stage 2, smart proxy and into the world (`206f990`)

- **Works:** login, character select, world load from RPC `06`, spawn, movement at 10 Hz, server-confirmed position
  (observer relay, `?sector`, saved row, relog spawn, all Δ 0), two browser tabs seeing each other.
- **Evidence:** `docs/STAGE2.md`; screenshots and logs in `stage2-evidence/`.
- **Open:** avatars, collision, proper `03` parsing, jack-out, margin data (now Stages 3–5).
