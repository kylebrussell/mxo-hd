# Stage 8, lane D: the world (movement, music, sky, ground detail, props, character creation)

Branch `s8world`. Server: mxo-hd `ad8aa10bd` (`.local/src-ad8aa10bd`), disposable dev server (label `web7`).
Evidence (screenshots, the e2e result) is in the notes folder `s8world-evidence/`, not in the repo.

## What works

| Area | Where | Live evidence |
|---|---|---|
| Jump, Hyper Jump | `src/input/movement.ts`, `src/input/world-moves.ts` | `?e2e=world`: both accepted (80 c3 echo in 10-19 ms), landed on nav, saved position = landing |
| Run Lock, Hyper Speed | same | run lock 455 → 1627 units/s; Hyper Speed MovementScale 0.45 from the server (run 1600 → 2320) |
| Extra hot bars | `src/input/actions.ts`, `src/input/hud-actions.ts`, `UiaHotbar` in `src/ui/uia/hud.ts` | unit tests; Bar 1-10, next / previous, row-2 slots |
| Ambient music | `src/audio/*`, `src/formats/music-mfb.ts`, `dmsegment.ts`, `metr-props.ts` | RichlandAM in Mara (DRic), DowntownAM after the hardline trip (DDtn); night → RichlandPM; in `?e2e=fight` Combat, then back through the score's exit segment (`Combat -> RichlandAM (transition ShriekExit2.sgt)`) |
| Sky: sun, moon, stars | `src/world/sky.ts`, `sky-bodies.ts`, `game-clock.ts` | `world-03-sky-sun-08h.jpg`, `-12h`, `world-03-sky-moon-00h.jpg` |
| Ground detail | `src/render/material.ts`, `src/world/sector-build.ts` (commit c6b75e6) | `surface-decal-bench-*-on/off.jpg`, `surface-bumpenv-floor-classic-on/off.jpg` |
| Props | `src/world/props.ts` | 53 props drawn within 4000 of the Mara spawn (filing cabinets, dressers, computers, desks) |
| Female creation | `src/game/create-panel.ts`, `creation-data.ts`, `appearance.ts` (commit 2e0b68f) | `Fem757523`: self-view RSI = the server's row, `female small_female` avatar drawn |

### `?e2e=world` (src/world/world8-e2e.ts)

Passes on ad8aa10bd, before and after merging master 55623aa (`e2e-world-ad8aa10bd-after-merge.json`):

1. Creates a female character (athletic body, the install's defaults for the rest) and enters the world with her. The
   server's `rsivalues` row packs to the self-view RSI, and her avatar is the female model. The body diff (sent 1,
   stored 2) is the server's known body mapping (`knownServerMapping`, see AVATARS / the create panel).
2. Props drawn near the spawn: 53.
3. Music plays for the sector's group: `DRic` → theme `RichlandAM`, first segment `GrillD1.sgt`, RMS 0.028, no decode
   failures.
4. A running jump: 460 units, peak 187, 1.235 s, the server's delta (JumpFlags 4, JumpDestination = ours,
   JumpEndTime), the 80 c3 echo in 10 ms, `?sector` Nav matches our polygon, the saved position is the landing (0.01).
5. A Hyper Jump (Hyper-Jump 11 loaded): 8000 units, peak 10300, 10 s, echo 19 ms, the server's delta says IS 100 → 80,
   landed on nav, saved position = landing (0.04).
6. Run lock: 1 s forward 455 units without it, 1627 with it.
7. Sky views at 08:00, 12:00 and midnight (camera on the sun / moon).
8. Hardline trip Mara → South Vauxton: the music stops with the old world and starts `DowntownAM` (`DDtn`).

The e2e turns to the most open heading before each move (`faceOpen`): the Mara spawn faces a kerb, which a walk can't
climb (step-up 60) but a jump clears.

Hyper Speed is not in the e2e pass criteria: a freshly created character does not own ability 12. Checked live with
WebScout (template abilities): cast 12 → own-view MovementScale 0.45 → ground speed × 1.45.

## Movement (docs/HYPERJUMP-RESOURCE-RECORDS.md, AbilityHandler.ProcessJump)

