# Server proposals for mxo-hd

The browser client doesn't modify mxo-hd. Server changes that would help it, or that its testing exposed, are written
up here so they can be routed to the mxo-hd maintainers. None of them is required for the browser client to work.

## 1. Validate client movement (hardening)

**What:** check self-view position updates (`03` lists from the client, `02 00 01 <flags> [yaw] xyz`) before accepting
them. Reject or clamp an update when:
- the distance from the last accepted position exceeds what the character's current movement mode allows in the
  elapsed time (run speed, plus a tolerance for latency and jumps; hyperjump and teleport set their own limits);
- the target is outside the district bounds or off the navmesh by more than a tolerance (the server already has
  the nav data: `?sector` reports the region, polygon and floor).

On a reject, the server would send the client its authoritative position back (the same position resync it uses after
teleports) instead of storing the update.

**Why:** today the server accepts any position at any speed. During Stage 2 a client bug sent a walk from
(0, 495, 0) across the Slums at 10 Hz; every update was relayed to other players and saved to the `characters` row.
A browser client is easy to script, so this matters more once browser players exist, but it applies to the retail
client too.

**Evidence:** `docs/STAGE2.md` (Gaps: "The server accepts any position"). Reproduce with any client that sends a self-view
update with a position 1,000 units from the last one: `?sector` and the saved row both show the new position.

**Scope:** server only, in the self-view update handler. The browser client needs no change; it will handle the resync
like the retail client.

## 2. Release a character promptly when its client disconnects (quality of life)

**Status:** fixed for jack-out in mxo-hd PR 1166 (`6ea9f0b0`). On `80 fe 00` the server now releases the character at once:
a headless relog was accepted 627 ms after close. A plain socket close or a dropped connection still waits for the 30 s
timeout. Release on margin close was left out on purpose, because world re-entry uses the margin entry. The browser
client keeps its select retry, which still covers reloads and crashes. Confirmed on mxo-hd `93bd36ca4`, built from a
`git archive` copy under `.local/` and vendored: `?e2e=jackout` passes. After the jack-out, character select succeeded
in 86 ms with 0 retries, against 32,348 ms and 16 retries on the older build.

**What:** when the margin TCP connection of a session closes, or a client sends a logout, release the character at once
instead of waiting for 30 s of UDP silence.

**Why:** a page reload in the browser leaves the character "already in use" for up to 30 s; the browser client works
around it by retrying character select every 5 s (`src/play.ts`). The retail client hits the same wait after a crash.

**Evidence:** `docs/STAGE2.md` (Gaps: "No logout or jack-out"); reconnect took 153 ms once released, versus up to 30 s
before.

**Scope:** server session lifecycle. Low risk if the release goes through the same path as the UDP reap.

**Update (Stage 7 session work):** the browser client now does a proper retail jack-out: the 30 s countdown, then
`80 fe 00`. The server still released the character only 31.5 s after the disconnect, against 30.8 s after simply
closing the socket, so a proper jack-out buys nothing today. Proposal: release on `80 fe 00`, or when the margin
connection closes, instead of waiting for the idle reap. Optional extra: a margin message with each character's
appearance (RSI) for the select screen, so a client can draw characters it hasn't seen in the world. Details are in
`docs/SESSION.md`.

## 3. Play a withdraw move when a withdraw round succeeds (combat presentation)

**What:** when a Withdraw round succeeds, pick its exchange from the interlock database's `Withdraw` group (48 moves,
e.g. `Withdraw Sideroll SS/SP/SD`) instead of an ordinary "dodged" exchange.

**Why:** the client plays whatever move the server names, so the withdraw looks like a normal dodge today.

**Evidence:** `docs/STAGE6.md` (live fight 2, a withdrawal, decoded byte for byte; move ids checked against
`combat_animations.json`).

**Scope:** server move selection only; no protocol change.

## 4. Investigate: a level-50 character can't move from spawn (possible bug, or incomplete seed data)

