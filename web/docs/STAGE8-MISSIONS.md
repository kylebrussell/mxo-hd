# Stage 8, lane B: missions and NPCs

**Status: in progress.** Everything below the "Live" heading is filled in from the live runs.

The mission flow of the original, in the client's own layouts, over the server's real mission records:
contacts, the mission window (offers, details, confirm, accept, status, abort), dialogue, objectives with
waypoints, mission NPC and object uses, items, rides into generated mission floors, and the reward.

## Code

| Part | Code | Tests |
|---|---|---|
| Records, both directions: 80 94/95/96/97/98/99/9b/9c/9e/a0/a1/a2/a3/a6, 80 c7/c8 uses, 66, 81 17/19/8f/90/99, 5e mission items, own-view teleport / MissionKey / level up | `src/net/mission.ts` | `tests/mission-net.test.ts` (16) |
| Mission state per connection: contacts, offers, info, the active mission (phases, waypoints, goals, items), dialogue, NPCs with their trackers, results and rewards, teleports, a step timeline | `src/game/missions.ts` | `tests/missions-state.test.ts` (5) |
| Contacts from the install's `resource/missions/definitions/sponsors.xml` | `src/game/contacts.ts` | `tests/missions-state.test.ts` |
| The windows (a .uia HUD module) | `src/ui/uia/missions.ts` | `tests/missions-ui.test.ts` (4) |
| HUD module registry (other lanes can use it) | `src/ui/uia/modules.ts`, small edits in `src/ui/uia/hud.ts`, `src/ui/index.ts` | |
| Shared "use" hook for mission NPCs / objects and props (lane D) | `src/world/interact.ts`; `ObjectIndex.elevatorDoorsNear` in `src/world/objects.ts` | `tests/missions-ui.test.ts` |
| Page mount: state, server teleports, E, the e2e | `src/game/mission-mount.ts` (one `mountMissions` call in `play.ts`, plus the `?e2e=mission` branch) | |
| `?e2e=mission` | `src/game/mission-e2e.ts` | live |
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

(pending: the native QA lock was held while this was written)

## Gaps

- **Neighbourhood contacts can't be called.** No capture has an 80 94 for a neighbourhood contact, and the server
  answers only org contacts; their list comes from using them in the street (80 c7 … 02). The Contacts List shows
  the ones met and their last list.
- **Contacts List fields:** `Label_Number` and `Label_Local` have no known source; the list shows the contact's code
  and "Neighborhood".
- **Difficulty and time** buttons of MissionSelection stay disabled: the server echoes the difficulty and ignores it.
- **Dialogue pacing** and the popup's place over the compass are ours (the layout's rect runs off an 800×600 screen).
- **Waypoint art**: the retail in-world waypoint marker isn't a .uia widget; a diamond stands in.

## Server proposal

(none yet)
