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

## Sneak openers (at rest, mxo-hd PR 1194)

An instant opener landed outside combat (abilities 152, 153, 286–289, 385–388: Spy Style, stealthed, from outside the
target's 50° view, within 6 m) is presented by the server's `SneakOpenerRound` as **one Close Combat round** in a combat
view of its own, and no fight:

1. create view (GOID 55) and init, then one round entry naming the ILDB "Sneak Attacks" move (19593 Twist Throw,
   19591 Running Bulldog, 19592 Diving Frankensteiner …; the forced-fail QA variant 19601–19616 "Failed Sneak v <style>").
   Opening 0: no approach and no transitions;
2. after the move + 0.7 s, the final record (both slots) and the view's delete;
3. each fighter's real pose again: `01 0c <yaw> <xyz>` (the player view, to observers), the own-view stance reset
   `28 <ctr> 40 <stance> 00 <ability> <xyz> <time>` (the fighter itself; position only, no yaw) and the NPC's
   `0e <STAND> <rotation> <xyz>`.

No combat mode, RPC 45 or interlock RPCs come with it.

| Piece | Code | Tests |
|---|---|---|
| Detection, travel moves, root-motion rotation | `src/combat/opener.ts` (`isOpenerEntry`, `OPENER_TRAVEL`, `rootTravel`) | `tests/combat-opener.test.ts` |
| Fight kind, release, travel | `src/combat/controller.ts` (`kind`, `endOpener`, the travel steps in `schedule`) | same |
| Clip root motion | `src/combat/clip-events.ts` (`rootMotion`, `MoveSource.clipRoot`) | same |
| HUD / checks / host hooks | `src/combat/mount.ts` (`openerStart` / `openerEnd`, `inOpener`, `moveSelf`), `play.ts` `landSelf` | — |
| E2E | `src/combat/opener-e2e.ts`, `play.html?e2e=opener` | live |
| Probe | `tools/probe-openers.ts` (the 27 moves' clips, durations and root motion) | — |
| Seed | `proxy/DevServer.cs` `SpyChain` | — |

**What the client does.**
- **Which kind.** A combat view now decides what it is at its **first entry**: if the entry names a "Sneak Attacks"
  move and has no opening transitions it is an opener, else a fight (`combatStart` comes then, not at the init). An
  init with no entry becomes a fight after 1.5 s (`firstEntryWaitMs`). A queued opener inside a fight is one of that
  fight's rounds, never a first entry.
- **The move.** The entry is planned like any round: both fighters placed at centre ∓ 70 facing each other, the
  move's AGGR clips on the caster and DEFE clips on the target. HUD `openerStart` (move id, name, planned clips), never
  `combatStart`: no third person, no fight state; walking is held only while the move plays (`CombatMount.inOpener`).
- **The end.** At the final record or delete, once the plan's last clip is done, the controller `release`s each live
  fighter: the placement blends (400 ms) onto the entity's own pose, which by then carries the server's resync (NPC
  `0e` update, player `01 0c`). For the own player the server re-sends position only; our heading stays the one we
  last sent, which is what observers get. A fighter the opener killed keeps its spot for the death pose.
- **Dive and running moves** (`OPENER_TRAVEL`: Running Bulldog, Diving Frankensteiner). Their caster clips carry
  long root motion (`Stand_Sneak_RunningBulldog_F563`: 563 forward over 4.9 s; `…DivingFranken_F400`: 400 over 2.03 s;
  `tools/probe-openers.ts`). Clips play in place (`bindClip` strips the travel linearly), so the caster's placement is
  moved linearly over the clip by the rotated root motion, which restores the travel exactly. At the clip's end the
  controller calls `arrive`; the host (`play.ts` `landSelf`) walks there over the nav mesh from the server position
  (walls stop it), lands on the floor and reports it as ordinary movement, 0.5 s before the server's stance reset —
  which then echoes that spot. Every other opener puts the fighters back where the server holds them (their short
  F50 / B90 root motions are not applied, as in fights).

**Retaliation is not the opener.** hds answers any landed hostile ability with `MobAggro.Retaliate`, whatever
`MXO_AGGRO` says: a gun NPC opens fire (a ranged session; the server refuses the next opener with 21
MustBeOutsideCombat while it lasts), a melee one chases into close combat. The e2e walks out of a gunman's range (or
withdraws) between openers, and keeps the test character up with `?health 30000`: a level-10 body dies of the return
fire in a few shots.

### E2E (`play.html?e2e=opener`)

Runs the normal `?e2e` first, then `openerE2e`: loads the Spy core (12 abilities) one root at a time, prerequisites
first, switches to Spy Style (`80 b9 1112`), then per opener (286 Twist Throw, then 387 Running Bulldog; `&openers=286`
picks):
1. loads its branch (unloading the other's: both together are 51 MB of memory, level 10 has 40);
2. walks 230 units behind the nearest sturdy non-Agent NPC (outside its view), faces it, `?health 30000`,
   `?stealth invis`, targets and casts; a refused cast tries the next NPC;
3. checks: the round named the expected move id and name; every planned clip played on its fighter; no `combatStart`,
   never `inFight`, no combat view left; after the end, the NPC is drawn at its own position facing the yaw of its
   `0e` update and we face the heading the observer has for us, both within 3°; for 387, our position is the root
   motion's end landed on the nav floor (floor + 95), the server's stance reset (flags 0x28) echoes it, the observer
   sees it, and we moved more than 200 units;
4. ends any retaliation, then the next opener (casting it is the "next opener can be cast" check).

The facing checks read the pose the frame loop would draw (`drawnPose` in play.ts) rather than the avatars' last
placement, which goes stale when the page runs in a background tab (no animation frames).

**Seed.** The test characters own the Spy chain (`proxy/DevServer.cs` `SpyChain`): the two openers' closures from hds
`data/ability_catalog.json`, at the training levels their dependants need (164 at 17, 284 at 20, 120 at 17, 175 at 19).
Loading one root at a time avoids the server's batch rule against archived parents trained above the character's level.
The template also puts Hyper Sprint (184) and Combat Insight (113) in archive slot 1, and the server never loads from
an ambiguous slot, so the seed moves chain rows out of shared slots.

**Result** (2026-11-25 17:12–17:14 UTC, after merging master 6fdfab4, `preset=medium`; `openers-evidence/opener-e2e.txt`):
pass, with the base e2e (nav, avatars, indoor, DB save 0, observer relay 33/33, 0 view errors, 0 decode failures).
- 286 on Gray Kunoichi: move 19593 Twist Throw, both clips played, released 3.6 s after the start; NPC drawn at its
  own spot facing its `0e` yaw (130.8°), we face the observer's yaw for us (310.8°). Its retaliation opened its own
  interlock (another combat view): withdrawn in 8 s.
- 387 on Lupine Scrapper: move 19591 Running Bulldog; 493 units from where we stood (−70 to the interlock spot, +563
  root motion) to 19032.8, 495, 4242.7 on the nav floor; the server's stance reset (0x28) and the observer both at that
  spot; facings within 0°. Its return fire (3 shots) ended by running out of range.
- Earlier runs on other targets: Twist Throw on E Pluribus Neo Crusader (return fire), Running Bulldog on Sati (the
  opener killed it: no resync, its death pose kept — why the e2e now prefers NPCs with 900+ health).

Kept green on the same branch (`openers-evidence/keep-green.txt`): `?e2e=fight` (8 rounds, Crusader died on a finishing
move, 103/103 clips, 10/10 damage numbers), `?e2e=relog` (distance 0, observer delete after 30.5 s) and `?e2e=items` (last
on its server), each pass; `npm test` 519/519, `tsc` and `npm run build` clean.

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
4. **An at-rest opener on a melee NPC becomes a fight at once.** `AbilityTargets` lands the opener (presenting its
   round), then `MobAggro.Retaliate` runs for any wounded NPC regardless of `MXO_AGGRO`: a melee NPC in reach opens close
   combat while the opener's round is still playing (seen live: Gray Kunoichi, a second combat view with its own opening
   round), a gun NPC starts a ranged session that refuses the next opener with 21 MustBeOutsideCombat. If "nothing
   enters combat" is meant for the presentation, consider retaliating after it (the move's duration + 0.7 s, when the
   pose is re-sent). The client handles either: the opener's view never becomes a fight.