**Status: resolved, not a server bug** (mxo-hd PR 1168, `a75fecbc`). Agent Lee stands about 2 m from the seed spawn
(17020, 2693), and Agents attack players of level 50 and above. The seed gave the level-50 character only 500 HP, against
the 2,600 of a real level-50 character, so one hit of 889 killed it. A dead character can't move, so every move snapped
back; hypothesis 1 below (seeded maxima wrong for the level) was the root of it. mxo-hd now guards this with a
`level-fifty-seed-moves` headless scenario. The browser seed stays at level 10, which is below the Agent threshold. A
future level-50 seed needs the level-derived maxima (2,600 HP, 247 IS), a spawn away from Agents, or `MXO_AGGRO=0`.

**What happened:** with the test characters seeded at level 50, the server rejected every self-view move from the spawn
and the HUD showed the character dead. Seeding the same rows at level 10 works. The browser client uses the level-10
seed as a workaround (`proxy/DevServer.cs`, commit `580e28d`).

**Seed rows that failed:** these rows were inserted into a throwaway `mxotest_web*_` database only; commit `933a8ce`
has the code.
- `characters`: `level 50`, `exp 296082500`, which is exactly `PlayerProgression.ExperienceForLevel(50)`; `healthC 500`,
  `healthM 500`, `innerStrC 200`, `innerStrM 200`; `profession 2`, `alignment 0`, `pvpflag 0`, `cash 1000`,
  `district 'slums'`, `districtId 1`; `is_online 0`, `is_deleted 0`; position 17020, 495, 2693.
- `users`: copied from template user 28.
- `rsivalues`: copied from template character 2.
- `char_abilities`: copied from template character 2, *with* `is_loaded` (54 loaded abilities).

The working level-10 seed differs only in `level 10`, `exp 1282500` and all abilities unloaded. An earlier seed with
`level 10`, `exp 0` and the loaded template abilities also moved fine, so the loaded set alone doesn't cause it.

**What the server did:**
- Every client position update hit the `!ControlActions.CanMove(client)` branch in `PlayerCharacter.parseAutoView`
  (`hds/resources/gameobjects/humanDefinitions/PlayerCharacter.cs`, about line 60). `CorrectPosition` then answered
  with a self-position handoff to the spawn. The client logged about 8 per second, "server set our position to 17020.0,
  495.0, 2693.0 (own view, flags c)", for as long as it kept walking.
- `CanMove` is false when `playerData.isDead`, `duelDeath`, or a stun, mez or root timed effect holds.
- In the Stage 1 agent's run the HUD showed "Health 0/500, DEAD" within seconds of spawning. That run had test mobs
  (`MXO_MOBS=world`) and the agent blamed Agents near the spawn, but the same rejection happened in my run *without*
  `MXO_MOBS`. My HUD showed "Health 0 / 0" with both seeds, so that reading isn't reliable.
- The server's console output, captured with the dev log route, had no `[COMBAT] Processing player death`, no
  death, stun or root lines and no `?sector`-style errors. The harness runs with `MXO_SERVER_LOG=0`, so debug-level
  lines may simply not be printed.

**Hypotheses for Codex to check:**
1. **Seeded maxima don't match level 50.** `PlayerProgression.MaxHealthAtLevel(50)` is 2,600 and
   `MaxInnerStrengthAtLevel(50)` is 247, but the seed has `healthM 500` and `innerStrM 200`. If login derives anything
   from the level, such as health scaled against a level-derived maximum or a level-up pass that does
   `MaxHealthAtLevel(new) - MaxHealthAtLevel(old)` arithmetic on `UInt16` from an unexpected starting level, health
   could wrap or end up 0 and the character be marked dead.
2. **Level-gated timed effects at login.** Something in the copied loadout may apply a root or stun-type passive only
   at high level, through `AbilityLoadQualification` or the passive consumers.
3. **Incomplete seed data.** A level-50 character may need more rows, such as attribute points or progression tables
   that a real level-50 character would have, and the server treats their absence badly.

