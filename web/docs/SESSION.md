# Stage 7: the session lifecycle

**Result:** `play.html` now follows a whole session the way the original client does, against the disposable mxo-hd
server, without reloading the page:

- log in;
- character select, with the characters drawn as avatars, and character creation;
- enter a world;
- hardline travel between the Slums, Downtown and International, and back;
- death, respawn into the Loading Area and its hardline picker, out to a hardline;
- elevators;
- jack-out (30 s), back to character select, enter again;
- logout.

Every world change tears the old world down and loads the next one. With no world loaded, GPU memory is the same
after every change, to the byte (numbers below).

Evidence is in the session notes folder `session-evidence/`, not in the repo. It holds screenshots and the JSON-lines
captures of the exploration runs (`explore-*.jsonl`).

## Code

| Part | Code | Tests |
|---|---|---|
| Protocol records: world change, Loading Area, jack-out, booths, hardline travel, elevators | `src/net/session.ts` | `tests/session-net.test.ts` (7) |
| The lifecycle state machine | `src/game/session.ts` | `tests/session.test.ts` (8) |
| `.hdl` hardline networks | `src/formats/hdl.ts` | `tests/session-net.test.ts` (2) |
| `cooked_cod` elevator floors (CODF TransportSpace) | `src/formats/codf.ts` | `tests/codf.test.ts` (2) |
| Character select lineup, its looks | `src/game/select.ts` | — |
| rsivalues row packed into RSIDescription | `src/game/rsi-pack.ts` | `tests/rsi-pack.test.ts` (3) |
| Session panel: jack-out countdown, floor list; the booth menu, pickers and prompt only without the stock layouts | `src/game/session-panel.ts` | — |
| The stock elevator panel (ElevatorPanel.uia): floor buttons by page, the floor display, Lobby, Cancel | `src/ui/parity/elevator-panel.ts` | `tests/elevator-panel.test.ts`, `?e2e=parity&steps=elevator` |
| The stock hardline windows: booth menu (PopupMenu.uia), InGame_/LoadingArea_HardlineSelection.uia, the Loading Area's tabs and "Jack into the Matrix", the exit prompt (MessageBox.uia) | `src/ui/parity/hardline-*.ts` | `tests/hardline.test.ts`, `?e2e=parity&steps=hardline` |
| GPU memory accounting and leak tracing | `src/game/memory.ts` | — |
| World generation: stale views and loads after an unload | `src/game/session.ts` (`acceptsViews`, `token`) | `tests/session.test.ts` (2) |
| Select retry while the server holds the character | `src/net/client.ts` (`selectRetryable`) | `tests/client-select.test.ts` (3) |
| Booths drawn; elevator shafts; usable objects; index reset | `src/world/objects.ts` | `tests/codf.test.ts` |
| The flaky indoor leg (see below) | `src/world/nav.ts` | `tests/nav.test.ts` |

**Proxy** (`proxy/BrowserSession.cs`):
- `deselect` goes back to character select: it closes the world and margin sessions and keeps the login.
- `create` does margin 0a and 0c, then enters the world on the same margin.
- Dev only, `/dev/rsi?user=` returns the account's rsivalues rows.

**`play.ts`:**
- `enterWorld` became select, then `enterLoaded`, then `loadInto`.
- Every 06 after the first comes through `GameSession` and the same `loadInto`.
- `teardownWorld` unloads, `leaveToSelect` returns to character select, plus `logout`.
- The `?e2e=` modes `travel`, `jackout` and `create`.

**Actions for the input layer** (`src/input/actions.ts`; unbound by default except `use`):

| Action | What it does |
|---|---|
| `use` (E) | Uses the nearest door, hardline booth (opens the booth menu) or elevator panel |
| `hardline.travel` | Opens the destination map of the nearest booth |
| `session.jackOut` | Starts the 30 s jack-out |
| `session.logout` | Jacks out, then closes the connection |

The same functions are on `mxoPlay.actions`.

Probes (read-only, print only):
- `tools/probe-hdl.ts` checks every `.hdl` against mxo-hd's `hardline_network.csv`.
- `tools/probe-booths.ts` checks booths, panels and elevator shafts against mxo-hd's `elevator_panels.csv`.
- `tools/probe-flaky-leg.ts` reproduces the indoor leg.
- `tools/session-explore.ts` is a Node driver of the protocol through the proxy, which printed the exchanges below.

