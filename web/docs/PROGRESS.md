# Progress log

One entry per milestone: stage, what works, evidence, what's open. Newest first. Evidence with game textures
(screenshots) lives outside the repo, in the session notes folder, under `<stage>-evidence/`.

## 2026-11-24: Stage 4, other entities (`2eddbef`)

- **Works:** `03` view lists parsed per schema (`src/net/views.ts`, layouts generated from mxo-hd's object
  definitions): creations, deletes, player/NPC state. Entity store with adaptive interpolation
  (`src/game/entities.ts`), placeholder markers and nameplates, walking on the `.nav` mesh with wall sliding and
  gravity (`src/world/nav.ts`), NPCs from the disposable server (`MXO_MOBS=world MXO_AGGRO=0`).
- **Evidence:** `docs/STAGE4.md`. View parsing had 0 errors over 729 lists. All 1,493 Slums nav files decode, and the
  floor matched the server's `?sector` at 11/11 points. The `?e2e=relog` run passed 3× with the new view and nav
  checks. 47 tests pass. Screenshots are in `stage4-evidence/`.
- **Open:** indoor nav; state updates for doors and other objects; nameplate occlusion; the third-person camera
  passing through walls. Avatars replace the markers once Stage 3 lands.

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