**Repro:** in a throwaway database, create a character with the rows above. Log in, send any self-view position
update, and watch for repeated self-position handoffs. Checking `playerData.isDead`, `Health` and
`TimedEffects.ForPlayer(client)` right after spawn should tell the hypotheses apart.

**Scope:** investigation. If (1) is the cause it's a real bug: characters migrated or edited to a high level would
spawn unable to move.

## 5. Don't open a close-combat round with an NPC the first shot killed (combat)

**Status:** fixed in mxo-hd PR 1168 (`a75fecbc`). Close-combat requests aimed at a dead NPC are ignored.

**What:** in the three-record fire batch, the trailing `40` starts a close-combat round even when the first shot has
already killed the NPC. Skip it when the target is dead.

**Why:** it happened twice in the browser client's gunfight e2e: a close-combat round of 22 and of 45 damage against a
dead NPC.

**Evidence:** `docs/COMBAT.md` (server proposals; `?e2e=fight` runs).

**Scope:** server combat start path.

## 6. `?weaken` should send the NPC's new health (minor, dev command)

**What:** after `?weaken`, send the target's health view update to clients, as damage does.

**Why:** the browser HUD's target health stays stale until the next combat round.

**Evidence:** `docs/COMBAT.md`.

## 7. Clamp the round's damage fields before writing them (combat, small bug)

**Status:** fixed in mxo-hd PR 1162 (`7a2087bf`): every round damage slot goes out as clamp(damage, 0, 65535) via
`CombatInterlock.WireDamage`, for NPC fights and PvP. The client keeps its guard for older servers.

**What:** in `CombatHandler.cs` (around line 433) the round result writes `(UInt16)outcome.DamageToPlayer` unclamped,
while the damage actually applied is `Math.Max(0, outcome.DamageToPlayer)` (line 414). Write the clamped value (and
the same for the NPC side if it can go negative).

**Why:** a negative outcome (-43 in the browser e2e fight) goes out as 65493, so a client shows "you take 65493" even
though no damage was applied. The browser client now shows the applied value (`src/combat/controller.ts`).

**Evidence:** `?e2e=fight` on master, round 9 of the melee fight: server round field `damageToPlayer = 65493`, player
health unchanged.

**Scope:** one cast in the round-result writer.

## 8. Drop the trailing `00 00` from `sendPlayerAnimation` (protocol, small)

**Status:** fixed in mxo-hd PR 1207 (`b96af1017`): the cast animation now ends at its sim-time field, as retail's do.
Confirmed in `?e2e=throws` on that build: 0 closing view ids read past and 0 view errors. The browser client keeps
the tolerant read for older servers and counts the closings (`EntityStore.stats.closings`).

**What:** `PlayerPackets.sendPlayerAnimation` (the cast-time animation sent before every ability with a casting time)
ends its own-view record with `AddUint16(0)`, a closing view id. The same flush can batch other updates after it into
one `03`, so a reader that stops at view id 0 loses those updates. Drop the trailing zero (the queue closes the list
itself), after checking what the stock client does with it.

**Why:** the browser client read it as an entry, which gave 4 view errors in the first `?e2e=throws` run. It now reads
past a closing id that has more bytes after it (`src/net/views.ts`, `closings`). If retail's reader stops there, updates
batched after the animation would be lost on the retail client too.

**Evidence:** `docs/COMBAT.md` (Server proposal 5, and the PlayThrow section).

**Scope:** one line in the packet writer.

## 9. Look at Deadly Shot's late at-rest record (combat, investigate)

**Status: closed. The rest was not on the server.** PR 1207 fixed the flush. The remaining first-cast delay was the
browser's main thread, measured hop by hop in `?e2e=throws` (`run.timing`: the proxy's `/dev/rpctrace` and
`/dev/castbartrace`, the server's `[ABILITY] <id> (` line polled from `DebugLog.txt`). In the run where 454 was late, all in ms after
the browser sent the cast:
- the proxy received the cast and handed it to UDP at 0;
- the server's cast bar (`80 ac c6 01`) reached the proxy, and the proxy's WebSocket send to the browser returned, at
  18;