## The protocol, as the live server ran it

Every exchange in this section came from `tools/session-explore.ts` against the disposable server.
Captures: `session-evidence/explore-1.jsonl`, `explore-jackout.jsonl` and `explore-close.jsonl`.

### World change

Every world change goes this way: hardline travel, respawn, the Loading Area and back.

```
client 81 8e <src hardline u32> <src district u32> <dst hardline u32> <dst district u32>
server 81 07                    (62–90 ms later)
client 81 08 00 00 00 00
server 81 08                    in packets flagged 0x40: the transport resets (the proxy's WorldSession answers 0x42)
server [81 09] 06 <world>       the setup RPCs again (3a 05 settings, 80 e5, 80 b2 …); 81 09 only before the LA
client 05                       → the self-view creation at the arrival spot; then 0c 01
```

The 06 arrived 192–219 ms after the request, and the self spawn 245–276 ms after it.

- **Districts:** the 06 carries the district id as a u32 at offset 3: 1 Slums, 2 Downtown, 3 International,
  901 the Loading Area.
- **Logical keys:** 6c, 6d, 80 fa, 80 ff and 81 8e use the hardline network's logical keys, not district ids.
- **Arrival:** the server places the player at the hardline's spot, which is the booth position plus the offset
  stored in the `.hdl`.

### Loading Area

- After death: `81 4c` → `80 fa <district> <hardline> 01` + `80 fd 00 00 00 00 01 01` → client `80 fe 01` → the world
  change above, with `81 09` and `06 la.metr` (district 901).
- In the Loading Area, `05` gets no self spawn. The client asks for the lists with `6c <district>` and gets `6d`.
- `80 ff <district> <hardline>` leaves the Loading Area through another world change.

### Jack-out

```
client 80 fc 02
server 80 fd 00 00 00 00 00 00          30.17 s later
client 80 fe 00
server 80 fd 00 00 00 00 00 00          again
```

The proxy's `deselect` then closes the character's sessions.

### Booths

- `80 c8 <booth> 03` (jack out) or `05` (exit to the Loading Area) → `80 fb <hardline> <00|01>` → client
  `80 fc 00|01` → `80 fd`.
- `04` uploads.
- Travel does not use the booth: it is `81 8e` from the booth's hardline.
- The booth's hardline is the nearest named hardline in the district's `.hdl`, as the server picks it.

### Elevators

```
client 80 c8 <panel> 00 00
server 81 3f <sector u16> <region u16>
client 81 40 <button u16>
server 81 42 2a 06 00 22 … <region u16> <sector u16>     the ding
```

The server moves its copy of the position (`Elevators.ChooseFloor`). Its next own-view update carries the new position
(seen live: flags 1f, 11100, 4495, 2490). The client moves itself at the ding, by the height between the two panels,
and the update then agrees.

#### Arrival in either order (follow-up, server `aef3bbaca`)

