# Stage 8, lane B: missions and NPCs

**Status: the full mission e2e passes live on mxo-hd `ad8aa10bd`** (Courier twice, Welcome to the Matrix once, every
server step checked; numbers under "Live"). `?e2e=relog` passed on the same server. `?e2e=fight` and `?e2e=travel`
were not re-run: free space on C: fell to 2.6 GB (below the 4 GB stop line) before the last round, so live runs stopped.

The mission flow of the original, in the client's own layouts, over the server's real mission records:
contacts, the mission window (offers, details, confirm, accept, status, abort), dialogue, objectives with
waypoints, mission NPC and object uses, items, rides into generated mission floors, and the reward.

## Code

| Part | Code | Tests |
|---|---|---|
| Records, both directions: 80 94/95/96/97/98/99/9b/9c/9e/a0/a1/a2/a3/a6, 80 c7/c8 uses, 66, 81 17/19/8f/90/99, 5e mission items, own-view teleport / MissionKey / level up | `src/net/mission.ts` | `tests/mission-net.test.ts` (16) |
| Mission state per connection: contacts, offers, info, the active mission (phases, waypoints, goals, items), dialogue, NPCs with their trackers, hostiles created during a mission (Defeat targets), results and rewards, teleports, a step timeline | `src/game/missions.ts` | `tests/missions-state.test.ts` (5) |
| Contacts from the install's `resource/missions/definitions/sponsors.xml` | `src/game/contacts.ts` | `tests/missions-state.test.ts` |
| The windows (a .uia HUD module) | `src/ui/uia/missions.ts` | `tests/missions-ui.test.ts` (4) |
| HUD module registry (other lanes can use it) | `src/ui/uia/modules.ts`, small edits in `src/ui/uia/hud.ts`, `src/ui/index.ts` | |
| Shared "use" hook for mission NPCs / objects and props (lane D) | `src/world/interact.ts`; `ObjectIndex.elevatorDoorsNear` in `src/world/objects.ts` | `tests/missions-ui.test.ts` |
| Page mount: state, server teleports, E, the e2e | `src/game/mission-mount.ts` (one `mountMissions` call in `play.ts`, plus the `?e2e=mission` branch) | |
| `?e2e=mission` | `src/game/mission-e2e.ts` | live |
| The e2e's site rules: elevator candidates, shafts, the server's leave rule (MissionExit) | `src/game/mission-site.ts` | `tests/mission-site.test.ts` (6) |
| Whole-page evidence snapshots for the e2e (the 3D frame with the HUD's DOM painted over it, JPEG to the evidence route) | `src/game/page-snap.ts`; a `frame` option in the `mountMissions` call | `tests/missions-ui.test.ts` (background boxes) |
| Offline preview of the windows | `hud.html` + `mxoPreview.missionDemo(stage)` (`src/game/mission-demo.ts`, synthetic records) | |

Probe (read-only, prints only): `tools/probe-mission-uia.ts` dumps the widget trees of the mission layouts.

## The client's layouts and strings

| Window | Layout (rid) | What it shows |
|---|---|---|
| Contacts List | `MissionContact.uia` (6a000001), rows from `ContactListItem.uia` (020000a2) | The org contacts the intro-state mask allows (bit org−1; margin 02, replaced by every 80 a2), then neighbourhood contacts whose list the player has had. Portrait (`face` rid from sponsors.xml), name (`name-id`), org, code. **Call** asks an org contact (80 94) |
| Offers | `MissionSelection.uia` (02000008) | The contact's portrait, name and intro line (`intro-text-id`), the offers under "Critical Missions" / "Standard Missions" (the plot flag of 80 96), the selected mission's description (80 98 → 80 99). Its Accept button (`MSPr`) opens the confirm page |
| Confirm | `MissionMoreInfo.uia` (02000029) | "Confirm your mission parameters and download when ready.", "Distance to first location: %I meters" (80 99's distance), the description; Accept (80 9b) / Decline |
| Status | `MissionStatus.uia` (02000009) | The contact, the title; Status (the phase's briefing, waypoint distances), Objectives (this phase's goals, done ones ticked, distances to their NPC), Log (accept, briefings, goals, dialogue, items); Abort asks "Are you certain you wish to abort your current mission?" then sends 80 a6; the Objectives check shows the tracker |
| Tracker | `MiniObjectives.uia` (020000bc) | This phase's open goals with distances; "Goals for this area are complete…" when the operator says so |
| Dialogue | `Compass.uia` root `Transient_Frame` (action `ChDP`, like the chat's own popup) | 80 a1 lines queued: portrait (the record's image rid), speaker (its text, else its name id, else the mission contact), the line (or the client string it names). Click to go on; otherwise 4 s + 55 ms a character (ours) |
| NPC / object menu | `PopupMenu.uia` (020000a1) | Talk / Get / Give for a mission NPC (Get with `GiverActiveTracker`, Give with `TakerActiveTracker` or a mission item held), Open / Hack / Take for mission objects. Opened by clicking the target window's name; **E** does the default use (the open goal's Get / Give, else Talk) |
| Summary, prompts | `MessageBox.uia` (02000098) | 80 a2: "Mission Completed!" / "Mission Failed!", "Payment: … info, +… XP", "Leave the area now!"; the abort question; the server's 81 8f prompts (answered with 81 90) |
| Loot | `Container.uia` (0200004b) | 81 19: the container's title string and items; Take All (81 17), Close |
| Level up | `EventMessage.uia` (c00000e7) | Blinks beside the compass after the own-view level-up update; the dialogue shows "You gain a level…" (0x60000089). Clicking opens the character window (lane A owns allocation) |
| World markers | DOM overlay | Each waypoint (diamond, distance in the client's font) and each open goal's NPC, projected with the renderer's view-projection |

Client strings used: `src/ui/uia/missions.ts` `STR` (Call 0x01000119, Abort 0x010003c2, Contacts List 0x020000f3,
Critical/Standard Missions 0x020000cd/ce, No missions found 0x020000d4, Distance to first location 0x26000017,
Confirm 0x02000107, Mission Completed!/Failed! 0x7c00000f/1e, Payment 0x0200010a, Leave the area now! 0x2600000a,
abort question 0xaa0000bd, Talk/Get/Give/Open/Hack/Take 0x01000031/46/35/33/47/1b …).

## Protocol notes

All layouts are mxo-hd's writers (read-only reference) and are unit-tested with synthetic bytes:

- **Own-view teleport** `02 00 01 1c <id> <sector u16> <region u16> <polygon u16> <yaw> <x y z f32> <time u32>` in a view
  list: sent by a mission building's elevator ride, the floor panel and `?tp`. play.ts already takes the position
  from the own view; the mount then drops the old floor's nav polygon and sends the position back. A panel ride's
  `81 42` ding is left to play.ts.
- **Elevator doors** (goids 417/419): using the street door (80 c8 <door> 03 00) on a generated site rides up after 2 s
  (operator line "I've hacked into the elevator control system…"); the mission floor's door (the 80 9e waypoint's
  door static) rides down and, with the goals done, ends the phase.
- **Mission items**: `5e <slot> <goid> <element> <instance u16> <key|0x80> 01 00`; Give is offered for an NPC whose
  MissionKey matches.
- **80 a2** carries the info and XP; 80 e6 (type 2), 80 e5 and 80 e4 follow; a crossed level sends the own-view
  level-up update and the 2e line 0x60000089.

## Live

Server: disposable mxo-hd `ad8aa10bd` (`--repo .local/src-ad8aa10bd`, `MXO_MOBS=world MXO_AGGRO=0 MXO_DEV_COMMANDS=1`),
label `web3`, proxy 5193, vite 5183, 2026-11-25 08:00 to 08:22 local. Character WebRunner (seeded level 10).
Run: `play.html?e2e=mission&snap` (`&mission=<title>` for another of Tyndall's); the result is in
`window.mxoPlay.state.e2e.mission`, with the step timeline (`steps`, ms since the start) and the legs walked or placed.

**Run A: Courier, fresh DB: mission pass, 67.8 s.**
**Run B: Courier, with a mission restored at login: mission pass, 67.2 s.** The e2e aborts the restored mission first
(80 a6, then 80 a2 status 8 in 91 ms, own-view MissionKey cleared), then:

| ms | Step |
|---|---|
| 4551 to 4620 | 80 94 (org 1), 80 95 (Tyndall, 2 offers), 80 96 "Welcome to the Matrix" (critical) and "Courier", 80 97 |
| 4620 to 4681 | 80 98 index 1, 80 99 "Carry a data disk between two Zion couriers.", first location 142 m |
| 7125 to 7225 | 80 9b, 80 9c (instance 48, template 20001), 80 a3 phase 0, 80 9e waypoint (door 0x4be00002), 80 a0 "Talk to Leto", own-view MissionKey |
| 18720 to 20887 | street-floor elevator door 0x4be00380 used (80 c8 ... 03); operator line "I've hacked into the elevator control system..." 21 ms later; own-view teleport to the mission floor 2,168 ms after the use; the waypoint switches to the floor's door 0x4be0022f; the phase's `<enter>` line |
| 29096 to 29508 | Talk (80 c7 ... 09): 80 a0 1 done in 38 ms, goal 2 opens; Get (... 0d): 5e mission item 6831 slot 1, 80 a0 2 done in 72 ms; "Goals for this area are complete" (80 a1 string 0x2600000c) |
| 36759 to 38978 | the floor's door: ride down in 2,096 ms; 80 a3 phase 1 (Neris, another generated site) |
| 45103 to 55605 | ride up (2,050 ms); Talk (78 ms); Give (... 0e): 5f item removed, 80 a0 2 done (74 ms), the `<complete>` line "The disk arrived safely. Thank you, WebRunner." |
| 62771 to 64915 | ride down; 80 a2 status 0: 4,040 XP, 6,300 info, 58 s; 80 e6 +4,040 (type 2); 80 e5 exp total; 80 e4 info 13,600; MissionKey cleared; summary box shown |

Windows checked on the page in both runs: Contacts List, MissionSelection, MissionMoreInfo, MissionStatus (after the
accept), the MiniObjectives tracker, the summary MessageBox. Walking: nav-mesh routes inside the generated floors
(3.6k to 6.8k units walked per leg); the street legs end with a placement where the route gives out.

**Run C: Welcome to the Matrix (`&mission=Welcome%20to%20the%20Matrix`): mission pass, 47.9 s, and the whole page's
e2e pass** (nav, avatars, indoor, save, observer relay). An authored interior (no elevator; reached by placement),
three Talk goals and a Defeat goal:

- Each Talk answered in 73 to 93 ms with the NPC's own line and the operator's (80 a1 with the speaker's name, then
  0x26000014's), shown one after another in the dialogue popup; the area's `<near>` line came on arrival.
- "Kill the simulacrum" names nobody: its NPC (Watchman, hostile, no MissionKey) was found by the new fallback
  (`MissionState.npcFor`: the hostile created since the accept nearest the mission's own NPCs). Targeted, engaged
  (`?weaken 30`), 80 a0 3 done 180 ms later; then 81 19 (loot, 0 items), 80 e6 +1,175 type 1 (the kill's XP).
- Leaving the area (70 m from the waypoint): Tyndall's `<finish>` line (speaker id 0xb4000031), 80 a2 status 0:
  49,500 XP, 105,000 info, 34 s; 80 e6 type 2, 80 e5, 80 e4.

**`?e2e=relog`** (same server, after run A): pass.

**Base checks inside `?e2e=mission`** (they run before the mission): run C passed; A and B failed on checks outside
this lane. A: the observer's last relayed position was a nav-sample spot 1,935 units from the client's final one
(observer lag; the same build then passed `?e2e=relog`). B: the character had been left on an upper floor by an
earlier `?e2e=relog` and a manual test in the same DB, so the spawn walk ended on a stair edge (5.97 above the floor)
and the observer saw no updates. On a fresh DB the spawn is beside the observer at Mara.

**Fixed during these runs:**
- The status window didn't replace the Contacts page after the accept when the tab was in the background: the HUD
  re-renders on an animation frame, which a hidden tab never gets. The module now renders on accept and end.
- A goal's dialogue was read before its 80 a1 records were handled (they arrive as separate records after the 80 a0).
- Defeat goals whose text names no NPC timed out (above).
- Evidence: play.ts's `snap` saves the WebGPU canvas only (1.3 MB JPEGs, no windows). `page-snap.ts` paints the HUD's
  DOM (sprite backgrounds, bitmap-font canvases, text) over the frame: about 110 KB a page.

Evidence (notes folder `s8missions-evidence/`, not the repo): `00-contacts-list-tyndall.jpg`,
`01-mission-selection-details.jpg`, `02-mission-more-info-confirm.jpg`, `03-mission-status-accepted.jpg`,
`04-phase{0,1}-mission-floor-dialogue.jpg`, `06-phase{0,1}-goals-complete-tracker.jpg`,
`07-mission-completed-summary.jpg` (run B) and `welcome-to-the-matrix-*.jpg` (run C: the same windows, the Talk
dialogue popup, the Defeat done, the summary). Both show the HUD over black: the frame was painted under the page's
own background until the last fix (`page-snap.ts` now draws it in the canvas's place in the paint order, checked on
the page afterwards; no mission run since, because of the disk stop). The older `*-tyndall-courier.jpg`, `*-147m.png`, `04-phase0-leto-...`, `05-phase0-elevator-...`,
`06-phase1-neris-...` and `07-...-6300-info-4040-xp.jpg` are page screenshots from the previous agent's run on
`93bd36ca4`.

## Mission e2e on 36db113aa: generated elevators and leaving the area

**Problem** (verify runs on `a70a7ff96`, notes `verify-a70a7ff96/mission-run{1,2}.json`): the e2e looked for the lobby car
within 800 units of the briefing's area point. That point is the lobby door's row in the server's data files, and
`MissionSites.InShaft` notes that some ids sit on two rows (2800100d at 28800, 545, 14700 and at 27800, 545, 13700). The
car the server actually uses (its measured witness) is at 28500, 545, 14400, 990 units from the 27800 row. The e2e found
no shaft, placed the character beside Leto and Neris without a ride, and then walked out to 70 m from the street
waypoint. That spot was only about 56 m from the floor car, so `MissionExit.IsOutside` (6,000 units, in 3D, from the
floor car and from the lobby car) never fired. The fixed 25 s wait for the next briefing also counted the walk itself,
and run 1's 80 a2 came 245 ms after it ran out.

**Fix** (`src/game/mission-e2e.ts`, new `src/game/mission-site.ts`):
- **Ride up.** Candidate doors are the elevator doors (goids 417 / 419) within 2,500 units of the area point or of any
  80 9e waypoint of the phase, at the lobby height. A door that a waypoint names comes first; this is the street
  guidance, which names the car once the player is in the lobby. The e2e stands at each door and uses it (80 c8 … 03).
  Only the site's own car gets the operator's elevator line (`MissionElevatorTrips.Choose` checks the lobby key and a
  height within 200), so the first door that answers is the one to ride. Live, the first candidate answered every time.
  The client's door statics stand 145 units below the server's rows (lobby car y 0 against 145; floor door 800 against 945).
- **Ride down** with that shaft's door on the current floor; next in line are the door the waypoint names, then the
  nearest door. For a floor reached by a ride, the ride down is what counts as leaving (`HasGeneratedDeparture`). The
  next 80 a3, or the 80 a2, came 5.5 to 8.4 s after the leave started.
- **Leaving with no ride** (authored interiors, street-floor sites, or a ride that didn't end the area): the reference
  points are the area points, every waypoint of the phase, the shaft's doors and the ride points. The e2e goes to the
  first spot that is at least 6,000 + 1,500 units (3D) from all of them, and is placed there if the walk falls short.
- **Waits** are on server events: the next 80 a3 or 80 a2 after the leave, with a 90 s ceiling (15 s after a ride down
  before falling back to walking out).
- **Pass** also needs a ride up and down on every phase whose NPC stands upstairs, when the area point has an elevator.
  Authored interiors (no elevator there) are still reached by placement, as before.

**Live** (disposable `36db113aa`, `--repo .local/src-36db113aa`, label `web3`, proxy 5193, vite 5183, 2026-11-25
11:36 to 12:05). Each run except the last two was on a fresh server. All Courier sites were generated elevator sites.

| Run | Mission | Sites (server log) | Result |
|---|---|---|---|
| 0 | Courier | SlumApt 945 (lobby 7306e04b), SlumApt 6145 (lobby 5101f002) | pass, 60.4 s; ride up/down 2.0–2.1 s each, first candidate |
| 1 | Courier | **Office 2145, the building that failed before** (floor 1800100d, lobby 2800100d at 28500, 545, 14400; area point 28800, 545, 14700), GenericApt 1745 | pass, 59.8 s |
| 2 | Courier | Office 1345 (2000100d, same building), GenericApt 1745 | pass, 65.9 s; then `?e2e=relog` on the same server: pass (relogDistance 0) |
| 3 | Courier | Office 2145 (same building), GenericApt 1745 | pass, 59.9 s |
| 4a | Welcome to the Matrix | authored interior at 2495, no elevator | mission completed, but the e2e failed it: the first form of the upstairs check didn't allow for authored sites. Fixed (see Pass above) |
| 4b | Welcome to the Matrix | same | pass, 52.0 s; walked out from 1,479 to 7,341 units from the nearest reference; 80 a2 came 376 ms later |
| 4c | Courier (same server as 4b, final code) | Office 1345, GenericApt 1745 | pass, 65.4 s |

Runs 0 and 1 to 3 ran before the final pass-rule change. That change only relaxes the check for sites with no
elevator, and run 4c repeats Courier on the final code. Every run also passed the page's base checks. The area point
was 28800 in every run here, not the 27800 row that failed before. The unit tests cover the 27800 case: a car 990 units
away is the first candidate. Summaries: notes folder `missione2e-evidence/`.

## Gaps

- **Not exercised live:** mission objects (Open / Hack / Take on computers, safes and boxes: the menu and 80 c7 uses are
  built and unit-tested), Escort / Protect (FollowActiveTracker is read; nothing drives it), Upload / Search / Put / Use
  goals, a loot window with items (81 19 came with 0 items), and level-up feedback (no level was crossed: the seed's
  XP is already past level 10's). Tyndall offers a level-10 Zion character only Welcome to the Matrix and Courier; the
  other mission files (469 in `data/missions`) need other contacts, levels or neighbourhood contacts. Next: a run per
  goal type with `?e2e=mission&mission=...` on a character set up for it.
- **Defeat targets are a guess** (the hostile created since the accept nearest the mission's NPCs, within 40 m): the
  server sends nothing that links a goal to its NPC (Server proposal 1). An ambient mob spawned closer than the
  mission's own hostile would be picked instead.
- **Contacts List header:** `Msn_Image_BusinessCard` sits over the start of "Contacts List" (both where the layout puts
  them; the original's text offset for that label isn't known).
- `?e2e=fight` and `?e2e=travel` not re-run on `ad8aa10bd` from this branch (disk stop line). This lane's play.ts edits
  are the mount call (now with a `frame` callback) and the `?e2e=mission` branch; neither mode goes through them.

- **Neighbourhood contacts can't be called.** No capture has an 80 94 for a neighbourhood contact, and the server
  answers only org contacts; their list comes from using them in the street (80 c7 … 02). The Contacts List shows
  the ones met and their last list.
- **Contacts List fields:** `Label_Number` and `Label_Local` have no known source; the list shows the contact's code
  and "Neighborhood".
- **Difficulty and time** buttons of MissionSelection stay disabled: the server echoes the difficulty and ignores it.
- **Dialogue pacing** and the popup's place over the compass are ours (the layout's rect runs off an 800×600 screen).
- **Waypoint art**: the retail in-world waypoint marker isn't a .uia widget; a diamond stands in.

## Server proposal

1. **Mark a mission's hostile NPCs, or say which NPC a Defeat goal wants.** What: a dev-only command (for example
   `?missionnpcs`, listing the active mission's spawned NPC views with their goals), or the retail marker if a capture
   ever shows one. Why: `Mob.cs` gives hostile mission NPCs no MissionKey (on purpose: with it the client stayed locked
   in close combat) and 80 a0 carries only the text, so the client can't tell "Kill the simulacrum"'s Watchman from an
   ambient mob; the e2e and the tracker's distance use a proximity guess. Evidence: run C above; the creation
   attributes in `hds/world/Structures/Mob.cs` (lines 510 to 570 at `ad8aa10bd`).
2. **Neighbourhood contacts' lists over 80 94** (already a gap): no capture shows it, so no change is proposed until one
   does; listed so the next agent doesn't re-investigate.
