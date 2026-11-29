# Progress log

One entry per milestone: stage, what works, evidence, what's open. Newest first. Evidence with game textures
(screenshots) lives outside the repo, in the session notes folder, under `<stage>-evidence/`.

## 2026-11-26: Performance, round 3 (docs/PERF.md): select → controllable 9.9x warm

- **Results, paired medians against the baseline:**
  - select → controllable: warm 6.9 s → 0.69 s (9.9x), cold 12.9 s → 2.5 s;
  - world opened → near ring shown, warm: 2.1 s → 0.12 s;
  - running: hitches 41–76 → 0–2.8 per minute, CPU per frame p95 17.1 → 9.1 ms.
- **Changes:**
  - the proxy caches the dev character-select looks (`/dev/rsi`), and the page fetches them during auth;
  - the near ring is one OPFS file, read in one job;
  - the first nav loads alongside the world;
  - GPU render bundles for the world's scene and shadow passes (`&rb=0` to compare);
  - the HUD's tints are made off the main thread at character select;
  - `uiScale()` is cached.
- **Checks:** `?e2e=base`, `fight` and `create` pass. `world` fails on music as on the baseline. An intermittent garbled
  hyper-jump echo (an own-view "guessed" read) is listed as open. tsc and 531 unit tests are clean.

## 2026-11-25: Performance, round 2 (docs/PERF.md, paired runs)

- **Method:** the machine was under load from other agents, so the baseline and the optimised build alternate run by
  run (`tools/perf-run.mjs --url`, one preview per build).
- **Results, paired medians:**
  - login → controllable: cold 14.6 s → 5.2 s, warm 8.5 s → 2.6 s;
  - select → controllable, warm: 7.8 s → 1.26 s (6.2x);
  - running: hitches over 50 ms 52–92 → 0–1.9 per minute, frame p99 67 → 17–25 ms.
- **Changes:**
  - the HUD's decoded layouts and art are kept per install;
  - build target ES2022 (no class-field helper calls);
  - HUD flip-books write only on a frame change;
  - an urgent lane in the worker queue for the spawn's sectors and textures;
  - one buffer per character model, so shadow and motion passes draw a character in one call.
- **Reverted:** a worker-side interlock parse. Cloning the result cost as much as the parse.
- **Checks:** `?e2e=fight` passes; screenshots of the merged character buffers look right (kept outside the repo).
  tsc and the 529 unit tests are clean.

## 2026-11-25: Performance, round 1 (docs/PERF.md)

- **Harness:** `?e2e=perf` times login → first controllable frame by phase, then 30 s standing at Mara and a fixed
  10-leg run, with frame CPU / GPU, hitches, long animation frames, a sampling profile and memory.
  `tools/perf-run.mjs` runs it in headless Chrome with a throwaway profile (cold or warm) against a production build on
  `vite preview`; `tools/perf-table.mjs` makes the tables.
- **Results (medians, before → after):**
  - login → controllable: cold 12.3 s → 5.2 s, warm 6.1 s → 2.1 s;
  - select → controllable, warm: 5.5 s → 1.2 s;
  - running: hitches over 50 ms 11.3 → 0 per minute, longest frame 92 → 18.5 ms, CPU per frame p95 13.2 → 5.6 ms.
- **Changes:**
  - one worker pool per install, opened at install time;
  - the world opened during the spawn wait, and combat and nav overlapped with streaming;
  - `ready()` blocks only on the sectors around the spawn;
  - near textures before far silhouettes;
  - parallel prefetch in the sector builds, and 512 KB block reads on the install route;
  - OPFS writes after the reply;
  - no per-frame layout reads or audio-listener writes;
  - characters culled and not re-uploaded when unchanged;
  - nearby HUD rows reused, where they were leaking bitmap-text canvases;
  - doors and booths re-planned at 10 Hz.
- **Bounds and next:** in docs/PERF.md. 10x isn't reached on load: about 1 s of the warm load is the dev harness's
  `/dev/rsi` query, and the rest is server handshake, OPFS reads and HUD build. Frame time sits at vsync on this rig
  both before and after.
- **Checks:** `?e2e=base` and `?e2e=fight` pass. `?e2e=world` fails only on music, as on the baseline, because the
  headless page has no audio gesture. tsc and the 529 unit tests are clean.

