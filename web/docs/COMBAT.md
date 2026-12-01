# Combat in the browser client (play.html)

**Status (2026-11-25):** playable end to end against the disposable server; at-rest sneak openers (`?e2e=opener`) and
at-rest special motions (knife throws, Hindering Shot, Deadly Shot: `?e2e=throws`) on mxo-hd 2dbcea49b + PR 1203; the 130 / 454 ranged contest (PR 1205) on `f25fb69f9`. Close combat with animated interlock,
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
    `80 bc` records (locator types 0, modifiers, and 3, grants), with the ability's name and icon from the GOB. What
    shows follows client.dll's BuffsHud (`listedInBuffBar`): add-entry (0x6205e6a0) lists an ability once; a record
    whose flags byte (the u8 after `80 bc`) has the add-entry flag (`(byte & 6) == 6` for a modifier, `byte & 2` for a
    grant; retail sets it on the 0x56 / 0x46 equipment records) shows only while timed, under its item; any other record
    shows only if its ability isn't HideFromBuffedUI (0x62517a10) or AbilityClass 4 (0x625174e0) and is a buff or
    debuff (StatusCategory UBF0 / UDB0, row builder 0x6205e4d0). So sitting (class 4) and the loaded passives (no
    category) give no entry, while the retail 0x01 / 0x09 / 0x11 records of buff or debuff abilities (Death Effect 202,
    the control immunity timer 734 ...) now do. Without the GOB fields the bar falls back to kinds 0x15/0x19/0x1d.
    `?e2e=conditions` checks sitting (0 entries), the passives (0) and a Health Bolster pill (1);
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
| E2E | `src/combat/opener-e2e.ts`, `play.html?e2e=opener`; shared steps `src/combat/e2e-abilities.ts` (load, `?addexp`) | live |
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