- **Records.** Start `80 c2` (41 bytes): f64 xyz of the landing (floor + 95), u16 sector / region / polygon, f32 peak,
  u8 flag (0 jump, 1 Hyper Jump), u32 tick sample. Cancel `80 c4` (32 bytes) is encoded but not sent: the server
  treats one inside the flight as a redirect and ignores one after it. We send a normal position update on landing.
- **Retail numbers**, read from the mxo-hd community movement captures (every `80 c2` with the position sent before
  it): ordinary jumps use peak 187, flag 0, and land 424-480 ahead (on the spot when standing). Hyper Jumps use peak
  10300, flag 1, and land 6440-7964 away. Range 8000 is the native clamp maximum. CTRL+Space is the stock forward
  Hyper Jump (string 0400057c).
- **Timing** is the server's `JumpTravelEndTime`: 2√(2h/981) (at least 0.5 s), or horizontal / 800 for travelling
  Hyper Jumps. The arc is the server's `Route.PositionAt`: a line plus 4h·p(1−p).
- **Landing:** the line to the target is walked over the nav mesh in 200-unit legs, with step-up = the peak, so a jump
  never lands through a wall or a closed door. The ids are those of the landing polygon (server region numbering).
- **Server rules:** ordinary jumps take off at once. A Hyper Jump waits for the server's echo, which is withheld
  without the ability, in combat or below 20 IS. With no echo within 2 s it counts as refused. The client refuses on
  its own in combat or with IS it knows is under 20.
- **Positions:** none are sent in flight. The full-peak Hyper Jump's positional self view (the takeoff point) is not
  taken as a correction. Any other server position aborts the flight.
- **Hyper Speed / Hyper-Sprint:** own-view `MovementScale` (0.45 / 0.15, 0 when it ends) multiplies the ground speed by
  (1 + scale).
- **Run Lock** (action 15) inverts the run key, as the original's does.
- **Bindings** (FPS and MxO Default presets):

  | Action | Key | Pad |
  |---|---|---|
  | Jump (20) | Space (fly mode keeps Space for fly up) | RS |
  | Hyper Jump (95) | CTRL+Space | RT+Down |
  | Run Lock (15) | CapsLock | |
  | Bar 1-10 (70-79) | Alt+1..0 | |
  | Next / Previous Bar | Alt+→ / Alt+← | |
  | Row 2 slots | unbound (the original binds only one row) | |

- **Animations:** our own avatar plays the model's jump clip, the first of `Stand_JumpF` / `Stand_Jump*` / `*jump*`
  (`pickClip`). The Hyper Jump uses a `hyper jump` / `super jump` clip if the model has one.

## Music

- **Data** (`tools/probe-music.ts`, 7.6005 install, no problems):
  - `music.mfb`: 41 themes, 638 nodes, 77 music groups (indoor / combat / day / night theme each);
  - 679 `.sgt` DirectMusic segments: tempo, time signature, CC 11 curves, wave tracks;
  - 1,494 waves, all MP3-in-WAV. WebAudio decodes them; no software synth is needed. Only 3 segments carry MIDI
    notes, which the graph never uses.
  - Every Slums, Downtown and International sector's `.metr` Music Group equals the server's `sector_properties.csv`
    (1493 / 792 / 391).
- **Engine:** `src/audio/music.ts`, with the plan in `music-plan.ts`:
  - it walks the theme graph and starts each segment sample-accurately at the previous one's mtLength;
  - waves ring on past their segment;
  - per-pchannel gains follow the CC 11 curves;
  - theme changes wait for the next measure (the next beat into combat), or use the node's transition segment;
  - a byte-capped decode cache, with one combat entry decoded ahead.
- **Inputs** (`music-host.ts`): scene (character select, Loading Area, world); the sector's music group; indoors (nav
  region); night (the sky's EXTERIOR_LIGHTS or the sun below the horizon); combat (interlocked).
- **Volume and mute:** the options window (O). Saved per browser (`mxo.audio.music`).
- **Autoplay:** the context starts on the first key, click or tap.

## Sky

- The sun and moon are camera-facing billboards along the .tsec angles, sized `WR_SkyBox_Base_Sprite_Size` /
  `_Dist`. `rs_sun` is additive and `rs_moon` is alpha-blended. Stars use the sky dome at `SKYBOX_STARS_ALPHA`.
- The game clock (`WR_EnvDayLength` 3600, offset 0.33) follows the own view's sim time (`?clock=wall` for the wall
  clock, `?time=` to pin the hour).