## 2026-11-25: SERVER-PROPOSALS 9 closed: the first-cast delay was the browser

- **Timing evidence:** the proxy records when each cast request (`80 b9`) arrives from the browser and when it leaves
  over UDP (`/dev/rpctrace`), and when each server cast bar (`80 ac`) is picked up and sent on (`/dev/castbartrace`).
  `?e2e=throws` reports these per cast as `run.timing`, with the server's `[ABILITY]` log line and the page's own
  arrival times.
- **Result:** in the late 454 run, the proxy forwarded the cast at 0 ms and the server's cast bar was on the browser's
  socket at 18 ms. The page handled it only at 1,287 ms, because one `src/vfs.ts` fetch continuation blocked the main
  thread for 1,224 ms. It's intermittent (3 of 4 runs had no stall). #9 is closed, and the stall is a client gap in
  `docs/COMBAT.md`.

## 2026-11-25: mxo-hd PR 1207 (hds `b96af1017`): proposals 8 and 9

- **Server build:** re-vendored to `b96af1017`, PR 1207's head on `f25fb69f9`, archived without patches. The local
  origin/master has PR 1206 but not 1207's merge yet. PR 1206 changes no server code, so this build is
  server-equivalent to the merge.
- **#8 confirmed fixed:** `?e2e=throws` read 0 closing view ids, with 0 view errors on both sides. The tolerant read
  stays for older servers, and the count is now in `EntityStore.stats.closings`, reported by the e2e.
- **#9 partly fixed:** a second Deadly Shot cast lands and sends its record at 2.1 s. The first cast of an e2e run still
  came at 7.98 s, because the server started that cast late: its cast start (`80 ac`) came only 22 ms before the
  landing. Details are in SERVER-PROPOSALS 9.
- **Checks:** `?e2e=throws` passes for all four abilities; tsc, unit tests and the build are clean.

## 2026-11-25: Ranged contest for Hindering Shot and Deadly Shot (hds `f25fb69f9`, PR 1205)

- **Server build:** re-vendored to mxo-hd origin/master `f25fb69f9`, archived without patches (it includes PRs 1201–1205).
- **Client:** `src/net/ability-message.ts` reads the caster's contest notice (`rangedContestNotice`) and a player
  target's 81 67 hit / deflect lines (0x7a0002d6 / 0x7a000218, `rangedOutcome`); unit tests cover both.
- **`?e2e=throws`:** reads each 130 / 454 cast's outcome. On a deflect it casts again at the same target when the
  cooldown ends, as the items e2e does for Logic Barrage, and checks that the deflected cast still sent its motion
  record. All three runs pass. In one, Deadly Shot was deflected (57 vs 64) with its record still sent, and the recast
  hit and killed the target.
- **Open:** the deflect can't be forced outside the QA fixture, so the e2e relies on the roll (about 1 in 4).

## 2026-11-25: Opener retaliation hold, Suplex, PlayThrow special motions (`e14de84`, hds `2dbcea49b` + PR 1203)

- **Opener e2e on PR 1203:** the opener round now plays in full before NPCs fight back, and a recast during the round
  is refused with 23, never 21. The server holds retaliation for move length + about 0.7 s: 3.6 s for 286 Twist Throw,
  5.6 s for 387 Running Bulldog and 4.9 s for 287 Suplex (19597). Suplex was added to `?e2e=opener`; the e2e raises
  the character to level 15 with `?addexp` for its memory. The fixed wait and the per-opener `?health` are gone.
  Disengaging between openers stays, since the retaliation still comes after the round.
- **PlayThrow special motions (PR 1200):** the record (a targeted animation block in Aggro stance with its action byte)
  is decoded as its own event instead of a gunshot (`src/net/combat.ts`, all 20 built-in actions named). It plays
  `Aggro_<action>` on the caster, with the `fx knife_throw` effect or a muzzle flash at each `Weapon_Fire` key.
  `tools/probe-throws.ts` finds 19 of the 20 clips in the install; 0x5b Suppression Fire has none. New `?e2e=throws`
  passes for 279, 280, 130 and 454. The observer gets the matching record, but has no avatars to play it on.
- **Fixes:** the view parser reads past the closing `00 00` that the server's cast-time animation leaves in a list
  (4 view errors before). e2e runs stop after 20 s, and the disengage tries sideways. The proxy has a new
  `/dev/debuglog` route for the server's `DebugLog.txt`.
