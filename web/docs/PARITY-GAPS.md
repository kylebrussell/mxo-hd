# Web client parity gaps against the stock 7.6005 client

What a player can do in the stock client that `play.html` can't do yet, by area, ranked by how much each gap gets in the
way of a new player's normal session: log in, chat, get and run a mission, buy and sell, equip, train, travel.

Audit of 2026-11-30 on `master` fb5c84b06 (lane OpusWebParity). Sources:
- **Stock behaviour:** the server's RPC dispatch (`hds/world/Client/RpcManager.cs`), `docs/CLIENT-ACTIONS.md` (every client
  RPC with its client.dll function), the NativeQa modes' step lists (`tools/NativeQa/Modes/*`, which quote the stock UI's
  text), `docs/PVP.md`, and the install's own layout list (`rezmap.lta`: every `.uia` the stock client ships).
- **Web client:** `web/src/ui/**`, `web/src/net/**`, `web/src/game/**`, `docs/STAGE8-*.md`.

**Impact:** H = a new player meets it in a normal session; M = an everyday feature outside that path; L = occasional.
**Effort:** S = a day or less (records exist or are tiny, one stock window); M = a new stock window and a few records;
L = several windows, long records or new install parsing.

## Ranked gaps (work order)

| # | Gap | Area | Stock client | Web client today | Impact | Effort | Server |
|---|---|---|---|---|---|---|---|
| 1 | **Subway map** | Travel | Use a subway car (`80 c7 … 02 00`) → `81 3a` opens `SubwayMapUI.uia` at the station, client answers `81 3d`, `81 3e` counts down from 60, pick a station `81 3c <world> <line> <connector>` (from the district `.metr` NETS chunk), Cancel / time-out `81 3b`, "missed it" line | Nothing: `81 3a` is ignored, the car does nothing | H | M–L | ready (`SubwayHandler`) |
| 2 | **Duel challenge answer** | PvP | `51` pops a Yes/No dialog; Yes/No send `52 <challenger> <accept> <reason>`; `53` refusal ("too far away"), `55` duel begins, `56` result lines | `/duel` sends the challenge, but an incoming `51` is not parsed: a challenged web player cannot accept or decline | M | S | ready (`DuelHandler`) |
| 3 | **`/pvp` flag and its indicator; `/stuck`** | PvP / movement | `/pvp` sends `81 9e`; the client prints "You are now susceptible to PvP." / "You are no longer susceptible to PvP." when its own `ConditionStateFlags` bit 0x01000000 flips; `Player_PVP_Flag` shows it. `/stuck` sends `81 55` | No `/pvp`, flag always hidden (`hud.ts` hides `Player_PVP_Flag`); no `/stuck` | M | S | ready (`PvpFlag`, `ClientActionsHandler.Stuck`) |
| 4 | **Collectors** | Economy | Use a collector NPC → `81 15`/`81 13`/`81 14` open `collector.uia`; Exchange `81 16 <set> <prizes>`; close `81 17` | Nothing | M | M | ready (`CollectorHandler`) |
| 5 | **Mail** | Social | Phone > Email: `MAIL_Your_Mail.uia` inbox (`81 ea` headers, `81 f0` read, status `81 f4`/`81 f6`, delete, Take All `81 fc`), `MAIL_Compose_New_Msg.uia` (`81 e5` with long-string chunks `81 ab`/`81 ac`, Info and item attachments), new-mail notice `81 ed` | Nothing | M | L | ready (`MailHandler`) |
| 6 | **Marketplace** | Economy | Hardline / Loading Area: Browse `81 24` → pages, buy / de-list `81 26`, Selling `81 29` → `81 2a`, list an item `81 2b` (+ fee, `81 2c`), `InGame_MarketplaceCommon.uia`, `Marketplace_Sell_Dialog.uia` | Nothing (vendors only) | M | L | ready (`MarketPlaceHandler`) |
| 7 | **Moods** | Emotes | `/mood <name>` sends `35 <id>`; posture/expression from the own view `02 00 01 01 00 <id>`, others see it | `moodRecord` exists but is unused; no `/mood` | L | S | ready |
| 8 | **Player Info** | Social | Radial > Info on a player: `81 92` → `81 93` (full name, crew, faction, trait, conquest) + `81 98` background in `InfoPanel_Player.uia`; own background edited in `EditBackground.uia` (`81 96`, long strings) | Nothing | L | M | ready |
| 9 | **Death and reconstruct window** | Combat | `ReleaseTimer.uia` on death with the stock Reconstruct action (`81 4c`) | A plain "Respawn" art button on the Player window (works: `81 4c`, Loading Area, picker) | M | S | ready |
| 10 | **Stock hardline windows** | Travel | Booth menu, `InGame_HardlineSelection.uia` (in world), `LoadingArea_HardlineSelection.uia` (Loading Area) | Done: the booth menu in `PopupMenu.uia`, both selection windows, the Loading Area's tabs and "Jack into the Matrix", the exit prompt in `MessageBox.uia` (`ui/parity/hardline-*.ts`); the HTML panel is the fallback without them | L | M | ready |
| 11 | **Team Find / Seek** | Social | `MissionTeamFind.uia` / `MissionTeamAdvancedFind.uia`: seek `80 91`, find seekers `80 92` | Done: Seek (`80 91`, the client's own lines, the button highlighted while seeking) and Find in `MissionTeamFind.uia` (own-level search on opening, rows from `MissionTeamFindListItem.uia`, Invite) and `MissionTeamAdvancedFind.uia` (`ui/parity/team-find*.ts`) | L | M | ready |
| 12 | **Split quantity dialog** | Inventory | Right-click a stack: `PopupMenu.uia` "Split Quantity..." opens "Choose Amount" (`DepositWithdraw.uia`; `Quantity.uia` is built but never opened by client.dll), OK puts the amount on the cursor, a slot or the page's empty space sends `68` | Done: the menu, "Choose Amount" (Total, Amount from 1, Up/Down, typing) and the drop rules (`ui/items/split*.ts`); shift-click opens "Choose Amount" too | L | S | ready |
| 13 | **Faction members / status / alignment** | Crew & faction | `Faction.uia`'s More opens `FactionMembers.uia` (rank tree, crew menu: Remove / Promote / Demote, Disband); `FactionStatus.uia` (balance, bank, war status, transactions) and `FactionAlignment.uia` (only its tabs: client.dll fills nothing) open from each other's tabs; banks in `DepositWithdraw.uia` | Done: all four as client.dll refreshes them (`ui/parity/faction-*.ts`); Members has no tabs in 7.6005, so the web adds Status / Alignment buttons to its title bar | L | M | partial: no war status, alignment or transaction history are sent (the lists stay empty, as the stock client's would) |
| 14 | **Chat options and colours** | Chat | The chat's options button opens `Chat_Options.uia`: Colors (a row per channel but Admin, `ColorPick.uia`), Streams (with the active-channel dropdown), Options (eight checks bound to client settings, the chat font size). client.dll never loads `Chat_Streams.uia` or `ColorOptions.uia`; there is no `/chatcolor` command | Done: the window and its three tabs (`ui/parity/chat-options*.ts`, `ui/uia/hud.ts`): colours, font size and active channel saved per browser and applied to the chat; the eight option checks are listed but disabled (no web counterpart yet) | L | M | client-only |
| 15 | **Elevator panel** | Travel | `ElevatorPanel.uia`: floor buttons cloned into a 5-row grid (1–4 columns), Previous / Next pages with their ranges, the floor display, Lobby, Mission, Cancel; `81 40 <floor>` | Done: the panel as client.dll draws it (`ui/parity/elevator-panel.ts`); the HTML list is the fallback. Mission is off (the web has no mission floor) | L | S | ready |
| 16 | **Simulacra / constructs windows** | Abilities | `Simulacra.uia` opened by the server's `81 76` (updates `81 78`, closed by `81 77`), orders `81 7a`–`81 7c`; `HackConstructs.uia` only for a faction at war | Done: the Simulacra window (`ui/parity/simulacra.ts`): name, level, health, the lit command and stance, every button's order. HackConstructs stays unbound: the stock client offers Hack Construct only to a faction at war, and the server has no faction wars (docs/UTILITY-ABILITIES.md) | L | M | ready (Simulacra); none (constructs) |
| 17 | **Help / CCR petition** | Support | `HELP_CS_*.uia`, `CCRPetition_Dialog.uia` (`81 b0`…`81 bd`) | Not bound | L | M | ready (`ClientActionsHandler.Support`) |

Small text parity items, done with the nearest feature PR:
- **Unknown slash commands.** The stock client prints "Unrecognized command." (e.g. for `/c` and `/f`; crew chat is
  `/cc`, faction chat `/fc`). The web client prints "Unrecognized command: /c. Type /commands for the list.".
- **`/afk`.** The server sends "You are now away." / "You are no longer away." (`ClientActionsHandler.Afk`, seen in the
  PvpPresence native QA); the web client adds its own "You are now away from keyboard." / "You are back." on top.

## By area: what works today

| Area | Stock client | Web client | Gaps |
|---|---|---|---|
| Movement and camera | WASD, run, jump, hyper jump, first/third person, mouse look, `/whereami` | All of these, gamepad and touch; Hyper Jump aiming by click isn't done (CTRL+Space jumps forward) | Hyper Jump click-aim (L, M) |
| Chat channels and slash commands | Area, tell, team `/tc`, crew `/cc`, faction `/fc`, emote `/em`, `/r`, broadcast, system; `/c` `/f` unrecognized | All channels; 60+ commands from the install's own strings (`ui/s8social/commands.ts`); chat rooms; Chat Options (#14) | Stock "Unrecognized command." text; the eight chat option checks |
| Emotes and moods | 196 emotes + 17 paired, stances `/sit` `/dance`, moods `/mood` | Emotes, paired emotes, stances, the emote list window | Moods (#7); 46 emote rows without a resolved clip |
| Inventory | Equip, drag, stack merge/split, recycle, use, central storage, paper doll | All, in `Inventory.uia` with the live paper doll; the stock split (#12) | — |
| Vendors and collectors | Vendor buy, sell, appraise, buy back; collectors | Vendors complete (`Vendor.uia`, vendor NPCs from `.sidgo`) | Collectors (#4) |
| Trade | Secure trade (`Trading.uia`) | Complete | — |
| Mail | Email inbox, compose, attachments, notices | None | Mail (#5) |
| Missions | Contacts, offers, accept, objectives, waypoints, abort, rewards, team missions | Complete (`MissionSelection`/`MissionStatus`/`MissionContact`, `?e2e=mission`) | — |
| Hardline booth | Travel, jack out, Loading Area, upload, marketplace | All, in the stock windows (#10) | — |
| Subway | Subway map and ride | None | Subway (#1) |
| Abilities and Upgrade | Loadout, memory, Upgrade abilities and attributes, casting | Complete (`InGame_Abilities.uia`, `LevelUp.uia`) | — |
| Crew and faction | Create, recruit, kick, ranks, first mate, bank | Complete (`Crew.uia`, `Faction.uia`, `FactionMembers/Status/Alignment.uia`, `DepositWithdraw.uia`) | — |
| Buddy and ignore | Buddy list, ignore, un-ignore | Complete | — |
| Duels, PvP, `/afk`, `/whereami` | Challenge, answer, surrender; `/pvp`; `/afk`; `/whereami`; `/stuck` | Challenge and `/duel stop`; `/afk`; `/whereami` | Duel answer (#2), `/pvp` and `/stuck` (#3) |
| Combat, death, reconstruct | Interlock, ranged, abilities, death, reconstruct | Complete (`?e2e=fight`), Respawn button | Stock death window (#9) |
| Player info | Info panel, background | None | #8 |

## Server gaps found (for the gameplay lane)

None block the items above: every ranked gap has its server handler on `master`. Noted while auditing:
- Faction war status, alignment and transaction history are never sent (also STAGE8-SOCIAL server proposal 5).
- Hotbar shortcuts aren't persisted (STAGE8-ITEMS server proposal 1).

## Progress

| # | PR | State |
|---|---|---|
| audit | #1416 | merged |
| 1 subway map | #1421 | merged: `?e2e=parity&steps=subway` |
| 2 duel answer | #1439 | merged: `?e2e=social&steps=duel` |
| 3 `/pvp` flag, `/stuck` | #1440 | merged: `?e2e=pvp` |
| 4 collectors | #1455 | merged: `?e2e=parity&steps=collector` (Azuna) |
| 5 mail | #1459 | merged: `?e2e=parity&steps=mail` (MailBot) |
| 6 marketplace | #1467 | merged: `?e2e=parity&steps=market` |
| 7 moods | #1485, #1489 | merged: `?e2e=social&steps=peer,mood` |
| 8 player Info, backgrounds | #1492 (+ #1494 spacing) | merged: `?e2e=social&steps=peer,info` |
| 9 death window (ReleaseTimer) | #1496 | merged: `?e2e=parity&steps=release` |
| 10 stock hardline windows | #1504 | merged: `?e2e=parity&steps=hardline` |
| 11 Team Find / Seek | #1506 | merged: `?e2e=parity&steps=teamfind` (SocialBot) |
| 12 split quantity | #1513 | merged: `?e2e=parity&steps=split` |
| 13 faction windows | #1519 | merged: `?e2e=social&steps=peer,faction` (WebScout) |
| 14 chat options | #1522 | merged: `?e2e=parity&steps=chatoptions` |
| 15 elevator panel | #1525 | merged: `?e2e=parity&steps=elevator` |
| 16 Simulacra window | `opus/web-parity-16-simulacra` | open: `?e2e=parity&steps=simulacra` (`?pet`) |
