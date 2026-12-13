# Nightwire introductory playtest

**12 December 2026 · Desktop browser · Third-person camera**

I completed Tyndall's first three critical missions using private copies of Nightwire. The character began at level 1 in Uriah with the live character's appearance, equipment and abilities. I used the normal game controls and consulted the game data to check routes when the UI stopped giving useful directions. Progress carried over between builds. The hosted character stayed at level 1 with 0 XP.

**The Internuncio took two passes.** With normal street encounters, Bell Janet and Bell Madonna repeatedly pulled Nightwire into combat near the hardline and the railing west of Campbell. I reproduced immediate reentry, then verified that a successful withdrawal gave Nightwire time to run. Nearby groups could still catch up after five seconds. I used a separate private server with automatic NPC attacks disabled to isolate the delivery, the reconnect and the reward. Hosted encounters stay enabled.

## Progress

| Event | XP gained | Info gained | Level after event |
| --- | ---: | ---: | ---: |
| Watchman and loot | 536 | 270 | 2 |
| Welcome to the Matrix | 5,500 | 21,000 | 3 |
| Angol and loot | 917 | 1,220 | 3 |
| Exile Extermination | 448 | 1,890 | 3 |
| The Internuncio | 22,000 | 31,500 | 4 |

Nightwire started with 1,000 Info. After the delivery the private database showed **29,401 XP, 56,880 Info and 300 health**, with one completion of each mission. Tyndall offered **Network Tampering** and **Courier**. I opened Network Tampering for review and left it unaccepted.

The Exile Extermination row records the earlier run. Its reward now uses the level 3 reference from two archived completions, which gives 11,000 XP and 31,500 Info at that level. The Internuncio uses the archived level 4 reference, so the level 3 run earned 22,000 XP. Existing players received no retroactive adjustment.

## Street encounter follow-up

I staged a private level-3 Nightwire at Achan North with 17,953 XP, the first
two mission receipts and automatic attacks enabled. I called Tyndall, accepted
The Internuncio, went north past the raised road, turned east and ran south
to the entrance. Nightwire opened Campbell’s door with all 250 HP. I then
deliberately stopped beside Bell Madonna. She started interlock, landed a
24-point hit, and Bell Janet stayed out. Withdrawal succeeded in round four
and Nightwire escaped. This pass checked the street and entrance only.

Through level 6 the default street gang radius is 4 m. The same enemy must
remain in view and in range for two seconds. There is a 4 m buffer around the
hardline arrival spot on that floor. Leaving the street enemy's sight or
getting over 10 m away breaks a pending pursuit. Mission actors and player
attacks keep their normal combat rules. Detection grows by 2 m per level
from 7 through 10 and the delay falls by half a second per level. The
normal group response resumes at level 7.

## Early payout checks

The first three jobs use recorded reference levels. The next four use
playtest values because the guide describes the missions without their
payouts. I ran each of those four jobs on a separate test character. Each
completed its objectives, sent the expected summary and XP message, recorded
one completion and cleared the active mission.

| Mission | Starting level | XP | Info |
|---|---:|---:|---:|
| Network Tampering | 4 | 22,000 | 42,000 |
| Computer Crackdown | 5 | 44,000 | 42,000 |
| The Potential | 5 | 33,000 | 52,500 |
| Transcendence | 6 | 44,000 | 63,000 |

These automated checks assist travel and combat. They verify payouts and
completion, while the browser replay above tests street pressure. The
seven-job projection with just the Watchman and Angol gains ends at level 6
with 182,953 XP. I also checked repeat Courier deliveries across a level-up.
After reconnecting with the disk, the character earned 5,500 XP and 10,500
Info at level 3, then 8,250 XP and 14,000 Info at level 4. Extra handoffs
left both saved balances unchanged.

## Before inviting more players

1. **Replay the delivery from pickup to drop-off with street encounters enabled.** The approach to Campbell now passes. From the west, the short route ends at a railing. The marker can still switch to a direct bearing when an area is outside the loaded navigation data.
2. **Replay Crow and Watchman from a fresh start.** Verify Tab selects Watchman when the objective is open and reachable, G engages, and the player can change tactics. Automated tests cover ordering and blocked interactions. The original fight took 18 rounds.
3. **Try a physical phone.** Browser checks at 390 × 844 and 844 × 390 covered the touch HUD, Tyndall, Review, rotation and the nine-floor picker. Verify long dialogue, the 23-floor picker and angled movement through narrow doors on hardware. The camera can still tuck against the avatar near a wall.
4. **Time a reconnect.** Refreshing in the world can keep a previous character session locked for roughly 30–45 seconds. The client retries automatically. A reconnect after picking up the statue retained it and highlighted floor 1 in Campbell's building.