- **Evidence:** `docs/COMBAT.md`; `throws-evidence/` (JSON and text). Opener, throws, fight, relog and items pass.
  526 tests pass, and tsc, build and proxy build are clean.
- **Open:** with the browser pane hidden, throttled timers once made 387's travel check fail; it passed on the rerun.
  Deadly Shot's record sometimes comes late (2.9–6.9 s). New proposals are in `docs/COMBAT.md`: drop the trailing
  `00 00` in `sendPlayerAnimation`, and look at the Deadly Shot delay.

## 2026-11-25: Follow-ups on newer mxo-hd builds (`d4454de`, hds `36db113aa`)

- **Fixes:**
  - **Elevator floor-step race:** arrival is now handled the same whichever message comes first. `?e2e=travel`
    passed 4×.
  - **Items ranged flake:** a deflected cast now casts again; the 126-unit distance was a red herring. Passed 4×.
  - **Teleport facing:** we now take the server's yaw.
  - **Compass:** the in-game compass already rotated; the screenshot compositor now draws rotated elements rotated.
  - **Mission e2e:** it now rides generated elevator sites, leaves an area by the server's rule and waits on server
    events. Courier passed 4× on fresh servers.
- **New client side for server PRs:**
  - **1184, vendors:** vendor NPCs are read from the `.sidgo` files (116 found, all 15 merchants), drawn, targetable,
    and E opens them.
  - **1188:** `/e`, `/em` and `/emote` are sent as type 0x20 lines.
  - **1189, per-row corpse loot:** a non-stock route; Take All stays the default.
  - **1193, ignore refusal:** shows our own wording, and un-ignore goes through the Buddy List.
  - **1194, sneak openers:** plays the named move, releases both fighters to the server's re-sent pose, and lands the
    caster's root-motion travel on nav. New `?e2e=opener`: 286 Twist Throw and 387 Running Bulldog pass.
- **New 3D character preview** in the Status and Inventory windows.
- **Verified on these builds:**
  - On `a70a7ff96`: `world`, `relog`, `fight`, `social`, `travel` and `items` pass, and the live ignore check passes.
  - On `36db113aa`: `mission`, `opener`, `fight`, `relog` and `items` pass.
  - 519 tests pass.
- **Open:**
  - The NPC still fights back during an opener (COMBAT.md server proposal 4).
  - 385 Diving Frankensteiner needs a level-46 prerequisite, so it wasn't cast live.

## 2026-11-25: Stage 8, gameplay systems (`a07d31a`), and the final integrated sweep

- **Lanes:** each lane's details are in its stage doc.
  - **A, items** (`docs/STAGE8-ITEMS.md`): inventory and equipment with live RSI, item use through the cast path,
    stacks, loot, storage, Loadout, Archive and Upgrade, ranged casts, attributes.
  - **B, missions** (`STAGE8-MISSIONS.md`): contacts, the mission windows, dialogue, the objectives tracker, mission
    objects, rewards.
  - **C, social** (`STAGE8-SOCIAL.md`): vendors, money, trade, compile, team, crew and faction, every chat channel
    and slash command, emotes.
  - **D, world** (`STAGE8-WORLD.md`): jump, Hyper Jump, Hyper Speed, run lock, the extra hotbars, district music,
    sun, moon and stars, props, ground detail, female character creation.
  - There is one `.uia` module registry for every lane.
- **Final sweep on master `a07d31a` with hds `ad8aa10bd`:** all 10 e2e modes pass. The runs are in the notes folder
  under `final-sweep/`.

  | Mode | Result |
  |---|---|
  | `relog`, `fight`, `jackout`, `pad` | Pass |
  | `mission` | Pass: Courier, 4,040 XP |
  | `social`, `world`, `create` | Pass |
  | `travel` | Passed on a rerun |
  | `items` | Passed on a rerun |

  476 tests pass, and tsc and the build are green.
- **Two intermittent failures** behind those reruns:
  - **`travel`:** one elevator ride moved 800 units instead of 400. The own-view position and the arrival ding can
    arrive in either order, and the floor step is applied twice when the position comes first. This is a client bug.
  - **`items`:** the ranged-cast target was a very close NPC (126 units) and didn't die within the wait. This is
    probably a test-setup flake.

  Both are being followed up.

