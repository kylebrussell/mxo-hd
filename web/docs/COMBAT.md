# Combat in the browser client (play.html)

**Status (2026-11-24):** playable end to end against the disposable server. Close combat with animated interlock,
FX, sound, damage numbers, combat log, buff bar, round and tactic display; a gunfight with a gun from `?additem`;
NPC and own death poses. `play.html?e2e=fight` passes (below); `?e2e=relog` still passes.

Builds on Stage 6 (`docs/STAGE6.md`: interlock data, combat protocol, FX/audio formats, the controller), Stage 3
avatars (`docs/AVATARS.md`), Stage 4 entity views and the `.uia` HUD (`docs/UIA.md`).

| Piece | Code | Tests |
|---|---|---|
| One-call wiring | `src/combat/mount.ts` (`mountCombat`, `Placements`, `pickEntity`, `entityResolver`) | `tests/combat-mount.test.ts` |
| Exact hit times | `src/combat/clip-events.ts` (`ClipEventCache`, `withClipEvents`), `choreography.hitTiming` | same |
| Controller additions | `src/combat/controller.ts`: gunfire damage, decode-failure counting | same |
| Scripted fight | `src/combat/e2e.ts` (`fightE2e`), `play.ts` `?e2e=fight` | live only |
| FX drawable | `src/render/fx.ts` (pipelines follow the scene pass) | `tests/fx-render.test.ts` |
| HUD | `src/ui/combat.ts` (`CombatHud`, panels, skin) | — |
| Sound | `src/audio/combat-audio.ts` | — |
| Proxy fix | `proxy/ProxyHost.cs`, `proxy/BrowserSession.cs`, `src/net/client.ts` (`parseProxyMessage`) | `tests/combat-mount.test.ts` |
| Probe | `tools/probe-buffshud.ts` (BuffsHud.uia rect) | — |

## Using it

```ts
const combat = await mountCombat({ client, store, renderer, avatars, world, hud, canvas, container, selfId: SELF_MARKER,
  selfPosition: () => net.feet, log, decodeBC, onFight: (on) => { /* third person while interlocked */ } });
// each frame: placement override, then combat.frame(now, dt, cam.pos, forward)
combat.dispose();
```

`play.ts` has one contained block (`startCombat`, called after RPC 05 load-complete) plus three small hooks: the
placement override in `drawEntities`, `combat.frame` in `drawFrame`, and no walking while interlocked.
`window.mxoPlay.combat` and `window.mxoPlay.fight()` are there for checks.

**Controls:** click a character to target it (the screen centre while the pointer is locked); Tab cycles targets (HUD);
**G** engage (`40`; E is "use object"), **T** next tactic (`42`), **Q** withdraw (`44 01`), **R** fire (`3d 01`, `41`, `40 … 00 <slot>`),
**X** stand down (`3d 00`); **1–0** use the ability bar (HUD, `80 b9`). The same actions are buttons on the combat bar.

## How the pieces connect

- **Inputs.** Every self RPC goes to `controller.rpcRecord`. View lists: the entity store parses each 03 list once,
  with `world.parts = { 55: combatParts }` (the ILCombatHandler reader), and hands the parse to `world.parsed`
  listeners; `combatEventsFromView` turns those events into controller input. Small additive edit to
  `src/game/entities.ts` (`parts`, `parsed`); without them the combat view's round records would be parse errors.
- **Ids.** Avatar ids: view 2 (and any handle `0x…0002`) is the own body (`SELF_MARKER`, −2); every other view is its
  own id (`entityResolver`).
- **Animation.** `avatars.character(id).play(clip, { fade, startAt: lateMs, onEvent })`. Clip `.ana` events go back to
  `controller.clipEvent` (sounds/FX by name: `mc hit_mf` → `fx_handcombat_Hit_MF`, footsteps on Concrete).
- **Placement.** Round entries place each fighter at centre + offset, facing the other, over its approach time.
  `Placements` overrides the entity's own position while a fight lasts (the approach blends from where it stood), and
  blends back over 400 ms after the last clips (2.5 s after the fight's end). Dead fighters stay on their spot.
  While the own player is interlocked the camera goes third person and WASD doesn't move.
- **Hit times.** `MoveSource.prepare` loads the `.ana` events of the exchange's clips (through the `shared` group of
  animations.tbl). The damage then shows at the first `ability_invoke` key, else the first hit/block/shot marker on the
  track of whoever is hit (both tracks for moves without an outcome bit: opportunity attacks and specials), else at
  the defender's reaction clip. In the passing run: 7 of 8 damage-bearing exchanges by marker, 1 by reaction clip (a
  finishing grapple has no hit marker).
- **FX.** One `FxRenderer` drawable (`renderer.addDrawable`), anchored on the fighters' current (interlock) position.
  After the render-branch merge its pipelines follow the scene pass: HDR scene format, the motion target with write
  mask 0 when the pass has one, and `sampleCountFor(format)` (MSAA 4 on Classic). Checked with no WebGPU validation
  errors (`uncapturederror` hook) under Classic (MSAA 4), High, Medium (the e2e) and Remastered.