- **Fixed this stage: the fog rim covered the whole sky.** `fog_geom.txb` is a ring from y 2540 (v 0) to 4755
  (v 0.97), closed by a flat disc at 2540. At the old common eye height (2450) the disc sat 90 units above the eye and
  filled the sky with opaque fog. The sky picture (the city panorama), the sun and the moon were never visible. The
  rim now has its own eye height (2560): opaque at the horizon, clear from ~30° up, as fog_texture's alpha says.
  Before / after: the day sky was flat fog-coloured; now the skyline panorama, clouds and sun show
  (`world-03-sky-sun-08h.jpg`).

## Props (lane B's hook)

`mxoPlay.props` (`WorldProps`, drawn via `renderer.addDrawable`):

- `onUse(goid | predicate, handler)`;
- `use(pos)`: the nearest registered prop's handler;
- `pick(pos)`: the nearest prop static, with its server id (mxoId, for `staticUseRecord`);
- `playClip(id, n)`;
- `drawnNear(pos)`.

Benches, couches and chairs are part of the building meshes (their statics are the invisible stance sites), so they
draw with the world.

## HUD notes

I added no new HUD windows, so master's `.uia` module registry (`src/ui/uia/modules.ts`) wasn't needed:

- the music row is added to the existing options window;
- the bars drive the existing ToolBar panes, through a small `hotbar` handle on the uia view (`UiaHotbar`) and the
  `Hud`.

## Gaps

- **HUD Inner Strength after a Hyper Jump:** the server's own-view delta says 80, but the HUD still shows 100 (its
  self state doesn't read IS from that delta). This belongs to the HUD / ability lane.
- **Other players' jumps** are not animated from their JumpDestination / JumpEndTime attributes; they are interpolated
  as before.
- **Hyper Jump click-aim** (`src/game/hyperjump-aim.ts`, `?e2e=hyperjumpaim`): activating Hyper-Jump (`11`) or Beta (`566`) from the hotbar or Abilities window enters aiming mode (`client.dll 0x6221f407` / `0x6209f960`), raycasting loaded nav polygons for outdoor surfaces (including rooftops) with green/red reticle + arc feedback, left-click launch (`80 c2`, `HyperJumpAimedPeakHeight = 1000`, `0x62220450`), and right-click / Escape cancel (`0x6221c3f0`). CTRL+Space continues to jump forward (`peak = 10300`).
- **Hyper Speed's effect** (EffectID 0x28000656) isn't shown; only the speed changes.
- **Native Super Jump range:** the range is the native 8000 maximum, not `clamp(900 + 100 s, 900, 8000)` from the
  character's Super Jump total, which the client doesn't know.
- **Walking jump reach (150)** is a guess: the captures have running and standing jumps only.
- **Game clock source:** sim time vs wall clock is unproven (medium-low). On a fresh dev server the sim time starts
  near 0, so it is ~08:00.
- **Stray tab:** another lane's tab (origin 127.0.0.1:5183) kept connecting to this lane's proxy port 5197 and holding
  WebRunner. My runs used new characters or WebScout.

## Server proposal

1. **Jump landing report.** The stock client sends `80 c4` near the landing after a full-peak Hyper Jump. The server's
   only answer for a `c4` inside the flight is a redirect. A landing report that arrives just before JumpEndTime would
   therefore be read as a redirect, so this client doesn't send one: it sends a position update after the end time.
   - **Proposal:** treat a `c4` within ~0.5 s of JumpEndTime at the accepted destination as a landing report (no
     reply).
   - **Evidence:** HYPERJUMP-RESOURCE-RECORDS.md, "Three have a later 80 c4 near the destination, after roughly the
     jump duration".
2. **IS in the HUD after a Hyper Jump.** Sending `InnerStrengthAvailable` in the usual vitals record after the debit
   (as `sendISCurrent` does for abilities) would let clients that read IS only from that record show it.
   - **Evidence:** the e2e's delta 80 against the HUD's 100.