## 2026-11-25: Jack-out release confirmed with mxo-hd `93bd36ca4`

- mxo-hd `93bd36ca4` includes PR 1166 (release on `80 fe 00`). It was built from a `git archive` copy in
  `.local/src-93bd36ca4`, with no mxo-hd checkout touched, and vendored into `.local/hds` and `.local/headless`. The
  previous build is kept as `.local/*-pre93bd`.
- **Result:** `?e2e=jackout` passes. Select after the jack-out succeeds in 86 ms with 0 retries, against 32.3 s and 16
  retries before. Countdown, select and re-entry Δ 0 are unchanged.
- The client keeps its select retry for reloads and crashes; plain socket closes still wait the server's 30 s.
- **Running against this build:** pass `--repo <abs path to .local/src-93bd36ca4>` so the throwaway schema matches the
  server.

## 2026-11-25: Final integrated sweep on master (`bd864f9`)

- **Fixes merged:** a world-generation guard (`2c590b4`). The server's late views between `81 07` and `06`, and loads
  that finish after an unload, are now dropped instead of adopted by the next world. Character select now retries
  through the server's 30 s hold. The leak check now compares asset memory, since render targets are resized by
  dynamic resolution.
- **Every e2e mode passes on integrated master,** against fresh disposable servers, run by the coordinator:

  | Mode | What it checked |
  |---|---|
  | `relog` | 33/33 relayed moves; relog Δ 0; the indoor route with 0 blocked legs |
  | `fight` | melee and gun kills; 90/90 clips; damage = server |
  | `travel` | 5 hardline trips at the spot (Δ 0); respawn; elevator; leak check passes, with asset memory 0.01 MiB after every unload |
  | `jackout` | 30 s countdown; select with avatars; re-entry Δ 0 |
  | `pad` | a full session on the scripted gamepad |

  The session agent ran `create` on its branch.
- **Tests:** 338 unit tests, tsc and the build are green.
- **Open:** listed per stage below and in each stage doc. Server-side items are in `docs/SERVER-PROPOSALS.md`:
  #1, #3, #5 and #6 are open; #7 is fixed in mxo-hd PR 1162; #2 is assigned.

## 2026-11-25: Stage 7, the session lifecycle (`d2ec99e`)

- **Works** (in `play.html`, against the disposable server, no page reload):
  - **World changes** go through `src/game/session.ts`: 81 07 → 81 08 → the transport reset → [81 09] 06 → 05 → spawn.
    - Each one tears the old world down and loads the next with the same `loadInto`.
    - With no world loaded, GPU memory is identical after every change (5 of 5: 242.23 MiB, 73 buffers, 39 textures).
  - **Hardline travel** from a drawn booth (E → menu → destination map) between the Slums, Downtown and
    International. The `.hdl` networks are read from the install, 149 hardlines with names.
  - **Respawn** through the Loading Area and its hardline picker (6d, 80 ff).
  - **Elevators:** floors from the world's `cooked_cod`, matching the server's region at 17,750 of 17,750 panels;
    81 3f / 81 40 / ding.
  - **Jack-out** with the 30 s countdown, then back to character select, and logout.
  - **Character select** draws the characters as avatars; **character creation** goes through margin 0a / 0c.
  - **The flaky indoor leg** is fixed (nav `exitEdge`: 48/48 offline runs stopped short, now 0/144).
- **Evidence** (`docs/SESSION.md`): `?e2e=travel`, `jackout`, `create`, `relog` and `fight` pass on a fresh DB.
  Screenshots are in `session-evidence/`.
- **Fixed on the way:**
  - leaks: the sky's buffers, the combat FX renderer, character textures and material uniform buffers;
  - `AnimationPlayer.update(0)` after a cut turned the weights NaN, so characters vanished.
- **Open:**
  - The server holds a character for 30 s after a proper jack-out, as after closing the socket (31.5 s against
    30.8 s): server proposal in `docs/SESSION.md`.
  - Creation offers male defaults only.
  - Select looks for characters this browser hasn't seen need the dev endpoint or a server change.

## 2026-11-25: Stage 7 input and platform (`fe2979b`), and the flaky indoor leg fix (`46bd9ec`)

