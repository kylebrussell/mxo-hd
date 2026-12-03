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
| 14 | **Chat options and colours** | Chat | The chat's options button opens `Chat_Options.uia`: Colors (a row per channel but Admin, `ColorPick.uia`), Streams (with the active-channel dropdown), Options (eight checks bound to client settings, the chat font size). client.dll never loads `Chat_Streams.uia` or `ColorOptions.uia`; there is no `/chatcolor` command | Done: the window and its three tabs (`ui/parity/chat-options*.ts`, `ui/uia/hud.ts`): colours, font size, active channel, and all eight option checks bound to stock `client.dll` defaults and runtime behaviours (`ChatModal`, `ChatClassicMode`, `blockMatrixIms`, `ChatTellsFromBuddyOnly`, `FilterChat` + `filterwords.txt` + `/safechat`, `CrewStatusChangeNotifications` + `0x76`, `AFK_Auto_cancel`, `AFK_Auto_On` + `cl_idleAFKTime` 600s; `?e2e=chatoptchecks`) | L | M | client-only |
| 15 | **Elevator panel** | Travel | `ElevatorPanel.uia`: floor buttons cloned into a 5-row grid (1–4 columns), Previous / Next pages with their ranges, the floor display, Lobby, Mission, Cancel; `81 40 <floor>` | Done: the panel as client.dll draws it (`ui/parity/elevator-panel.ts`); the HTML list is the fallback. Mission is off (the web has no mission floor) | L | S | ready |
| 16 | **Simulacra / constructs windows** | Abilities | `Simulacra.uia` opened by the server's `81 76` (updates `81 78`, closed by `81 77`), orders `81 7a`–`81 7c`; `HackConstructs.uia` only for a faction at war | Done: the Simulacra window (`ui/parity/simulacra.ts`): name, level, health, the lit command and stance, every button's order. HackConstructs stays unbound: the stock client offers Hack Construct only to a faction at war, and the server has no faction wars (docs/UTILITY-ABILITIES.md) | L | M | ready (Simulacra); none (constructs) |
| 17 | **Help / CCR petition (CS Assist)** | Support | The Options tab's Support, `/ccr` and `/report` call 0x6223ce60(0), `/bug` calls it with 1. With the default cvars (UseCSAssist 1, UseRNT 1) Support / `/ccr` / `/report` open `CCRPetition_Dialog.uia`, whose only action is "Go To Support Web Page" (SOE's RightNow site, gone); CS Assist (`HELP_CS_Common.uia` + one page layout each: Instructions `HELP_CS_topics`, Knowledge Base `HELP_CS_KB`, New Ticket `HELP_CS_new_ticket`, CS Tickets `HELP_CS_tickets`, Add Comment `HELP_CS_ticket_comments`) opens for `/bug`, and for all of them with UseRNT 0: `81 b2`/`81 b7` on opening, policy `81 bd`, search `81 b9`, article `81 bb`, new ticket or bug **`81 ae`** (answer `81 af`), ticket `81 b4` (`81 b5` + `81 b6` comments), comment / Delete `81 b0` | Done: CS Assist as the stock client runs it with UseRNT 0 (`ui/parity/support-*.ts`, `net/support.ts`): every page, the one-ticket rule, the bug box, `81 b6` comment rendering, `/bug` `/ccr` `/report` (`/ccr` was wrongly crew chat). Display Help (SOE's online manual) is off | L | M | done: `81 ae` / `81 af` (tickets and bug reports), chunked `81 b0` / `81 ae` text, deleted tickets leave the list, separate `local_support_comments` sent as stock `81 b6` records preserving original ticket text |
| 18 | **The Options tab's popup menu** | HUD | The Options tab (`Tabs.uia` `Tab_Button_Options`, `TOpt`) opens a popup menu built at client.dll 0x620fec00: "Options (%OPMCI)" `TOtS` (0x88000052), "World Events" `TOFT` (0x0200014c), "Radio" `RdSh` (0x4400000a, only while `DisableMediaPlayer` 0x629e757c is 0), "Support" `TOtT` (0x020000a0, CS Assist #17), "Help" `TOtH` (0x2800003c, opens the client's browser, view 0x28, at `HelpTabURL`), "Jackout" `TOtJ` (0xc6001a5a, 0x6214d180(1) -> `80 fc 02`); handled at 0x620fee9e; positioned directly above and right-aligned with `Tab_Button_Options` (0x620fee08..2d) | Done: `Tab_Button_Options` opens `PopupMenu.uia` (`ui/parity/options-menu.ts`, `ui/uia/hud.ts`) with all six stock items in order (`Options (O)`, `World Events`, `Radio`, `Support`, `Help`, `Jackout`); `Options (O)`, `Support` and `Jackout` act; dead SOE URLs (`World Events`, `Help`) and `Radio` stay disabled with tooltips; second click / Escape / outside click closes; `O` hotkey still toggles Options directly | M | S | client-only |
| 19 | **Web buttons over stock HUD widgets** | HUD | Native shots (`%TEMP%/mxo-compare/native` 01, 04, 06, 1024x768): the bottom-right corner is the lag meter (`LagMeter.uia`) and the Options tab (`Tabs.uia`), the chat window's Chat / Buddy buttons sit above it, nothing else | Done (#1561): with the stock HUD the Readability / Hotbars / HUD Layout launchers are hidden and open from the Options window instead, and Copy chat / custom-tab picker move into Options (`ui/uia/corner-buttons.ts`). The nearby-names list under the target window remains as a web aid | M | S | client-only |
| 20 | **Target window with no target** | HUD | Native shots 01 and 04 (nothing targeted): no Target window; 06: it shows with the target (name, level chevrons, health); client.dll `TargetDontShowWhenClear` (default 1, 0x627db770, handler 0x622364c0) hides `Target.uia` when cleared | Done (#1545): `Target.uia` is hidden when nothing is targeted per `TargetDontShowWhenClear` (`ui/uia/target-clear.ts`, `?e2e=targetclear`) | M | S | client-only |
| 21 | **Status window's Base page art** | Character | `Status_Base.uia` (0xb2001649) declares 8 `CUIFX` widgets (`CUIFX-0/2/3/4/5/6/7/8`: brain, concentric rings, scrolling counters, DNA codons, construct buttons/circle) rendered from `fx_packed.fxb` via `CUIFX::Render` (`client.dll 0x62441120`, `px = sw * 600 / fxScale`), plus `StatusBase_CharacterRenderPlaceholder` (402,163 192x258; `0x620f16c0` / `0x620f234c`, `yaw = pi/2`, `RSI_Idle_Spin` full-body turntable) | Done: `StatusFxController` (`ui/parity/status-fx.ts`) lazy-loads `fx_packed.fxb` and draws all 8 `CUIFX` effects with stock additive/alpha `.rsa` blend modes, brain frame cycling, and `Anim_Sprite` `p11` V-scroll while Status is open; `CharacterPreview.render` (`game/character-preview.ts`) now submits each widget in its own command encoder (fixing the shared `frameBuf` overwrite where `Player_Image_Portrait` replaced Status and Inventory with the head camera) and orbits Status's full-body camera (`?e2e=statusart`) | M | M | client-only |
| 22 | **Chat input: "Tell %s>" prompt and live channel words** | Chat | While you type, client.dll 0x62069840 reads the first word (only a registered word followed by a space): `/t` `/tell` (0x2e000003/4), `/s`, `/tc`, `/fc`, `/cc` (0x2e000005, 0x600000b8/b9/c8). The word goes; the line's channel and prompt change ("Team>"), and for a tell 0x620690f0 waits for the handle and its space, keeps it and shows "Tell %s>" (0xaa000112). A channel you're not in prints "You are not in a Crew." / "…a Faction." / "You are not on a Mission Team." (0xaa000117/13/18). Enter sends a tell as "/t %s %s" (0xaa000110) and drops back to the active channel (a tell never sticks); an empty Enter or Escape drops it. Reply Chat (`ChRe`, 0x62069b90) and Send Tell To Selected (`ChTT`, 0x62069d50) key actions and the Buddy List's Tell all feed "/t <name> " through the same parse | Done: the input runs the same parse on every change (`ui/parity/chat-input.ts`, `ui/uia/hud.ts`): the six words, the "Tell %s>" / "<Channel>>" prompt in the line's colour, the three refusals, "/t %s %s" on Enter, Escape and empty Enter dropping back, Classic Chat Mode deciding whether a picked channel sticks; Reply Chat and Send Tell To Selected are key actions (unbound by default: client.dll's default keys aren't in the install, docs/INPUT.md), and the Buddy List's and 3D menu's Tell open the prompt (`?e2e=chatinput`) | H | S | client-only |
| 23 | **Hardline Upload result** | Travel / economy | Booth > Upload (`80 c8 … 04`): the server's `81 18` answer is shown in an "Upload Status" box (0xaa00001b) with "Item successfully uploaded!" / "Items successfully uploaded!" / "Item(s) could not be uploaded!" / "You have no items to upload." / "Only codes and code fragments may be placed in Central Storage." / archive-full lines (0x24000110/10f/10e, 0x2e000065, 0x24000114, 0x2e000079, 0x2e00009b). A new player's first bought ability has to be uploaded this way | Done: every `81 18` opens the stock MessageBox titled "Upload Status" with client.dll 0x621e1650's text (`ui/parity/upload-status.ts`; `?e2e=parity&steps=upload`). The tip that follows an uploaded ability (0xc60020b9) waits for a tips window; the storage window's own paraphrased line is row 31's | H | S | ready |
| 24 | **Quit Game box** | Session | Not a gap: the "Quit Game" box builder 0x6216bb70 has no caller in 7.6005, and 0x6216bd50 is the server's `80 fb` exit prompt ("Do you wish to re-enter the Loading Area?"), which the web already shows (#10). Stock leaves through the Options menu's Jackout or a booth's Exit | — | — | — | — |
| 25 | **NPC Details** | World | Right-click > Details on an NPC opens `InfoPanel_NPC.uia` (0xb2001650) | `world-menu-controller.ts` opens Details for players only; on an NPC nothing happens | M | S–M | ready |
| 26 | **Missing stock slash commands** | Chat / combat | client.dll registers 116 commands (string ids at 0x62254020). Absent from the web: targeting and combat (`/assist`, `/follow`, `/targetenemy`, `/targetdamage`, `/attack`, `/fire`, `/use`, `/invoke`, `/face`, `/range`, `/effects`, `/cancel`), `/dance4` `/dance5`, `/hardline`, `/printsimulacra` `/ordersimulacra`, map blips and waypoints (`/addblip` … `/clearwaypoints`), `/savelo` `/loadlo` `/macro`, `/orgnames` `/reputation` `/version` `/motd` and others | "Unrecognized command." for all of them | M | S–M (several PRs) | mostly client-only |
| 27 | **Mission tickets and drag-to-give** | Missions / items | Use a mission ticket in the bag: `59` (Slot); drag a mission item onto its NPC: `66` (Slot, TargetID, "You hand over the %s."); drop a bag item onto an open mission container: `81 21` (answer `81 22`) | Every non-pill item is used with `80 c6`; `giveItemToNpc` (`net/mission.ts`) is never called and the container drop isn't wired; the NPC menu's Give still works | M | S | ready |
| 28 | **Decompile from the bag** | Crafting | Decompiler used on a bag item: `81 31` (AbilityID 276, slot, tool slot, IsRecipeKnown) | `inventoryAbilityRecord` (`net/economy.ts`) is never called | M | S–M | ready |
| 29 | **More chat key actions** | Chat | The Chat/Community key page: Slash Chat, Previous / Next Message (input history), Next / Previous Chat Channel, Chat To Team / Crew / Faction, Add Selected To Buddy / Ban List, Scroll Chat Up / Down, Hide/Show Chat and Buddy List | Only Toggle Chat (Enter), plus Reply Chat / Send Tell To Selected with #22 | M | S | client-only |
| 30 | **Status window's other pages** | Character | `Status_Combat.uia`, `Status_Bonuses.uia`, `Status_Passive.uia` from `Status_Common`'s tabs | Those tabs are disabled (`ui/uia/hud.ts`) | M | M | partly: values from the own view's attributes |
| 31 | **Central Storage behaviour** | Inventory | Loading Area > Equipment and the booth's storage: `.uia` rows, double-click moves, the stock refusal strings | `.uia` window with HTML rows, single-click moves, paraphrased refusals, a web "Storage" button on Inventory | M | S | ready |
| 32 | **Character creation windows** | Login | Creation is `laviewrsicharcreate.cpp`: `LoadingArea_CharCreation_Profile/Define/Define_Body/Define_Clothes/Stats.uia` (0x2800102f..0x28001048, loaded at 0x62055c2b). `LoadingArea_CharSelection.uia` is not loaded by 7.6005's client.dll (0x0200000d is only a string id there), so select is out of scope until its stock view is pinned | Creation is a DOM panel (`game/create-panel.ts`) | H | L | ready |
| 33 | **Interlock window and Options pages** | Combat / options | `Interlock.uia` (view 0x0e) in close combat; `Options_Game/Video/Audio.uia` and `Options_KeyBinding*.uia` | HTML tactics bar and round panel (`ui/combat.ts`); HTML Options and key bindings (`hud.ts buildOptions`, `input/panel.ts`) | H / M | M–L | client-only. Stock HUD widgets: OpusWebHud's lane |
| 34 | **`/invite` and crew-invite refusals** | Social | Team invite (0x62215a90) also refuses a hostile player ("You can not invite hostile players.", 0x5a000012, via 0x62232890) and a repeat within the server's wait ("You need to wait %I seconds before inviting %s again.", 0x02000091, map at +0x44, 0x621c18e0); crew recruit has local pre-checks (0x621a9250) | Self / member / full are done (#1641); hostile, wait and the crew pre-checks are not | L | S | ready |
| 35 | **Invented lines** | Chat | client.dll's own texts | A few lines are the web's own: the level-up toast ("N attribute points to spend …", `ui/items/index.ts`, beside the stock `EventMessage.uia`), "Compile Items needs a Code Compiler Tool in your bag.", "Nobody has sent you a tell yet." (`/r` is web-only), about ten "Usage: …" lines, `/target`'s "No one called X is near." | L | S | client-only |

Rows 18–21 come from comparing fresh web screenshots (1024x768, dev panels aside) with the native shots in
`%TEMP%/mxo-compare/native` and from the web's remaining HTML stand-ins for client.dll windows (2026-12-01).

Rows 22–35 come from the 2026-12-03 audit (`master` 6af569c25, lane OpusWebParity): every request in
`docs/CLIENT-ACTIONS.md` against what `web/src/net/**` sends, client.dll's registered slash commands and chat view
(0x62069840, 0x620690f0, 0x62069600, 0x62215a90), the install's key-binding strings and its `.uia` list against the
layouts `web/src` loads. Not gaps: `80 c9` (the server spawns signposts from it, but has no signpost data,
`npcsign_parsed.csv`), `81 48` (feature array), the tutorial's `81 00`/`81 01`/`81 04`/`81 8d`/`81 91` (the web skips
the tutorial) and the GM snoops.