- **Sound.** `CombatAudio` (WebAudio): every effect's Sound keys at their start times, 3D at the owner's chest,
  listener on the camera. The context resumes on the first click/engage/fire.
- **HUD.** `CombatHud` panels go through `hud.addPanel` and follow the css → uia swap; `hud.skin` colours the log with
  the client's `Text_Chat_System_Combat_*` colormap entries.
  - combat log (framed, draggable), round/tactic display, action bar;
  - **buff bar at the client's own `BuffHud_List` rect**: `BuffsHud.uia` (rid 0x60000029) has one widget,
    `BuffHud_List` [List] at (252, 81) 320×109 in 800×600 design space (`tools/probe-buffshud.ts`). Records come from
    `80 bc` (kinds 0x15/0x19/0x1d shown, passives counted), with the ability's name and icon from the GOB;
  - floating damage numbers above the fighter's head at the hit time, red for the own player.

## Ranged

- `?additem 2565` (Redpill Special) arrives as `5e` in a bag slot. Like retail (ranged notes, tutorial capture), the
  client then picks it as the Free Fire weapon by itself: `3f <slot> 00 10 00 00 00`. Whether an item is a gun is
  decided from its GOB internal/display name (`pistol|rifle|smg|…|gun`), **I**: the client's own test isn't traced.
- **R** sends retail's batch `3d 01`, `41 <target>`, `40 <target> 00 <free fire slot>`. The server shoots about every
  fire interval until the target dies; shots arrive as own-view / NPC animation blocks (`action` events) and `81 68`
  log lines. The shooter plays the class's free-attack clip (`Aggro_FreeAttackWeaponPistol` …), with the muzzle flash on
  the shooter and the bullet impact on a hit.
- Gun damage shows when the `81 68` line arrives, on our last shot's target when we fired, else on us. The line names
  fighters, not handles, so that attribution is ours (I); the e2e compares amounts, not entities, for shots.

## Death and respawn

- NPC death (`IsDead` 1): after its last scheduled clip the NPC holds `Prone` / `ProneF` if a clip's
  `pronestate_end_faceup|facedown` event said it fell that way, else `Dead`. The passing run: the Crusader lies `Prone`
  (finishing move), the Blood Noble `Dead` (shot).
- Own death: the same pose on the own body (seen in an early run against an Agent: two rounds, 296 + 273).
- Respawn: `81 4c` heals the player and sends them to the Loading Area (`TeleportHandler.ProcessRespawnRequest`, a
  world change: `81 07` …, `06 la.metr`). play.html doesn't do world changes yet, so after a death the page has to log
  in again. The revive clip (`Prone-Stand_Resurrect` on `IsDead` 0) is wired but not seen live.

## E2E (`play.html?e2e=fight`)

Runs the normal `?e2e` first (nav, avatars, observer relay, DB save), then `fightE2e`:
1. `?weaken 12` (dev); load Awakened (2, level 10, slot 0) and Cheap Shot (198, level 1, slot 5): Cheap Shot's
   prerequisite is Awakened level 1 (`data/ability_catalog.json` `AbilityPrerequisite/ReqAbilityID` 0x80000800); loading
   it alone is refused ("Load the required owned prerequisite abilities…").
2. Close combat with the nearest NPC that isn't an Agent (Agents kill a level-10 character in two rounds), up to three
   tries if one doesn't accept; Power after two rounds and Cheap Shot from the bar; withdraw if our health drops below
   35%, or after 90 s.
3. `?additem 2565`, wait for the automatic `3f`, walk to 900 units from the next NPC, fire until it dies or 4 shots.
4. Wait for every fight and scheduled step to finish, then check:
   - every clip the entries, shots and death poses asked for played on an avatar (none missing, none without one);
     no unresolved moves or animation ids;
   - the damage numbers shown equal the server's: RPC 45 `damageToTarget`/`damageToPlayer` per round and `81 68`
     damage per shot, as multisets;
   - the NPC died, or a withdraw round (result 0x200) ended the fight;
   - at least one shot; no combat RPC decode failure and no 03 parse error.