## Reproduction and regression checks

| Area | What happened | Verification |
| --- | --- | --- |
| Uriah arrival | The hardline blocked the follow camera. | A fresh level-one test character appears in full beside the booth. V switches both ways. The training room showed Nightwire in third person. Open contacts opened Tyndall's contact list. |
| Street boundary | Walking east stopped around X 41999.5, Z 25631.8 without a visible obstacle. | Loading neighboring sectors on entry let Nightwire cross and reach the first building. The automated test also checks that a real wall still blocks movement. |
| First apartment | E could reach Crow through a closed door. Dialogue lost its last lines. | Added door checks, a shared action prompt and wider scrollable text. Closed and open doors were retested in the second building. Repeat Crow's exact interaction on the next fresh run. |
| High-rise elevator | The destination was below the visible part of a 23-floor list. | Selecting Floor 5 · Mission took Nightwire to Angol. The revised picker puts the mission and current floor first. On return, Floor 5 (here) appeared at the top. |
| Combat and loot | Watchman's defeat appeared alongside a loss and raw result flags. Take All left an empty loot window. | The next encounter reported hits and double hits. Taking Angol's loot credited 1,220 Info and closed the empty window. |
| Office floor | Leaving Angol's office westward could drop the player from floor 5 to floor 4. | In sector 1334, walk west from X 48504.6, Y 2095 at Z 20620–20780. All 11 sampled paths fell before the fix and stayed at Y 2095 after it. A second browser walk returned to the same floor-5 elevator, then the street. |
| Courier handoff | A new briefing pointed across town before Nightwire had left the fourth floor. | I picked up the statue from Campbell, reconnected, followed the recommended floor back down and gave the statue to Gagarin on floor 6. Tests cover keeping guidance until the player reaches the street after completion. |
| Landscape HUD | Calling Tyndall scrolled the whole HUD upward by 78 pixels. | After the fix, Call and Review both kept the 374-pixel mission window within the 390-pixel viewport. |

The follow-up verification covered 574 browser-client tests and 260 targeted server tests. The published HTML, JavaScript, CSS and WebAssembly matched the local build byte for byte. The hosted world server and both mission files also matched their local checksums.

## Final hosted build check

All 579 browser-client tests passed. On a private server, I logged in, entered
Uriah, moved, accepted Welcome to the Matrix and logged out. The first run
revealed that the server's initial heading turned the camera into the phone.
After the fix, I returned the private character to the starting position and
re-entered the world. The avatar stayed visible in third person without any
movement. The hosted Nightwire remained offline at level 1 with 0 XP.

| Response bodies measured once each | Before (bytes) | After (bytes) |
| --- | ---: | ---: |
| Page, three startup scripts and stylesheet | 1,061,571 | 369,450 |
| Asset index | 6,722,318 | 1,122,627 |
| Total | 7,783,889 | 1,492,077 |

The six responses used 80.8% fewer bytes with compression enabled. The
measurement excludes the intro, WebAssembly binary, worker scripts and
streamed world data. It measures neither frame rate nor time to enter the
world. The client also reuses the downloaded index across workers and
skips hidden 3D frames during hosted login.

For future deployments, preserve the index size on HEAD requests and serve
byte ranges without compression. Whole-index GET requests can use gzip.
I compared the full decoded index and bytes 512–1535 of the index and
`props.pkb` with their source files. Both ranges returned HTTP 206 and
matched. The public page, main script, stylesheet and WebAssembly matched
the build. The public login controls were enabled at 1280 × 720 and
390 × 844. The intro played at the smaller size. Physical mobile devices
and concurrent player capacity still need testing.

### Hosted character creation

From `web`, set `MXO_INSTALL` to the same install served to players and run
`npx vite-node tools/prebuild-creation.ts`. The tool verifies the choices,
labels, traits and preview bytes and writes a content-addressed JSON file
under `.local/`. Keep generated game data out of Git. Serve that file on
the game host and set `assets.creation` in `mxo-config.json` to its URL,
such as `/assets/creation-<hash>.json`. Regenerate it when the install changes.

The client checks the catalog version and the two resource locations in
the existing install index. If the catalog fails to load or validate, the
client reads the original install. The 3D preview loads independently.
Check the `mxo:creatorStart`, `mxo:creatorForm` and `mxo:creatorPreview` performance
marks to distinguish time to edit from time to see the first model.