- **Works:**
  - **Action layer (`src/input/*`):**
    - Named actions use the client's own labels and action numbers, read from the install's key-binding layouts and
      string table.
    - All input goes through it: movement, camera, combat (via an `input` option) and the HUD's keys.
  - **Presets:** two of them. "FPS (web default)" is today's keys and the current default. "MxO Default" is the
    original scheme: A/D turn, Q/E strafe, double-click to use.
  - **Key-binding window (F9 or Options):** the client's pages and Primary/Secondary/Gamepad columns, conflict and
    reset prompts in the client's wording, saved per browser.
  - **Gamepad:**
    - Sticks move and look, LB/RB target, X engages, Y fires.
    - The d-pad covers tactics and withdraw; trigger chords use the ability bar.
    - A focus ring navigates the HUD.
    - Dead zone, sensitivity and response curve are in the settings.
  - **Touch:** virtual stick and buttons. On phones the defaults are the Classic preset and HUD scale 0.5.
  - **Fallbacks:**
    - Without WebGPU there is a clear message.
    - `?bc=0` forces the WASM texture decode, and the world and characters still draw correctly.
    - The `webkitdirectory` fallback read 119,359 records from the real install.
  - **Bink:** the five Bink files are only the startup logo reels. They are replaced by a skippable title card over
    one of the client's own cinematic stills.
  - **Indoor leg:** the flaky indoor e2e leg is fixed. `exitEdge` was picking a nearly collinear wall piece's line
    extension. It stopped short in 48 of 48 offline runs before the fix and 0 of 144 after.
- **Evidence:** `docs/INPUT.md`. `?e2e=pad` passed on a fresh database using a scripted Gamepad API shim, because no
  physical controller was available: walk, target, fight to a kill, the HUD focus ring and a door, with zero keyboard
  or mouse input. 313 tests pass. Screenshots are in `input-evidence/`.
- **Open:**
  - Pad-only sessions don't unlock WebAudio.
  - Only the standard gamepad layout is supported.
  - The client's Jump, Run Lock and extra hotbars aren't bound yet.
  - The client's default key table is compiled into client.dll and wasn't found.
  - The Options window needs an `addOptionsSection` hook so the key-binding panel can sit inside it.

## 2026-11-25: Stage 7 UI polish (`b259d11`)

- **Works:**
  - **Fonts:** all 13 `.ffa` bitmap fonts decode, and HUD text draws from their glyphs on a canvas sized to device
    pixels, so it stays crisp at any DPR and HUD scale.
  - **Anchoring:** windows anchor using the client's own `SnapTo_TopLeft` / `SnapTo_BottomRight` layout fields
    (names from client.dll, checked against all 7,138 widgets). They hold at 16:9, 21:9, 1366×768 and 4K.
  - **Options window:** HUD scale is the single `--mxo-ui-scale`. The options window (O) hosts the graphics
    settings. Window positions are saved per browser, with reset buttons.
  - **Bound widgets:** experience pips and bar, target chevrons (`NPCRank`), the second hotbar row, the buddy list,
    a lag meter (`81 4d`), the retail chat layout with streams, and layout scrollbars.
  - **Animation:** widget animation frames are drawn.
  - **Art cache:** UI art is cached locally, so loading drops from 1.1–1.6 s to 0.09–0.16 s. `hud.html` previews the
    HUD offline.
- **Evidence:** `docs/UIA.md`; `?e2e` passed live; 284 tests pass on master; 16 screenshots are in
  `polishui-evidence/`.
- **Open:**
  - Target vulnerabilities (the server sends no data for them).
  - The server stores no hotbar layout.
  - Particle FX widgets aren't drawn.
  - Text inputs use the system font.
  - Italic markup is drawn upright.

## 2026-11-24: Stage 6, playable combat (`21782bc`)

- **Works:**
  - `mountCombat(...)` (`src/combat/mount.ts`) adds interlock combat to `play.html`, on the real avatars, with
    interlock placement and facing.
  - Hit times come from the hit and block markers in each clip's `.ana` file.
  - FX are drawn through the drawable hook and match the HDR, motion and MSAA targets. Sound plays through WebAudio.
  - Combat HUD panels: combat log, round and tactic, action bar, a buff bar from `80 bc` at the client's own rect,
    and damage numbers.
  - Input: Tab or click to target, G engage, T tactics, Q withdraw, R fire, X stand down, and the ability bar.
  - Gunfights (Free Fire weapon picked by the client), NPC and player death poses, withdraw.
  - The proxy's bare `null` frames were ASP.NET keepalive Pongs. The keepalive is now off, and the client drops
    anything that isn't a proxy message.