**Retaliation comes after the round (mxo-hd PR 1203).** hds answers any landed hostile ability with
`MobAggro.Retaliate`, whatever `MXO_AGGRO` says: a gun NPC opens fire (a ranged session: the server refuses the next
opener with 21 MustBeOutsideCombat while it lasts), a melee one chases into close combat. Since PR 1203 an at-rest
opener holds that retaliation for the move's duration + 0.7 s (`SneakOpenerRound.Hold` / `RetaliationHold`), the
moment the round's final record and delete go out; the server logs `[SNEAK-OPENER-ROUND] <npc> retaliation held N s for
the exchange`. Measured on 2dbcea49b + PR 1203 (`throws-evidence/opener-e2e.json`):

| Opener | Move | Move ms | Server hold | Round end (client, after its start) | First retaliation seen |
|---|---|---|---|---|---|
| 286 | 19593 Twist Throw | 2900 | 3.6 s | 3607 ms | gunfire, after the end (≤ 0.6 s) |
| 387 | 19591 Running Bulldog | 4900 | 5.6 s | 5637 ms | gunfire, after the end (≤ 0.4 s) |
| 287 | 19597 Suplex | 4166 | 4.9 s | 4941 ms | gunfire, after the end (≤ 0.5 s) |

(and a melee NPC, Gray Kunoichi in an earlier run: its interlock opened 0.7 s after the round's end.) Nothing shoots or
interlocks while the round plays, so the round plays in full. A recast of the opener during the round is refused with
23 (CasterStateRequired: the landing broke stealth), never 21. After the round, once the NPC fights, 21 is expected.
Other abilities still retaliate at once (the throws below).

### E2E (`play.html?e2e=opener`)

Runs the normal `?e2e` first, then `openerE2e`: `?addexp` to level 15 when Suplex runs (its closure is 42 memory,
level 10 has 40, level 15 45), `?health 30000` once, loads the Spy core (12 abilities) one root at a time,
prerequisites first, switches to Spy Style (`80 b9 1112`), then per opener (286 Twist Throw, 387 Running Bulldog, 287
Suplex; `&openers=286,287` picks):
1. loads its branch (unloading the others': the core is 28 memory);
2. walks 230 units behind the nearest sturdy non-Agent NPC (outside its view), faces it, `?stealth invis`, targets and
   casts; a refused cast tries the next NPC;
3. while the round plays, watches for retaliation (a shot from anyone, another combat view) and, 1 s in, casts the
   same opener again (the recast probe);
4. checks: the round named the expected move id and name; every planned clip played on its fighter; no `combatStart`,
   never `inFight`, no combat view left; within 1.5 s of the end, the NPC is drawn at its own position facing the yaw
   of its latest `0e` update and we face the heading the observer has for us, both within 3° (polled from +0.4 s: the
   retaliation starts then and turns the NPC or opens its interlock); an opener that killed its target instead keeps
   the target on its spot (not released); for 387, our position is the root motion's end landed on the nav floor
   (floor + 95), the server's stance reset (flags 0x28) echoes it, the observer sees it, and we moved more than 200
   units; retaliation no earlier than the round's end (300 ms slack); the recast probe never refused with 21 and no
   second round; the server's `retaliation held` line for the target is recorded (`/dev/debuglog`);
5. disengages (withdraw from an interlock; run 25 m out of a gunman's range, sideways if a wall is in the way), then
   the next opener: casting it is the "next opener can be cast" check.

What stayed, and why: disengaging between openers (the retaliation still comes, just later, and its ranged session
refuses the next opener with 21); `?health 30000` (the return fire during the disengage); targets with 900+ health
(an opener that kills its target leaves no resync to check, which has nothing to do with retaliation). What went: the
fixed 2.5 s wait before disengaging (retaliation now starts as the round ends), the per-opener `?health`.

The facing checks read the pose the frame loop would draw (`drawnPose` in play.ts) rather than the avatars' last
placement, which goes stale when the page runs in a background tab (no animation frames). A hidden page also throttles
timers: in one run 387's clip-end arrival fired 7.7 s after the start (the clip is 4.9 s), after the server's stance
reset at 5.6 s, so the server echoed the old spot (`travel.arrivedAfterStartMs` and `travel.page` show it). It passed
on the rerun (arrival 5.1 s).

**Seed.** The test characters own the Spy chain (`proxy/DevServer.cs` `SpyChain`): the openers' closures from hds
`data/ability_catalog.json`, at the training levels their dependants need (164 at 17, 284 at 20, 120 at 17, 175 at 19,
Wicked Aim 278 at 27 for Suplex), plus the throws' chains (below). Loading one root at a time avoids the server's
batch rule against archived parents trained above the character's level. The template also puts Hyper Sprint (184)
and Combat Insight (113) in archive slot 1, and the server never loads from an ambiguous slot, so the seed moves chain
rows out of shared slots.

**Result** (2026-11-25 18:56–19:00 UTC, mxo-hd 2dbcea49b + PR 1203, `preset=medium`; `throws-evidence/opener-e2e.json`):
pass, with the base e2e (nav, avatars, indoor, DB save 0, observer relay 33/33, 0 view errors, 0 decode failures).
- 286 on E Pluribus Neo Crusader: 19593 Twist Throw, both clips, round over at 3.6 s; NPC facing its `0e` yaw (288.3°),
  we face the observer's yaw for us (108.3°); recast during the round refused 23; return fire after the end.
- 387 on Lupine Scrapper: 19591 Running Bulldog, 493 units to 21217.9, 495, 5524.9 on the nav floor, server echo there;
  facings within 0°.
- 287 on Accelerated Machine: 19597 Suplex (`Stand_Sneak_Suplex` 4.166 s on us, `V_Stand_Sneak_Suplex_B230` on it),
  round over at 4.9 s; facings within 0°; recast refused 23; return fire after the end.
- Earlier runs on this build: Suplex killed Blackwood Mushfake (kept its spot: now accepted); Twist Throw on Gray
  Kunoichi (melee retaliation 0.7 s after the end, which the old fixed +0.9 s facing check caught mid-interlock).

Kept green on branch `throws` (2dbcea49b + PR 1203, one fresh server; `throws-evidence/keep-green.txt`): `?e2e=fight`
(10 rounds with the Crusader ending in a withdraw, 3 shots on Blood Noble, 132/132 clips, 8/8 damage numbers, 0 decode
failures), `?e2e=relog` (distance 0, observer delete after 30.5 s) and `?e2e=items` (last on its server), each pass;
`npm test` 526/526, `tsc` and `npm run build` clean.

## At-rest special motions (PlayThrow, mxo-hd PR 1200)

Some specials landed at rest (no fight, no interlock) are shown by one targeted animation block on the caster, naming
one of the client's built-in actions in the Aggro stance (`StealthShieldAbilities.BuildThrow` / `PlayThrow`, called by
`AtRestSpecialMotion.Landed` and, with the knife throw, by the Spy throw / sneak abilities):

```
own view:   02 00 | 01 20 <counter> 01 0c <action> <ability u16> <target handle u32>
observers:  <caster's view u16> | 01 20 <counter> 01 0c <action> <ability u16> <target handle u32>   (BuildViewUpdate)
```

State part (mask 01), flags 0x20 (animation block only), kind 01 (targeted: the handle is the receiver's own view +
spawn of the target), stance 0x0c Aggro. It is a gunshot's shape (`… 01 0c <class 37–3b> 81 00 | 00 10 <target>`);
the action byte tells them apart: gunshots name FreeAttack<weapon> 0x37–0x3b with a hit/miss marker in the ability
field, special motions a FreeAttackWeaponSM* action and the ability id. The server's action is the ability's
`Ability/CastingScript` (279/280 64 = 0x40, 130 93 = 0x5d, 454 96 = 0x60; `CastingScriptIsAggroStance` 1). After
`MotionSeconds` (1.5 s) the server resets the stance (`DeathPresentation.Build`, own view and watchers).

| Ability | Action | Clip (`tools/probe-throws.ts`) | `.ana` events | Style / weapon |
|---|---|---|---|---|
| 279 Deadly Throw, 280 Crippling Throw | 0x40 KnifeThrow | `Aggro_FreeAttackWeaponSMKnifeThrow` 1.5 s | `fx knife_throw` at 0, `mc arm_swoosh` | Spy Style 1112 |
| 130 Hindering Shot | 0x5d PistolHinderingShot | `Aggro_FreeAttackWeaponSMPistolHinderingShot` | `WC Weapon_Fire 1 LGun NoHitFX` | Handguns 129, a handgun (IWHg) |
| 454 Deadly Shot | 0x60 RifleDeadlyShot | `Aggro_FreeAttackWeaponSMRifleDeadlyShot` 2.666 s | `WC Weapon_Fire 1 RGun NoHitFX` at 1.423 s | Rifles 147, a rifle (IWRf) |

The decoder (`src/net/combat.ts` `SPECIAL_MOTIONS`, `specialMotionOf`, `specialMotionClip`) knows every FreeAttackWeaponSM*
entry of the client's built-in action list (hds `ClientDB.AnimationList`, from the mxoemu action.txt dump): 0x40 and
0x54–0x60, 0x79–0x7e (Pistol Evasion / Barrage / Disarming Shot, Rifle Body / Immobilizing / Three-Round Burst / Steady
Aim / Crippling Shot, SubM Bullet Spray / Suppression / Controlled Burst / Covering Fire, Dual SubM Direct / Full Auto /
Full Auto Redux / Pinning, Mini Flash Bomb). The server sends only 0x40, 0x5d and 0x60 today. The probe resolves 19 of the
20 clips in animations.tbl; 0x5b's `Aggro_FreeAttackWeaponSMSubMSuppressionFire` isn't there (hds data/animations.txt
lists it with a trailing space).

**What the client does.** `combatEventsFromView` turns the block into `specialMotion` (not a gunshot: `stats.shots`
stays put). The controller plays the action's Aggro clip on the caster (`Aggro_` + the action's name), with the clip's
`.ana` events: `fx knife_throw` plays `fx_weapon_knife_throw` (the clip names the projectile effect; it plays on the
caster, as every effect does: the FX renderer has no flight to a target), and at each `wc Weapon_Fire` key the weapon
class's generic muzzle flash (pistol `fx_weapon_semiauto_pistol1_muzzle_flash`, rifle `…automaticrifle1…`, SMG
`…submachinegun1…`; one per gun named on the key; NoHitFX: no impact). HUD: a log line "You: Deadly Throw at <NPC>", and
`checks().motions`.

**Cast-time animation.** Every ability with a casting time (these four have 2 s) is preceded by the server's own-view
cast animation (`PlayerPackets.sendPlayerAnimation`: `02 00 01 28 <ctr> 40 00 29 <anim u32> 00 01 <xyz> 20 9f 1e 20 00
00`). Its trailing `00 00` is a list end; batched with the same flush's attribute updates it lands inside the section,
and views.ts read it as an entry ("view id 0 inside the list", 4 view errors in the first throws run). `parseViewList`
now reads past a closing view id with more bytes after it (`closings` counts them).

### E2E (`play.html?e2e=throws`)

Runs the normal `?e2e` first, then `throwsE2e` (`src/combat/throws-e2e.ts`; `&throws=279,454` picks):
1. `?addexp` to level 46 (Deadly Shot's closure is 56 memory; Rifle Mastery 441 has `ReqCharLevel` 33), `?health 30000`;
2. per ability: unload what its closure doesn't need, load the closure one root at a time; `?additem` its weapon
   (Revolver0 2565 for 130, AutomaticRifle1 692 for 454: hds data/weapons.csv, no level requirement) and equip it into
   the weapon slot (`63 <bag slot> 69`: `CombatSpecials.HinderingShotRefusal` and `HasEquippedRifle` read
   EquippedItemID); switch to its style (`80 b9 <style>`; special moves need their `CastRequiredCombatStance` style);
3. from beside the observer (its seeded spot, `?gotopos` back there if a disengage took us far), walk to 8 m of the
   nearest non-Agent NPC, face it, `?weaken 1`, target and cast. The ability kills its target, so the NPC doesn't
   retaliate (a gunman's ranged session would refuse the next cast with 21, and running off loses the observer's view
   of us); a 21 anyway waits 6 s and retries the same target;
4. checks: our view's record has the expected action, the ability and the target's handle; the action's Aggro clip
   started on our avatar; the observer's lists carry the same record for our player view (its own decode: the action
   and so the clip are the same; the observer runs no avatars, so "played on the observer's view" is the record that
   would play it); no decode failure, no view error;
5. 130 and 454 (mxo-hd PR 1205): the ranged contest's outcome, from the caster's chat notice ("Hindering Shot hit X.
   (a vs b)" / "X deflected Hindering Shot. (a vs b)", `rangedContestNotice` in `src/net/ability-message.ts`; a player
   target gets an 81 67 line instead, 0x7a0002d6 / 0x7a000218, `rangedOutcome`). A deflected shot still sends its
   record and spends the inner strength but does nothing, so the 1-health target lives: like the items e2e's Logic
   Barrage, the e2e casts again at it once the cooldown ends (at most 3 casts) and checks that each deflected cast still
   sent its record and named its outcome. A recast that the server refuses ends the run without failing it.

**Prerequisites** (hds data/ability_catalog.json closures, seeded in `SpyChain`): 279 / 280 through Wicked Aim 278
(20 / 25 / 27 for 279 / 280 / 287) on the Spy core; 130 through Combat Insight 113, with Handguns 129 (Firearms Expert
125, Combat Toughness 116 …, the Soldier branch); 454 through Rifle Mastery 441 at 46 (Rifles 147 at 17, Advanced
Riflery 252 at 30, Firearms Expert 125 at 15). Dev commands used: `?addexp`, `?health`, `?additem`, `?weaken`,
`?gotopos` (MXO_DEV_COMMANDS=1).

**Result** (2026-11-25 19:05–19:08 UTC, mxo-hd 2dbcea49b + PR 1203, `preset=medium`; `throws-evidence/throws-e2e.json`):
pass, with the base e2e (nav, avatars, indoor, DB save 0, observer relay 33/33, 0 view errors on either side, 0 decode
failures).

| Ability | Target | Record (ours) | After the cast | Clip on our avatar | Observer's record for us |
|---|---|---|---|---|---|
| 279 Deadly Throw | E Pluribus Neo Crusader | 0x40 → `Aggro_FreeAttackWeaponSMKnifeThrow` | 2.09 s | played | 0x40, view 31 |
| 280 Crippling Throw | Blood Noble | 0x40 → knife throw | 2.10 s | played | 0x40 |
| 130 Hindering Shot (Revolver0) | Gray Kunoichi | 0x5d → `Aggro_FreeAttackWeaponSMPistolHinderingShot` | 2.07 s | played | 0x5d |
| 454 Deadly Shot (AutomaticRifle1) | Merovingian Operative | 0x60 → `Aggro_FreeAttackWeaponSMRifleDeadlyShot` | 6.90 s | played | 0x60 |

The server logged `[AT-REST-MOTION] 279 action 0x40`, `280 action 0x40`, `130 action 0x5d`, `454 action 0x60`. 0 gunshots
counted, 4 special motions, 7 effects played (0 failures). Deadly Shot's record came 2.9 s after the cast in an
earlier run and 6.9 s in this one (not understood; the e2e waits 10 s and also takes a late record). Earlier runs on
this build: without `?weaken` the first throw's gunman kept a ranged session going and the next cast was refused 21
three times; the cast-time animation's `00 00` gave 4, then 2 view errors (fixed above).

**Result on PR 1205** (2026-11-25 19:26–19:33 UTC, mxo-hd `f25fb69f9`, three runs on one server): all pass. Contest
outcomes, from `[RANGED CONTEST]` in the server's debug log (NPC defence input 0; attack input 13 for 130, 25 for 454):

| Run | 130 Hindering Shot | 454 Deadly Shot |
|---|---|---|
| 1 (all four abilities) | hit 56 vs 35 | hit 112 vs 65 |
| 2 | hit 12 vs 7 | hit 48 vs 29 |
| 3 | hit 60 vs 37 | **deflect 57 vs 64**, record still sent; recast after the cooldown: hit 43 vs 33 (record 2.14 s after it), target killed, no retaliation |

From `FreeCastViralRoll.Roll` (attack about N(56, 28) on 1–113 for 130 and N(62, 31) on 1–125 for 454; defence about
N(34, 17) on 1–69), an NPC deflects about a quarter of the time. The outcome can't be forced here: `?rangedcontest`
works only on the QA fixture.

**Result on PR 1207** (2026-11-25 20:03–20:06 UTC, mxo-hd `b96af1017`, all four abilities): pass. View errors were 0
on our side and the observer's, with 0 closing view ids and 0 decode failures. Records came after 279 2.12 s,
280 2.13 s, 130 2.08 s (hit 50 vs 41) and 454 7.98 s (hit 54 vs 43). For that first 454 cast, the cast start (`80 ac`)
came only 22 ms before the landing. A manual second 454 cast on the same page: `80 ac` at 15 ms, landing at 2.10 s,
record at 2.17 s, target killed.

## Our own bugs fixed

- **A closing view id inside a section** (the cast-time animation's `00 00`, see "At-rest special motions") read as a
  bad entry: `parseViewList` now reads past it (`tests/combat-throws.test.ts`).
- **A PlayThrow record counted as a gunshot**: it has a gunshot's shape, and the controller played the pistol free
  attack for it (action 0x40 isn't a weapon class). Now a `specialMotion`.
- **e2e runs stuck against a wall**: `walkTo` never gives up on a leg that slides along a wall; the e2es' runs now stop
  after 20 s (`maxMs`) and the disengage tries sideways.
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

- **An intermittent main-thread stall on an install read** (found chasing SERVER-PROPOSALS 9). Once in four
  `?e2e=throws` runs, a `Response.arrayBuffer().then` continuation in `src/vfs.ts` blocked the page for 1.2 s (earlier
  runs showed 3 and 6 s), so messages that had already reached the WebSocket were handled late. Every run had the pane
  hidden. Which file and which synchronous parse wasn't caught: the resource-timing buffer was full, and the run with an
  `arrayBuffer` hook didn't stall. Likely suspects are a first-time `.pkb` index parse or a texture decode on the main
  thread. `run.timing` in `?e2e=throws` shows each cast's hops (proxy in and out, server log, cast bar at the proxy and
  in the page, motion).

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
- **Thrown projectiles** (`fx knife_throw` on the knife throw) play on the caster: the FX renderer anchors effects on an
  entity and has no flight to a target. The observer's view of our special motion is checked as the record it decodes
  (the observer session has no avatars).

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
4. ~~**An at-rest opener on a melee NPC becomes a fight at once.**~~ Done in mxo-hd PR 1203: the retaliation is held for
   the move's duration + 0.7 s (measured: 3.6 / 5.6 / 4.9 s for Twist Throw / Running Bulldog / Suplex, no shot or
   interlock before the round's end).
5. **Done in mxo-hd PR 1207** (0 closings on `b96af1017`). **`PlayerPackets.sendPlayerAnimation` ended its own-view record with `00 00`** (a closing view id), and the same
   flush can batch other updates after it into one 03. Read strictly, everything after it is outside the list (the
   cast-time animation precedes every ability with a casting time). mxo-web reads past it now (`parseViewList`
   `closings`); if retail's reader stops at a 0 view id, the updates batched after it would be lost there. Suggest
   dropping the trailing `AddUint16(0)` (the queue closes the list itself), after checking what the stock client does.
6. **Closed:** PR 1207 flushes the record at landing. The rest of the first-cast delay was our main thread, not the server (SERVER-PROPOSALS 9, and Gaps below). **Deadly Shot's at-rest record came 6.9 s after the cast in one run** (2.9 s in another; the throws land about 2.1 s
   after theirs, CastingTime 2.0). Not investigated server-side; noted in case the rifle path holds the landing.