Small text parity items, done with the nearest feature PR:
- **Unknown slash commands.** Done: a line starting with `/` that no command takes prints string 0x2e000002,
  "Unrecognized command.  Please try again." (client.dll 0x6225a73d), as the stock client does for `/c` and `/f` (crew
  chat is `/cc`, faction chat `/fc`). The web used to add "Type /commands for the list.".
- **`/afk`.** Done: the stock client prints its own line, "You are now marked AFK." / "You are no longer marked AFK."
  (0xc60027c7 / 0xc60027c8, client.dll 0x6225a1b6), sends `2a <on>`, and the server adds "You are now away." / "You are
  no longer away." (`ClientActionsHandler.Afk`); the web printed its own invented lines instead of the client's.
  `?e2e=parity&steps=texts`.

## By area: what works today

| Area | Stock client | Web client | Gaps |
|---|---|---|---|
| Movement and camera | WASD, run, jump, hyper jump, first/third person, mouse look, `/whereami` | All of these, gamepad and touch; Hyper Jump forward (`CTRL+Space`, peak `10300`) and click-aim (hotbar / Abilities Hyper-Jump `11` / `566` → ground reticle & arc, left-click `80 c2` with `HyperJumpAimedPeakHeight = 1000`, right-click / Esc cancel, `?e2e=hyperjumpaim`) | — |
| Chat channels and slash commands | Area, tell, team `/tc`, crew `/cc`, faction `/fc`, emote `/em`, `/r`, broadcast, system; `/c` `/f` unrecognized | All channels, each line drawn as client.dll's line builder 0x62068300 ("Neo whispers>text", "whisper to Neo>text", "Neo shouts>: text", "[Team] Neo: text", no prefix for the pane's own stream; your tell drawn when the server's 2c says it was delivered, else "%s does not exist or is not online."; `src/net/game.ts` chatPrefix, `?e2e=chatlines`), `/shout` with its bShout byte; 60+ commands from the install's own strings (`ui/s8social/commands.ts`); chat rooms; `/autoignore` (duel, emote, joincrew, joinfaction, joinmission, trade, all, none: requests of an ignored kind declined without asking, as client.dll 0x62192940's callers; `src/ui/parity/autoignore.ts`, `?e2e=autoignore`); `/who` printed as client.dll does ("Neo <Zion Militia> Level 50 Hacker" …, "Found %1I players."; `src/ui/parity/who-lines.ts`, `?e2e=who`); Chat Options (#14, including all eight option checks and `/safechat`); the stock "Unrecognized command." line; the input's live `/t` `/tc` `/cc` `/fc` `/s` words, "Tell %s>" prompt, Reply Chat and Send Tell To Selected (#22) | — |
| Emotes and moods | 196 emotes + 17 paired, stances `/sit` `/dance`, moods `/mood` | Emotes (213/213 rows and 239/239 actions resolved via `Monolith.ltp` `emotes.pyc` + `0x3a0002fe` ILDB, `?e2e=emoteclips`), paired emotes (actor + partner clips), stances, moods (#7), the emote list window | — |
| Inventory | Equip, drag, stack merge/split, recycle, use, central storage, paper doll | All, in `Inventory.uia` with the live paper doll; the stock split (#12), stock bag & worn right-click `PopupMenu.uia` (`viewinventory.cpp 0x620c0306`: Split, Details, Recycle, Appraise, Sell, Activate Item, Unequip), and stock `InfoPanel.uia` Details (`0xb2001644`, `viewinfopanel.cpp 0x620b65d0` / `0x621eea70`) from Inventory, Abilities, Loot & Vendor (`?e2e=infopanel`) | — |
| Vendors and collectors | Vendor buy, sell, appraise, buy back; collectors | Vendors complete (`Vendor.uia`, vendor NPCs from `.sidgo`) | Collectors (#4) |
| Trade | Secure trade (`Trading.uia`) | Complete | — |
| Mail | Email inbox, compose, attachments, notices | None | Mail (#5) |
| Missions | Contacts, offers, accept, objectives, waypoints, abort, rewards, team missions | Complete (`MissionSelection`/`MissionStatus`/`MissionContact`, `?e2e=mission`) | — |
| Hardline booth | Travel, jack out, Loading Area, upload, marketplace | All, in the stock windows (#10) | — |
| Subway | Subway map and ride | None | Subway (#1) |
| Abilities and Upgrade | Loadout, memory, Upgrade abilities and attributes, casting | Complete (`InGame_Abilities.uia`, `LevelUp.uia`) | — |
| Crew and faction | Create, recruit, kick, ranks, first mate, bank | Complete (invitations asked in the stock MessageBox with client.dll's question, the sent lines "Crew invitation sent." … and team-invite refusals: `src/ui/parity/invite-boxes.ts`, `?e2e=invites`; `Crew.uia`, `Faction.uia`, `FactionMembers/Status/Alignment.uia`, `DepositWithdraw.uia`) | — |
| Buddy and ignore | Buddy list, ignore, un-ignore | Complete: the stock tree (Online / Offline / Ignore, 0x62060af0), right-click menu (Tell, Ignore / Un-Ignore, Remove, 0x62061310) and client.dll's own lines for every friend / ignore result and presence change ("Added %s to Contacts.", "%s is in The Matrix.", "%s is offline.", "Ignoring %s." …; `src/ui/parity/buddy-list.ts`, `?e2e=buddylist`) | — |
| Duels, PvP, `/afk`, `/whereami` | Challenge, answer, surrender; `/pvp`; `/afk`; `/whereami`; `/stuck` | Challenge and `/duel stop`; `/afk`; `/whereami` | Duel answer (#2), `/pvp` and `/stuck` (#3) |
| Combat, death, reconstruct | Interlock, ranged, abilities, death, reconstruct | Complete (`?e2e=fight`), stock death window (#9), stock `81 67` ability combat-log, `80 ba` refusal, `80 e6`/`80 e7` reward lines & floating ability feedback (`?e2e=combatfeedback`, `?e2e=abilitylog`), 3D world & Target right-click `PopupMenu.uia` (`client.dll 0x620a28a0`/`0x620a2d80`/`0x6209a9c0`) and dead corpse `Search` (`80 c7 … 05 00`, `?e2e=worldmenu`) | — |
| Player info | Info panel, background | None | #8 |

## Server gaps found (for the gameplay lane)

None block the items above: every ranked gap has its server handler on `master`. Noted while auditing:
- Faction war status, alignment and transaction history are never sent (also STAGE8-SOCIAL server proposal 5).
- Hotbar shortcuts aren't persisted (STAGE8-ITEMS server proposal 1).
- CS Assist comments: resolved (`local_support_comments` + `81 b5` comment count + `81 b6` comment records matching client.dll `0x621481a0`/`0x6212e330`/`0x621b2fa0`/`0x6209717d`, preserving the original ticket text).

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
| 16 Simulacra window | #1532 | merged: `?e2e=parity&steps=simulacra` (`?pet`) |
| 17 CS Assist | #1542 | merged: `?e2e=parity&steps=support` |
| text items | #1547 | merged: `?e2e=parity&steps=texts` |
| 18 Options popup menu | #1567 | merged: `?e2e=optionsmenu` |
| 19 corner buttons | #1561 | merged: `?e2e=cornerbuttons` |
| 20 target window clear | #1545 | merged: `?e2e=targetclear` |
| 21 Status Base art | #1572 | merged: `?e2e=statusart` |
| 14b chat option checks | #1582 | merged: `?e2e=chatoptchecks`, `?e2e=parity&steps=chatoptions` |
| emote clip coverage (213/213) | #1592 | merged: `?e2e=emoteclips` |
| Hyper Jump click-aim | #1601 | merged: `?e2e=hyperjumpaim` |
| `/who` lines | #1626 | merged: `?e2e=who` |
| Chat line format (whispers, shouts, [Channel]) | #1620 | `?e2e=chatlines` |
| `81 67` / `80 ba` / `80 e6` / `80 e7` combat feedback | #1613, #1615 | merged: `?e2e=combatfeedback`, `?e2e=abilitylog` |
| Buddy List tree, menu and lines | #1618 | merged: `?e2e=buddylist`, `?e2e=listcolors` |
| 3D world & Target right-click `PopupMenu.uia`, corpse `Search` (`80 c7 … 05`) | #1624 | merged: `?e2e=worldmenu` |
| `/autoignore` | #1633 | merged: `?e2e=autoignore` |
| Invitation boxes and sent lines | #1641 | merged: `?e2e=invites` |
| Inventory/Abilities/Loot/Vendor right-click `PopupMenu.uia` & `InfoPanel.uia` Details | #1642 | merged: `?e2e=infopanel` |
| audit 2026-12-03 (rows 22–35); 22 chat input "Tell %s>" and live channel words | #1655 | merged: `?e2e=chatinput` |
| 23 Upload Status box; rows 24 and 32 corrected | this PR | `?e2e=parity&steps=upload` |