- **Evidence:** `docs/COMBAT.md`; 268 tests pass.

  | `?e2e=fight` run | Melee | Gunfight | Clips played | Damage shown = server | Decode failures |
  |---|---|---|---|---|---|
  | Medium | Crusader died after 13 rounds | Blood Noble died, 2 shots of 8 | 181/181 | 10/10 | 0 |
  | Classic | Gray Kunoichi died after 4 rounds | Sati died to the first shot | 34/34 | 5/5 | 0 |

  Screenshots are in `combat-evidence/`.
- **Open:**
  - Respawn sends you to the Loading Area, a world change `play.html` can't follow yet.
  - Camera moves and time dilation from the moves.
  - Footstep surfaces, per-weapon gun FX, and deciding whether an item is a gun from its name.
  - In the combat agent's relog e2e, one indoor walk leg stopped about 20 units short, with combat on or off.
  - Server proposals 5 and 6.

## 2026-11-24: Indoor nav and doors (`233c597`)

- **Works:**
  - **Interior nav:** `.sidi` placements and `.iprf` INAV are placed in the sector frame, so walking and collision
    work indoors and across the boundary between exterior and interior.
  - **The e2e route** goes from the spawn into Slums sector 915's building, through two doors, then up the stairs to
    the ninth storey (floor 400 → 3200).
  - **Doors:** creations and state are parsed per class schema. A closed door blocks walking until the server opens
    it. **E** sends the use RPC (`80 c8 <mxoId> 03 00`), and the server answers in 106–114 ms. The door plays its
    opening clip and goes open → closing → closed. Doors draw with motion vectors and shadows.
  - **Offline walk mode:** `play.html?walk=slums&at=x,y,z`.
- **Evidence:** `docs/WORLDOBJ.md`. Indoor `?sector` checks matched region, polygon and floor at 10 of 10 points,
  and the e2e nav samples at 8 of 8. Interior walls stop you within 134–159 units. `?e2e=relog` passes, including
  under Remastered. 249 tests pass. Screenshots are in `worldobj-evidence/`.
- **Open:**
  - Elevators, hardline booths and other objects are parsed but not drawn or used.
  - The door gate radius is a heuristic.
  - Nav with interiors loads in 2.1–3.8 s for 49 sectors.

## 2026-11-24: Rendering quality, Classic and Remastered (`a64ebb5`)

- **Works:**
  - **Post chain** (`src/render/post/*`): HDR targets, TAAU with jittered projection, motion vectors (world, markers,
    and skinned characters from the previous bone palette) and history clamping, plus FXAA and MSAA. Also SSAO,
    bloom, a filmic tonemap, upscaling with CAS sharpening, and DPR-aware sizing with a 50–200% render scale, dynamic
    resolution and Hor+ FOV.
  - **Shadows:** cascaded sun shadows for the world, props and characters.
  - **Textures:** anisotropic filtering and sRGB-correct sampling.
  - **Presets:** Classic, low, medium, high, ultra and Remastered, with Stage 1's presets folded in. The settings
    panel saves per browser and can be embedded in the HUD's settings window. HUD scale is `--mxo-ui-scale`,
    independent of the 3D resolution.
- **Frame times** (RTX 3080 Ti, GPU timestamps; the card runs at low clocks, so totals vary 2–3× between runs):

  | Preset | 1080p GPU | 4K GPU |
  |---|---|---|
  | Classic | 0.6–1.3 ms | 0.6 ms |
  | Low | 1.3–1.4 ms | 1.5 ms |
  | Medium | 3.0–3.1 ms | 3.2 ms |
  | High | 3.9–4.5 ms | 3.6 ms |
  | Remastered | 5.1–5.8 ms | 5.8 ms |

- **iGPU budget:** an estimate, not measured (no iGPU on this machine). Scaled at 10–15× slower, Classic at 1080p
  and Low at 50% should hold 60 fps. Medium with dynamic resolution probably misses it, because TAA, bloom and
  tonemap run at output resolution. Recommend Classic or Low for iGPUs until measured; a cheaper Medium path is
  proposed in `docs/RENDER.md`.
