# Progress log

One entry per milestone: stage, what works, evidence, what's open. Newest first. Evidence with game textures
(screenshots) lives outside the repo, in the session notes folder, under `<stage>-evidence/`.

## 2026-11-24: Stage 6 groundwork, combat data and protocol (`e4f6ed3`)

- **Works:**
  - **Interlock databases** (`src/formats/ilb.ts`): all 1,524 `.ilb` files parse, 52,133 moves in total. Move ids
    match all 7,435 rows of mxo-hd's combat animations.
  - **Animations:** all 2,516 animations the combat moves reference resolve and bind on the player body and on five
    NPC models.
  - **Combat protocol** (`src/net/combat.ts`): encoders and decoders, validated on two live fights on the disposable
    server (one to the kill, one withdrawal) with 0 decode failures and 0 unparsed view bytes.
  - **FX and sound** (`fxb.ts`, `sound.ts`): all 3,585 FX entries parse, every server effect id resolves, and every
    sound plays in WebAudio.
  - **Combat controller** (`src/combat/*`): positions the fighters and plays each round's clips. Replaying the
    captured fights gave 15 rounds with 0 missing moves.
  - **Ability loads** now succeed with the level-50 seed.
- **Evidence:** `docs/STAGE6.md`; 146 tests pass; capture logs are in `stage6-evidence/`.
- **Open:**
  - Wiring combat into `play.html`: avatars, HUD, FX drawing.
  - Exact hit times from the `.ana` events.
  - Some result fields are still unknown.
  - No death clip yet.
  - No gunfight captured.
  - The proxy sends an occasional `null` WebSocket frame.
  - Server proposal 3: withdraw moves.

## 2026-11-24: Avatars in the world, nameplate occlusion (`774bcd4`)

- **Works:**
  - Stage 3 characters replace Stage 4's markers for yourself (third person), remote players and NPCs, using the
    `RSIDescription` attribute. Players carry RSI bits; NPCs carry a 4-byte `.moa` rid.
  - Feet stand on server y − 95, the nav floor. The server position is at hip height: 94.85–94.94 measured on adult
    humanoids.
  - Idle, walk and run follow the interpolated speed; heading follows the server yaw.
  - Nameplates hide behind walls through a compute pass that reads the world depth.
  - Cost: 1.7 ms CPU per frame with 28 avatars; with 200 extra, animating less often by distance cuts animation cost
    by about 65%.
- **Evidence:** `docs/AVATARS.md`. The extended `?e2e=relog` run passes, and 31 of 31 entities with an RSI got an
  avatar. 100 tests pass. Screenshots are in `avatars-evidence/`.
- **Open:**
  - Combat and emote clips: Stage 6 drives them through `avatars.character(id).play(name)`.
  - Pose sampling runs on the CPU, so large crowds would need a worker.
  - Occlusion tests a single point per nameplate.

## 2026-11-24: Stage 5, UI/HUD (`19dcd87`)

- **Works:**
  - The proxy forwards the margin character data blocks to the browser; `src/net/margin.ts` decodes them.
  - The HUD (`src/ui/*`) runs on live server traffic:
    - chat (area, tell, team, `?commands`, client string ids resolved from the install);
    - vitals, death and respawn;
    - target window with live NPC health;
    - ability bar and list, with names and icons from the install, casting and cooldowns;
    - inventory (`?additem`, slot moves kept over a relog);
    - missions from Zion (list, briefing, accept, objective);
    - team invite and accept, district map position, character panel.
- **Evidence:** `docs/STAGE5.md`; 91 tests pass across master; the `?e2e` run passes; screenshots are in `stage5-evidence/`.
- **Open:**
  - `.uia` layouts aren't decoded, so the HUD uses its own CSS.
  - The Python modules hold game rules, not UI.
  - Buff bar and combat log (`80 bc` records); item use through the cast path; crew invites.
  - Following the respawn hand-off to the Loading Area; caching the game-object database tables.

## 2026-11-24: Stage 3, characters (`07452e5`)

- **Works:**
  - Parsers cover the whole install byte for byte: `.ska` 318, `.mga` 2,989, `.moa` 4,281, `.ana` 8,400, `.tbl` 22,
    and 1,314 `library.rsia` records.
  - The RSI bit layout from `library.rsia` matches hds's packing.
  - GPU skinning, retargeting to the shared skeleton, cross-fades, idle/walk/run chosen from speed, one-shot clips.
  - All 3,447 NPC models and all 1,317 player looks tested assemble; 103 characters draw in 3.6 ms per frame.
    The `chars.html` viewer shows them.
- **Evidence:** `docs/STAGE3.md` (formats, coverage, API); screenshots are in `stage3-evidence/`.
- **Open:**
  - `.rsa` materials are approximated; skin tone and tattoo aren't applied; faces and fingers don't animate.
  - Some outfit gaps; LOD 0 only.
  - Wiring into the world is in progress on the `avatars` branch.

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