Parameters: `&ability=`, `&slot=`, `&gun=` (0 skips the gunfight), `&weaken=`, plus the usual `&char=`, `&preset=`.
`&combat=0` runs play.html without combat (to tell our effects from others').

**Result** (2026-11-25 03:49–03:51 UTC, `preset=medium`; `combat-evidence/e2e-fight-pass-medium.txt`): pass.
- Base e2e: nav pass, 26/26 avatars, 0 view errors, observer relayed 41/41, DB save 0.003 from the client.
- Melee against E Pluribus Neo Crusader: 13 rounds, 13 entries planned, the NPC died on a finishing move.
- Gunfight against Blood Noble: 2 shots for 8 + 8, died.
- 181 / 181 clips played (0 missing); 10 / 10 damage numbers equal the server's; 0 decode failures in 117 combat
  RPCs; 300 effects triggered, 300 sounds started (90 wavs decoded, none failed).

**After merging master's world objects (233c597)**, on a fresh disposable DB
(`combat-evidence/e2e-after-worldobj-merge.txt`):
- `?e2e=fight&preset=classic` (MSAA 4): fight pass. Gray Kunoichi died in 4 rounds; the gunfight's first shot killed
  Sati; 34 / 34 clips; 5 / 5 damage numbers equal the server's; 0 decode failures.
- **Withdraw**, interactively: Q after the opening round; round 2 came back as `0x200` (withdraw), the fight ended,
  56 / 56 clips, damage matched, our placement was released.
- `?e2e=relog`: everything combat touches passes (nav, avatars 29/29 and 27/27 after the relog, observer relay
  33/33, relog distance 0, 0 view errors). The overall flag is false only because master's new indoor walk reports one
  blocked leg at (18619, 495, 3947) → (18629, 3930). The same leg blocks with `?combat=0` (combat not mounted) and for
  either character, so it isn't ours: reported to the world-objects side.

Evidence (notes folder `combat-evidence/`, not the repo): `01-fx-level-up-in-world-remastered.jpg`,
`02-interlock-round2-buffbar-damage-medium.jpg`, `03-gunfight-blood-noble-damage-8.jpg`,
`04-finishing-move-kunoichi-levelup-fx-classic-msaa.jpg`, `e2e-fight-pass-medium.txt`, `e2e-after-worldobj-merge.txt`,
plus the previous agent's FX viewer shots.

## Our own bugs fixed

- **The bare `null` WebSocket frame** (STAGE6 server proposal 2). Measured with a raw-frame probe against the proxy: the
  proxy never sends a text `null`. ASP.NET Core 8's `KeepAliveInterval` (15 s) sends an *unsolicited Pong* (opcode 10,
  empty), and Node 20's experimental WebSocket hands that to `message` listeners as `data === null` (0.1 s hello, then
  pongs at 15.1, 30.1, 45.1 s: the 15/30/47 s drops of the Stage 6 captures). Browsers ignore pongs. Fixed at the
  source: no protocol keepalive (`ProxyHost.cs`; the socket is local and the world pump keeps it busy), and
  `BrowserSession.SendAsync` never serialises a null. `ProxyClient` now parses with `parseProxyMessage`, which drops
  anything that isn't an object with a string `t` (counted in `client.dropped`).
- **AssetStore loose paths** (STAGE6 proposal 3): already fixed on master by Stage 1 (`read()` retries with
  `resource/` + path). Nothing to do.

## Gaps (client data + mxo-hd can't settle them; documented, not guessed)

- **Camera moves** (CAME) and **time dilation** (DLTM) from the moves: decoded, but play.html has no camera sink yet
  (optional in the brief). Bullet time isn't shown.
- **Hit timing** is our reading of the clips' markers; the client's own scheduling (625f6580) isn't traced
  (STAGE6 §6). Damage for exchanges without markers falls back to the reaction clip.
- **Footstep surfaces**: always Concrete (the ground-material → surface mapping isn't decoded).
- **Gun effects**: the generic muzzle flash and impact of each weapon class; the client picks them per item.
- **Which items are guns** for the Free Fire auto-pick: by name (I).
- **Interlock position vs the server**: the own body stands on its interlock spot while the client keeps sending its
  own position (WASD is off); afterwards it blends back. Whether retail moved the player's reported position is unknown.
- **NPC death pose block** (`01 0100 2b00 2500`) stays undecoded (STAGE6 §6); the pose comes from the clip events.
- **Respawn** goes through the Loading Area, which play.html doesn't support (above).
- **Withdraw** plays whatever exchange the server names; mxo-hd sends an ordinary tactic exchange, not a Withdraw
  move (proposal 1).
- **Bystanders** seeing someone else's interlock: untested (one client per fight).

## Server proposal

Not made; for mxo-hd to consider.

1. **Withdraw rounds should play a Withdraw move** (STAGE6 proposal 1, still open).
2. **A first shot that kills shouldn't be followed by a close-combat round.** Retail's fire batch is `3d 01`, `41`,
   `40 <target> 00 <slot>`. Twice (two runs, 22 and 45 damage) the first shot killed Sati (60 damage); the companion
   `40` that followed then started close combat with the dead NPC, and an RPC 45 round with damage to it came back. mxo-hd's
   `40` handler only skips close combat while `IsRangedFightWith(target)` holds, and the session had already stopped
   on the kill. Suggest also ignoring `40` (ForcedInterlock 0) for a dead target, or for a target the player just shot.
3. **`?weaken` doesn't push the NPC's new health** to clients (they see the old value until the fight's first update).
   Dev-only and harmless; noted because the e2e's health check is informational for that reason.