- the page handled the cast bar only at 1,287, and a debug-log fetch made at the cast resolved only at 1,294;
- the motion record came at 2,151, on time.

A long-animation-frame entry covered it: 1,224 ms blocking in a single `Response.arrayBuffer().then` continuation
(`src/vfs.ts`, an install read, then whatever the caller parsed synchronously). It is intermittent: 3 of 4 later runs
had no long frame and the cast bar at 5–62 ms. mxo-hd PR 1208's headless replay of the same sequence (cast bar 0.078 s,
landing 2.133 s) agrees. The client follow-up is in `docs/COMBAT.md` (Gaps).

**Earlier status:** partly fixed in mxo-hd PR 1207 (`b96af1017`). The caster's own motion record is now flushed at landing. A
second Deadly Shot cast on that build was normal: `80 ac` (cast start) 15 ms after the request, landing (`80 bd`) at
2.10 s, record at 2.17 s. **Still open:** the first Deadly Shot of an `?e2e=throws` run came 7.98 s after the request,
and here `80 ac` itself came only 22 ms before the landing. So the server started that cast about 6 s late; nothing
came from the server for 454 in between. The other three abilities get `80 ac` about 2.07 s before their landing in the
same run. Before Deadly Shot, the e2e loads its closure (through Rifle Mastery 441), equips AutomaticRifle1 (692),
switches to Rifles (`80 b9 147`), walks up to the target, `?weaken 1` and targets it. The cause wasn't investigated
further. In the PR 1205 runs, a recast after a deflect was also normal (2.14 s).

**What:** the PlayThrow record for Deadly Shot (454, action 0x60) came 6.9 s after the cast in one run and 2.9 s in
another. The throws (279, 280) and Hindering Shot (130) land about 2.1 s after theirs, against a CastingTime of 2.0.

**Why:** unexplained; the rifle path may hold the landing. Not investigated server-side.

**Evidence:** `docs/COMBAT.md` (Server proposal 6); `?e2e=throws` runs on mxo-hd `2dbcea49b` + PR 1203.

**Scope:** investigation.

## 10. A far view tier for characters, 50 m to 250 m (world, feature; for distant crowds)

**Status: proposed.** The client draws distant characters as cheap impostors (`settings.impostors`,
`src/render/impostors.ts`). The server sends views only within `ViewRange = 5000` (50 m; `ViewVisibleThread.cs`,
one `SpatialGrid` for players, mobs, statics and subways). So no character farther than 50 m ever reaches the client,
and the street empties at the edge of that circle. The client does not fake server entities (purely cosmetic,
client-side pedestrians would be labelled as such and off by default).

**Proposal:** a second, far tier for players and mobs only.

- **Near tier (as now, 0–50 m):** creation, attributes, combat, animation state.
- **Far tier (50–250 m):** creation with position, heading and appearance (RSI, or the NPC's .moa) only. After that,
  position and heading at 1 Hz while moving and nothing while still, and deletion past ~270 m (hysteresis). No
  attributes, buffs or combat: the client uses these only for impostors and can't target them. Entering 50 m upgrades
  to the full near-tier view.
- **Packet budget:** at Mara with `MXO_MOBS=world` about 24 NPCs are within 50 m. The far ring has 24x that area, so
  about 600 characters at the same density.
  - Creations: up to 600 × ~60 bytes = 36 KB when you arrive, spread over a few seconds. Mobs are mostly idle, so after
    that the moving ones (say a third) cost 200 × ~20 bytes × 1 Hz = 4 KB/s.
  - Hard limits for busy places: the nearest 200 far-tier characters, at most 40 creations a second.
- **Server cost:** one more grid query per player per visibility tick at 5x the radius. The far tier skips the
  per-entity attribute serialisation.
- **What the client does:** impostors from `IMPOSTOR_NEAR` (now 3500, so they cover 35-50 m; it would move out to 6000 with the far tier) out to
  `IMPOSTOR_FAR` (25000). A far-tier view would be marked so the HUD's target list and nameplates skip it.