- **Evidence:** `docs/RENDER.md`. `?e2e` passes with the post chain on (33/33 relayed moves, 33 avatars).
  Nameplate occlusion works under MSAA and TAA. 236 tests pass. Classic and Remastered comparisons are in
  `render-evidence/`.
- **Open:**
  - Measure on a real iGPU and build the cheaper Medium path.
  - SMAA isn't implemented.
  - Toggling MSAA needs a reload.
  - Animated props don't write motion vectors.
  - `chars.html` doesn't use the new rendering yet.

## 2026-11-24: `.uia` layouts, HUD drawn from the client's own UI (`1ea8118`)

- **Works:**
  - **Format:** `.uia` reverse-engineered (`src/formats/uia.ts`, `docs/UIA.md`). It has a 20-byte header, then
    widget records in depth-first order with child counts. Each record has an 800×600 position and size, text and
    tooltip string ids, text styles from `colormap.xml`, and image blocks with states, texture rects and animation
    frames.
  - **Coverage:** all 228 files decode to the last byte: 7,138 widgets, 15,127 image blocks and 25,128 animation
    frames. Every text and tooltip id resolves, and 84 of 85 UI textures decode; the missing one isn't in this
    install's index.
  - **HUD:** every Stage 5 panel now uses the original layout and art, with live data: vitals, target, ability and
    cast bars, chat, inventory, missions, team and crew, map, character, abilities, compass. The CSS HUD remains as a
    fallback (`?hud=css`).
- **Evidence:** `docs/UIA.md`; `?e2e` passes with the new HUD; 209 tests pass; 12 screenshots are in `uia-evidence/`.
  - Vitals show 500/500. The earlier "0 / 0" reading did not reproduce.
  - In the original windows: an ability load was accepted, a mission was accepted, a team invite was accepted from
    the chat window's own button, and a tell arrived.
- **Open:**
  - `.ffa` bitmap fonts: a system font stands in.
  - Window anchoring on large screens is guessed.
  - UI FX widgets aren't drawn.
  - Not bound to data yet: experience pips, buddy and channel lists, the second hotbar row.
  - Decoding the art takes 1.75 s on first load (a cache candidate).

## 2026-11-24: Stage 1, world completeness (`fe3cf6a`), and the seed fix (`580e28d`)

- **Works:**
  - **Streaming:** sectors stream from worker threads around the camera, with three exterior detail tiers, interiors
    near the camera and `.slod` far silhouettes. New content stays hidden until it's ready, and CPU copies are
    dropped after upload (JS heap 13–50 MiB).
  - **Render styles:** all 155 `.rsa` styles decode into one material description for the world and characters
    (`src/render/material.ts`): blend modes, culling, env maps, lightmaps.
  - **Interiors:** `.iprf` and `.sidi` read byte for byte; rooms are placed with lightmaps.
  - **Sky:** driven by the env name from RPC `06`.
  - **OPFS cache:** local only, keyed to the install.
  - **Presets:** low, medium, high and ultra.
- **Hitches, flying at 3× run speed with a cold cache:**

  | Run | Distance | Main-thread p99 / max | Frames over 33 ms |
  |---|---|---|---|
  | Slums | 269,000 units | 5.9 / 18 ms | 32 of 7,692 |
  | Downtown | 290,000 units | 3.8 / 8.7 ms | 0 |

  Full detail at the Slums spawn takes 2.2 s cold and 0.9 s warm. GPU time is about 0.5–2 ms per frame at the median
  across the presets.
- **Seed fix:**
  - The level-50 seed left the character unable to move from the spawn: the server rejected every move and the HUD
    showed DEAD.
  - The seed is now level 10 with exactly the level-10 experience (memory cap 40), with the template abilities copied
    unloaded so loads fit.
  - With that seed, `?e2e=relog` passes on master: Stage 1 streaming plus avatars, 33 of 33 relayed moves matched,
    30 of 30 avatars placed, 29 NPCs on the nav floor, relog distance 0.
- **Evidence:** `docs/STAGE1.md`; 200 tests pass; screenshots are in `stage1-evidence/`.
- **Open:**
  - Ground shadow decals, sun, moon and stars, bump and detail maps.
  - How the interior lightmap layers combine is a hypothesis.
  - Ultra's per-draw CPU cost (render bundles would help).
  - Why level 50 can't move was not traced in hds; we worked around it.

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