- **What changed on the server:** `ChooseFloor` now also queues an own-view teleport
  (`MissionProxyIntroduction.Arrival` → `02 00 01 1c <id> <sector> <region> <polygon> <yaw> <x y z> <time>`, the new
  floor's absolute position) just before the ding. The two are an object message and an RPC in the same flush, and they
  reach the page as two records. Live: `81 42` at 37.683, `server set our position to 11100, 7295, 2490 (own view,
  flags 1c)` at 37.685.
- **The bug:** when the teleport came first, `onOwnCorrection` put us on floor 18, and the ding then added the 400
  step again: feet at 7695, where neither our nav nor `?sector` finds a floor (the final sweep's `travel` failure).
- **The fix** (`src/game/elevator-ride.ts`, `ElevatorRide`): 81 40 records the start height (`begin`), own-view
  positions during the ride are noted (`server`), and the ding (`arrive`) returns the start height plus the step,
  or the server's height when it is already within 100 of that floor. Arrival is idempotent: the order no longer
  matters. The ride is cancelled on a closed panel or a world change.
- **Check:** `elevatorCheck` now waits for the ding's own entry (a height change alone can be the teleport) and also
  requires `dy` = the floors' step. `tests/elevator-ride.test.ts` (7) plays both orders, a near-miss server height, a
  correction on the old floor, a ride down, and a ding with no ride.
- **Live** (`?e2e=travel`, panel 0x2f005bc, sector 47, floor 17 → 18). Each run: `dy` 400 = step 400, `?sector`
  floor 7200, `endCheck` match.
  - Three whole passes, two on one server and one on a fresh DB: 5/5 trips, respawn, leak, elevator, base checks.
  - A fourth run, an HMR reload that spawned where a manual `?tp` had saved us rather than at Mara, passed its travel
    part. It failed only the base checks that assume the Mara spawn (indoor route, observer relay distance).
  - The ding came first every time. The arrival log records the order (`by: 'step' | 'server'`), and the e2e
    reports it as `serverFirst`. The other order is covered by the unit test.
  - On the same build, `relog` and `fight` passed. `fight`'s post-fight handoff (`flags c`) echoed our own yaw, so
    it didn't turn us.

### Teleport heading (follow-up)

- The own-view teleport carries a yaw byte (0x04 in flags 0x1c). `?tp <x y z sector region polygon> - <yaw>` sets
  it; the server's other teleports echo the yaw it last stored from us. The post-fight position handoff
  (`02 00 01 0c <yaw> <x y z> <time>`, `CombatPackets.BuildSelfPositionHandoff`) carries one too.
- We used to take only the position. Now `onOwnCorrection` turns the character and the camera (`cam.yaw`, which is
  also the heading we send and draw ourselves with) to it, with the Stage 2 mapping (`byteToYaw`: 0x00 north = +Z,
  0x40 east = +X) (`src/game/teleport-yaw.ts`). This applies to flags with 0x1c set and to exactly 0x0c. A yaw equal
  to the last one we sent is only the echo, so it is left alone: turning in place sends no position, so applying the
  echo would undo the turn.
- `tests/teleport-yaw.test.ts` (4) includes a teleport record built as `createTeleportPacket` writes it, parsed by
  `parseViewList`.
- **Live:**
  - Starting from 180°, `?tp 17000 495 6400 4e2 12 4 - 00` logged `server turned us to yaw 0 (0°)` and `- 40`
    logged `yaw 64 (90°)`. The camera followed both times.
  - Evidence: `followup-evidence/02-tp-00-north-view.jpg`, `02-tp-40-east-view.jpg`.
- **Compass:** the HUD ring (`Compass_BG`, the `_v2_compass_ring` letters) already turns by −yaw under the base's
  fixed pointer (`Compass_Base`, the orange mark at 12 o'clock): the dial moves and the needle stays.
  - On screen, facing east put E at the top (`rotate(-1.5708rad)`).
  - The "N at the top whatever the heading" in the comparison shots came from `src/game/page-snap.ts`. It painted
    backgrounds by bounding box, and a quarter or half turn of a square has the same box.
  - It now draws rotated elements (and their children) turned about the box's centre: `transformAngle`,
    `rotatedBox`, tested in `tests/compass.test.ts`.
  - Evidence: `followup-evidence/01-tp-east-compass-E-at-top.jpg` (a page snapshot: NE, E, SE across the top).

## What the client knows from the install

- **Hardline networks** (`.hdl`, packed, found by path in `rezmap.lta`): 149 hardlines in 9 networks, with names from
  `st_hardlinenames`. All 149 match mxo-hd's `hardline_network.csv` in id, booth, arrival spot and name.
- **Elevator floors** (`<world>.cooked_cod`, loose, one CODF chunk per sector): the k-th ElevatorPanel of a sector by
  static id is TransportSpace k. Its group is the shaft, `TSSI` the floor, the button is `TSSI` + 1, and `TSPI` is the
  region 81 3f sends. Against mxo-hd's `elevator_panels.csv` (`tools/probe-booths.ts`):

  | | Panels | Floor | Shaft size | Region |
  |---|---|---|---|---|
  | Slums | 8,111 | 8,111 | 8,111 | 8,111 |
  | Downtown | 9,639 | 9,639 | 9,639 | 9,639 |

  - **Floor order:** ordering by height alone got 95% right. Shafts that go underground are numbered from the top.
    Ordering by static id was worse.
- **Booths:** goid 592, `Hardline_PhoneBooth`, model `phonebooth`. They are drawn like doors. The server's booth view
  (class 592, spawned with the player, before the sector's statics load) is matched to its static once the statics
  arrive.
- **Panels:** goid 6952 has no model of its own; it is part of the building.

## Live results (disposable server, `MXO_MOBS=world MXO_AGGRO=0 MXO_DEV_COMMANDS=1`)

### `?e2e=travel` (final run: fresh DB, after the merge of master)

The run starts with the base e2e, which passed:
- nav: pass;
- avatars: pass;
- indoor: 0 legs blocked;
- select: pass;
- relayed moves: 34/34.

Then come hardline trips, a respawn through the Loading Area and an elevator ride. **Pass.**

**Hardline trips.** For each trip the client stands at the source hardline's spot, uses its booth (drawn, matched to
the server's booth view), sends 81 8e, and checks the arrival with `?sector`.

| Trip | Booth (server view) | Time to the new world | Server `?sector` | Spot Δ | Our nav = server's |
|---|---|---|---|---|---|
| Slums 152 → Downtown 7 | 0x393001ea (29) | 3,264 ms | `Sector 2/38 dt_313: South Vauxton … Hardline 7` | 0 | yes |
| Downtown 7 → International 2 | 0x26018f9 (110) | 2,999 ms | `Sector 3/276 it_23_1_1_2_3: Murasaki … Hardline 2` | 0 | yes |
| International 2 → Slums 152 | 0x11400349 (120) | 3,206 ms | `Sector 1/915 slums_476_0: Mara … Hardline 152` | 0 | yes |
| Slums 152 → Downtown 7 | 0x393001ea (146) | 3,090 ms | `Sector 2/38 … Hardline 7` | 0 | yes |
| Downtown 7 → Slums 152 | 0x26018f9 (148) | 3,052 ms | `Sector 1/915 … Hardline 152` | 0 | yes |

The times include streaming the new district to full detail and its nav.

**Respawn.**
- `?die`, then the HUD's Respawn sends 81 4c.
- The Loading Area loaded 2.35 s later: `la.metr`, district 901, 36 triangles.
- The picker showed 54 Slums, 63 Downtown and 23 International hardlines from the server's 6d.
- 80 ff to Slums 152 put us in the world 3.2 s later at the spot (Δ 0). `?sector` said `Sector 1/915`.

**Elevator.**
- Panel 0x2f005bc in sector 47, a shaft of 18 floors.
- The server answered the use in 78 ms with region 50, the same as ours from the cooked_cod.
- Floor 17 → 18: the ding came 62 ms after 81 40. We moved up 400.
- `?sector` on the terrace: outdoor region 0, polygon 120, floor 7200, the same as ours.

**By hand, through the panels' own buttons** (screenshots in `session-evidence/`):
- Booth 0x393001ea → Travel → International tab → "International.Jurong (Central) (5)". We arrived at -16300, 95,
  -19700; `?sector`: `Sector 3/218 it_57_3_3: Jurong … Hardline 5` (`02-…`, `03-…`, `04-…`).
- `?die`, Respawn, the Loading Area picker, Slums tab → "Richland.Mara (Central) (152)". We arrived at the spot, in
  `Sector 1/915` (`05-…`).
- An elevator panel at the top of an 18-floor shaft, Floor 12: down 2,400 into the car. `?sector`: indoor region 55,
  polygon 5, floor 4400, the same as ours (`06-…`, `06b-…`).

### Memory across world changes

- **GPU:** every buffer and texture made and not destroyed (`src/game/memory.ts`).
- **JS:** Chrome's `usedJSHeapSize`. The page can't force a collection, so these are approximate.

Final run, five world changes:

| After unload # | GPU MiB | Buffers | Textures | JS heap MiB |
|---|---|---|---|---|
| 1 (Slums → Downtown) | 242.23 | 73 | 39 | 383 |
| 2 (Downtown → International) | 242.23 | 73 | 39 | 798 |
| 3 (International → Slums) | 242.23 | 73 | 39 | 849 |
| 4 (Slums → Downtown) | 242.23 | 73 | 39 | 372 |
| 5 (Downtown → Slums) | 242.23 | 73 | 39 | 1,172 |

- **Unloaded:** after every unload the GPU holds exactly the same: 73 buffers, 39 textures, 242.23 MiB. That is the
  post chain's targets at this canvas size, the markers, the occlusion pass and the renderer's own.
- **The trace** (`?trace`) lists what was created during the trips and is still alive at the last unload: nothing.
- **In the world:** 376.9 / 328.8 MiB in the Slums (first and second visit), 364.0 / 374.9 MiB in Downtown. These
  vary with how far streaming got when measured.
- **JS heap:** rises and falls with collection and shows no trend.

**What a world change releases:**
- the streaming world: GPU buffers, workers, sky (now with its layer buffers);
- textures no geometry references, through `TextureCache.evict(0)`;
- nav and interiors;
- statics, doors, booths and elevator data;
- every entity and its avatar, our own included;
- combat, now with its FX renderer's buffers and textures;
- character textures no model on the GPU uses (`CharacterRenderer.pruneTextures`);
- cached looks no entity uses (`Avatars.prune`);
- the renderer's lighting, reset from the sky's to its own.

**Leaks found and fixed:**

| Leak | Size | Found by |
|---|---|---|
| Material uniform buffers never destroyed when a character model was released | per model | code reading |
| Character textures and cached looks kept for good | +7.3 MiB, 78 textures per new district | memory snapshots |
| The sky's layer buffers | 3 per world | the trace |
| The combat FX renderer's buffers and textures | per combat mount, one per world | the trace |
| Ghost entities from self views sent between an 81 07 and its 06 | 80 buffers, 25 textures, about one change in five | the leak check, then the run's view log |
| FX texture reads finishing after `dispose()` | per texture in flight | code reading |

Before these fixes the unloaded level grew by 14 buffers per world change.

### The world-change race (fixed)

**Symptom.** On master ec69162, `?e2e=travel` failed its leak check about once in five world changes. After unload 3
(International → Slums) the GPU held 113 buffers and 51 textures, against 33 and 26 after the other four: 80 buffers
and 25 textures too many, gone again after the next unload.

**Cause.** Between an 81 07 and its 06, the server still sends self-view creations under the old transport's view ids.
Seen live (`?trace`, 18 world changes):
- one view list came 71 ms after the 81 07 and 53 ms before the 06;
- it created the observer WebWatcher (view 197) and Agent Wilson (198) at their Slums spots;
- after our 05, the server created both again as views 222 and 223.

The server never deletes the old ids, because its views were reset with the transport. Before the fix the old ids
stayed in the entity store as ghost duplicates, each with its avatar model and textures, until the next unload's
`world.clear()`. Whether the leak check counted them depended on timing:
- the view list has to arrive while `teardownWorld` waits on `onSubmittedWorkDone`;
- the avatar has to load before the after-unload snapshot.

In that run the view list came 1 ms after the snapshot, so it passed. In the coordinator's run, three avatars' worth
(80 buffers, 25 textures) came in before it.

**Fix: a world generation** (`src/game/session.ts`):
- **`generation`** goes up at the 81 07, at the jack-out's 80 fe 00, and at every unload the host does
  (`bumpGeneration()` in `teardownWorld`, so also for character select, login and logout).
- **`acceptsViews()`** is false between an 81 07 and its 06 (`changing`) and after 80 fe 00 (`leaving`). While it is
  false, `play.ts` drops the self view lists and creation hints and counts them in `session.droppedViews`. The travel
  e2e reports the count under `leak.droppedViews`, and the log says it once per world change. The new world's
  creations come only after our 05, which is after the 06.
- **`token()`** marks work started for one world. Work that finishes after the world is left drops its result, and
  nothing of the old world is adopted by the next. Code reading found three places that needed it:

  | Place | What could be adopted after an unload |
  |---|---|
  | `loadNav` (also run by `ensureNav` while walking) | the old sector's nav, statics and elevator data, added to the next world |
  | `WorldObjects.addSector` | statics read across a `reset()`. It now checks its own `bySector` entry; door models would otherwise be drawn at old-world spots |
  | `FxRenderer` | a texture read still in flight at `dispose()`, uploaded into a dead renderer and never freed (a permanent leak). It is now dropped before upload |

**The leak check is stricter now:** after the first unload, buffers must match as well as textures, plus less than
1 MiB of growth. No settle wait was added.

**Tests** (`tests/session.test.ts`):
- views are refused between 81 07 and 06 and after 80 fe 00;
- a load started in the Slums that finishes after the 81 07 and its 06 is destroyed, while loads that finish in their
  own world are adopted;
- `bumpGeneration()` makes older tokens stale.

**Live results** after the fix (disposable server, `MXO_MOBS=world MXO_AGGRO=0 MXO_DEV_COMMANDS=1`): see "Leak fix
runs" below.

### Character select during the server's 30 s hold (fixed)

**Symptom.** `?e2e=pad` was started less than 30 s after an earlier run's session ended, and the run aborted with
`e2e.error: "no world session"`.

**Cause.** The HUD mounts before select and pings every 3 s (`src/ui/uia/hud.ts`). While the server still held the
character, the proxy refused each select with "already in use". It also answered each ping with "no world session".
`ProxyClient.next()` failed on any proxy error, so a select still running on the proxy was rejected by the ping's
error, and the retry loop gave up.

**Fix:**
- `next()` skips errors that answer a stray rpc or view (`isStrayProxyError`).
- The select retry in `enterWorld` (every e2e mode and normal play) uses `selectRetryable`: "already in use", and
  "no world session" after an in-use refusal.
- Tests in `tests/client-select.test.ts` use a fake WebSocket. A select resolves through two stray errors, and a
  select's own refusal still rejects.
- Live: every `?e2e=travel` run below started within 30 s of the previous page. Each select rode out 15 in-use
  refusals and the pings' errors in between, and was up after about 30 s.

### Leak fix runs (e196f19, one disposable server, `?trace`)

Every page was started less than 30 s after the previous one ended, so each select first waited out the server's hold.

| Run | Result | After-unload GPU, unloads 1–5 | Trips (ms) | Dropped view lists |
|---|---|---|---|---|
| `?e2e=travel` 1 | pass (base, 5 trips, respawn, elevator, leak) | 241.09 MiB, 33 buffers, 26 textures each time | 4,084 / 3,611 / 3,239 / 3,375 / 3,370 | 0 |
| `?e2e=travel` 2 | pass | the same | 3,943 / 3,470 / 3,728 / 3,377 / 3,243 | 0 |
| `?e2e=travel` 3 | pass | the same | 4,184 / 3,475 / 3,577 / 3,882 / 3,530 | 1 |
| `?e2e=relog` | pass: indoor 0 legs blocked, 0 retries; relayed 33/33; relog distance 0; observer deleted our view after 30.6 s; select pass | — | — | — |
| `?e2e=pad` | pass (select rode out 15 refusals over 30.3 s; the run that used to abort) | — | — | — |

- **Run 3:** the server's late view list came 5 ms after the 81 07, while `teardownWorld` was still waiting and 4 ms
  before the after-unload snapshot: the case the coordinator hit. It was dropped, and the snapshot was clean.
- **The trace** (`?trace`) listed nothing alive at the last unload in any run.
- **Evidence** (session notes, `session-evidence/`):
  - `leakfix-diagnosis.txt`: the log of the late creations before the fix;
  - `leakfix-travel-run1.json`, `-run2.json` and `-run3.json`, with run 3's drop log;
  - `leakfix-relog.json`.

### `?e2e=jackout` (final run, after the merge of master)

The base e2e passed first: nav, avatars, indoor with 0 legs blocked, select, relayed moves 34/34. Then:

| Step | Result |
|---|---|
| 80 fc 02 → the countdown panel | shown (`06-jackout-countdown.jpg`) |
| Server's 80 fd after the request | 31.6 s (29.9 s in an earlier run) |
| Back at character select | 31.9 s, the account's characters drawn as avatars (looks from `/dev/rsi`; `07-…`) |
| Select again until the server releases the character | 15 tries, 30.3 s; 33.3 s after the jack-out ended |
| Re-entered at | 17600, 495, 2700, Δ 0 from where we jacked out |
| Avatars after re-entering | pass |
| GPU at character select (no world, no HUD) | 242.24 MiB: 77 buffers 0.15 MiB, 39 textures 242.09 MiB (post chain) |

### Release after jack-out against closing the socket

Measured by retrying select every second (`tools/session-explore.ts`):

| Leaving by | Server finish | Character released after |
|---|---|---|
| Jack-out: 80 fc 02 … 80 fd, 80 fe 00, close | 30.17 s | 31.5 s after the close |
| Closing the socket | — | 30.8 s |

**Superseded.** These measurements were taken before the server's 6ea9f0b05. A jack-out now releases the character at once, and so does a proxy `deselect`, `logout` or closed WebSocket, which now send the quit. See [SESSION-RELEASE.md](../../docs/SESSION-RELEASE.md). What follows was true when measured: a proper jack-out did not release the character any sooner. `80 fe 00` sets the character offline in the database,
but the margin's in-use entry goes only when the world thread reaps the UDP endpoint after 30 s of silence.
`TeleportHandler.processGameFinish` says so: "the endpoint may linger until normal reap". The mxo-hd
character-creation doc records the same thing. A logout therefore costs the 30 s jack-out plus a 30 s wait before
that character can be selected again. See the server proposal below.

### `?e2e=create`

Margin 0a and 0c in the throwaway DB:

- Handle `Web789233`, trait 304, charId 4202.
- Created and in the world in 5.0 s, spawned at 17020, 495, 2693 (`?sector`: Sector 1/915).
- The self view's RSIDescription `0280114208c8003123000000000000` equals the new rsivalues row packed by
  `src/game/rsi-pack.ts`, which checks the packing against the server.
- The avatar was drawn.
- After a jack-out it is in the select lineup with its look.

### Regression

| Run | Result |
|---|---|
| `?e2e=relog` (final run, after the merge of master) | pass: indoor 0 legs blocked, 0 retries; relayed 49/49; relog distance 0; observer deleted our view after 30.1 s; select pass |
| `?e2e=create` (final run) | pass: `Web468527`, in the world in 4.2 s, self-view RSI = packed DB row |
| `?e2e=fight` (fresh DB, after the merge of master) | pass: indoor 0 legs blocked, 0 retries; fight pass; select pass |

## Character select

The auth reply lists handles and ids only. The margin gives a character's data, including its appearance, only by
loading it, which marks the character in use for 30 s. So the lineup takes looks from, in order:

1. the dev server's `/dev/rsi` (the rsivalues rows, packed as `PacketsUtils.getRSIBytes` packs them);
2. what this browser saw of the character in the world last time (its self-view RSIDescription, in localStorage per
   proxy URL and charId);
3. a marker.

The characters stand in a row at the origin, with the renderer's own lighting. Hovering a name steps that character
forward. Screenshots:
- `01-character-select.jpg`: WebRunner and WebScout;
- `07-select-after-jackout-3-characters.jpg`: the lineup after a jack-out, with the created character.

**Creation** (the Create… form):
- Fields: handle, first and last name, trait (the ten UI indexes mapped to TraitIDs, per
  CHARACTER-CREATION-PERSONALITY.md).
- It uses HeadlessClient's male appearance defaults. The female body and the clothing choices are not offered yet.

## The flaky indoor leg (fixed)

**Symptom:** in `?e2e=relog` / `?e2e=fight` the indoor walk sometimes reported `legsBlocked: 1`, blockedAt
`[18619, 495, 3947 → 18629, 3930]`, about 20 units short of the waypoint, with combat on or off.

**Reproduced offline:** `tools/probe-flaky-leg.ts` walks the e2e's route the way `walkTo` does (steps of speed × dt,
dt varied like timers) with every door open. From 17620, 495, 3093 (where the e2e starts its indoor check),
**48 of 48 runs** stopped at 18619.1, 495, 3947.5. No door stands within 600 units, so neither the door gate nor a
door state race was involved, and no mob was in a doorway.

**Cause:** `exitEdge` in `src/world/nav.ts`. Outdoor polygon 3 of Slums sector 915, region 5, has a south-east side made
of two nearly collinear edges: a wall piece (18387,3813 → 18527,3894, slope 0.5777) and a link piece to polygon 4
(18527,3894 → 18711,4000, slope 0.5771). The route's waypoint pair crosses the middle of the link piece. The wall
piece's line, extended past its end, is crossed a hair earlier than the link piece's, by far more than the 1e-6 tie
tolerance, so the wall won. The walker was refused at the edge and slid along it. Whether a live run hit this
depended on the exact start: where navSamples and the outdoor walk left us, and so the route's waypoints.

**Fix:** a crossing only counts for an edge whose segment holds the crossing point. An edge's line crossed outside its
segment is ignored, except when the walker already starts past that line (t ≤ 0), where it stays as the fallback.
After the fix:

| Check | Result |
|---|---|
| `probe-flaky-leg.ts`, entry and climb routes, 48 runs each from 17620,495,3093 / 17020,495,2693 / 17320,495,2693 | 0 legs short in 144 runs, top floor reached in every one |
| Unit test (`tests/nav.test.ts`, the two real polygons) | the link piece is crossed; walking into the wall piece is still refused |
| Live `?e2e=relog` (fresh DB, `MXO_MOBS=world MXO_AGGRO=0 MXO_DEV_COMMANDS=1`) | pass: indoor 0 legs blocked, 0 retries, gate 20 blocks / 6 passes, 10/10 `?sector` checks, relayed 33/33, relog distance 0 |
| Live `?e2e=fight` (fresh DB, same settings) | pass: indoor 0 legs blocked, 0 retries, fight pass |

**More robust e2e:**
- `walkTo`'s stuck counter now counts steps in a row. It used to count over the whole leg, so a long leg with a few
  slow frames could end early.
- When a leg stops short with no door near, the indoor check tries it once more and reports it under `retriedLegs`. A
  second miss still fails the check.

## Other fixes on the way

- **`AnimationPlayer.update(0)` after a cut.** The cut is `fade: 0`, so `fadeRate` is Infinity, and `0 × Infinity`
  gave NaN layer weights for good. A character drawn once with dt 0, as `avatarCheck` and `tick` do, then vanished.
  This hid the select lineup. Now covered by a test in `tests/chars.test.ts`.
- **`navCheck`** compares floors within a unit. The server prints `(int)floorY`, and 7199.996 is its 7200: the elevator
  test's terrace floor.

## Gaps

- **Character select looks** for a character neither the dev endpoint nor this browser has seen show the marker (see
  above and the server proposal).
- **Creation:** male defaults only. No appearance editor yet: the 16 appearance fields would need
  `StartingCharacterData.xml`'s choices.
- **Canvas snapshots** (`mxoPlay.snap`, `/__evidence/`) capture the world but not the characters. Character evidence
  uses the browser's own screenshots.
- **Loading Area:** drawn from its `.metr` (36 triangles) with a fixed camera; the retail LA effects aren't drawn.
- **Hardline upload and synchronize** (`80 c8 <booth> 04 / 08`) are wired to the booth menu but not checked by an e2e.

## Server proposal

**Release the character on a proper jack-out.** Done: the server in 6ea9f0b05, and the proxy's clean close in [SESSION-RELEASE.md](../../docs/SESSION-RELEASE.md).
- **What:** in `TeleportHandler.processGameFinish`, after `80 fe 00`, reap the client at once: mark it not alive
  (`client.Alive = false`) so `ViewVisibleThread` runs its cleanup on the next pass, which deletes its views for others,
  calls `SetOnlineStatus(0)` and `Store.margin.RemoveClientsByCharId`. Don't wait for 30 s of UDP silence.
- **Why:** a logout costs the 30 s jack-out plus another 30 s before the character can be selected again. Measured:
  31.5 s after a proper jack-out against 30.8 s after just closing the socket, so the jack-out buys nothing. Retail
  sent the jack-out finish after 30 s and let the player back in at once. A character-select screen that loads
  appearances could then use the margin without leaving characters in use.
- **Evidence:** `session-evidence/explore-jackout.jsonl` and `explore-close.jsonl`, and the `?e2e=jackout` row above
  (16 select retries over 32.4 s).
- **Optional:** a margin request (or auth field) with each character's appearance for the select screen, so a client
  can show characters it has never seen in the world without loading them.
