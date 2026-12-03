# Stage 8, lane C: economy and social

**Result:** vendors, money, secure trade, compiling, the team, crew and faction windows, the client's chat channels
and slash commands, the ignore list, chat rooms and emotes work in `play.html`. They are driven by mxo-hd
`ad8aa10bd`'s own handlers, and they use the client's `.uia` layouts and art. `play.html?e2e=social` exercises all of
them against a disposable server, with a second client in an iframe and the proxy's observer.

Evidence (live run numbers, screenshots in the notes folder `s8social-evidence/`) is in "Live evidence" below.

## Code

| Part | Code | Tests |
|---|---|---|
| Records: vendors, money, trade, crafting | `src/net/economy.ts` | `tests/social.test.ts` |
| Records: crews, factions, team roles, ignore list, chat rooms, `/who`, duel, emotes, stances | `src/net/social.ts` | `tests/social.test.ts` |
| Room chat lines; `2e` offsets as u16; crew member stride (38 bytes) | `src/net/game.ts` | `tests/social.test.ts`, `tests/hud.test.ts` |
| `Cookbook.cbb` (every recipe; 38,663 in 2,053,348 bytes, parses to the end) | `src/formats/cookbook.ts` | `tests/social.test.ts` |
| GOB `InvItem/VendorPrice`, `InvItem/Complexity` (shared item fields) | `src/ui/install/gob.ts`, `src/ui/data.ts` (`Named.price`, `.complexity`) | `tests/hud.test.ts` |
| Model (fed only by the server's RPCs) | `src/ui/s8social/model.ts` | e2e |
| Windows over the client's layouts | `src/ui/s8social/{win,dialogs,economy-windows,group-windows}.ts` | e2e, preview |
| Slash commands | `src/ui/s8social/commands.ts` | e2e |
| Emotes: the table, action → clip, the avatar driver, the emote list | `src/ui/s8social/{emotes,emote-player}.ts` | e2e, `tools/probe-social.ts emoteclips` |
| Mount (one call from `play.ts`) and `?e2e=social` | `src/ui/s8social/{mount,e2e}.ts` | live |
| Read-only probe: emote and command strings, vendor statics, layouts, cookbook, GOB fields | `tools/probe-social.ts` | — |

**Shared-file edits** (small, marked `[s8social]`, for the merge):
- `src/play.ts`: two imports, `startSocial()` (one `mountSocial` call) after `startCombat()`, and the `?e2e=social` line.
- `src/ui/uia/hud.ts`: `skin.ctx` (the uia context, so other modules render other layouts with the HUD's art and
  fonts), and `PanelOptions.grip` (a frameless panel dragged and saved by its own Move bars).
- `src/ui/css.ts`: the `grip` and `ctx` fields on `PanelOptions` / `HudSkin`.
- `src/ui/core.ts`: `core.commands`, slash-command handlers asked before the built-in ones.
- `src/ui/state.ts`: `chatFilters` (the ignore list: the server leaves ignoring to the client).
- `src/input/actions.ts`: Trade (Y), Crew (L), Faction (N), Team Management (Shift+P), Emotes (B).
- `src/ui/install/gob.ts` / `src/ui/data.ts`: the two item fields above. **Overlap with lane A:** no lane A item model
  had landed on `master` when this was written; if theirs has the same fields, keep one.

## Protocol (all from mxo-hd ad8aa10bd, read-only)

### Vendors and money

| Direction | Record | Meaning |
|---|---|---|
| client | `80 c8 <static id u32> 02 00` | use a static NPC (`HUMAN_NPC`); the server opens the vendor whose stock row has that id (`vendor_items.csv`) |
| server | `81 0d 7c ad d9 43 <3 × f64> <list off u16 = 0x20> <count u16> <goid u32 …>` | the vendor window and its stock |
| client | `81 0e <goid u32> 00` / `81 0e 00 00 00 00 01` | buy / buy back the last sale |
| client | `81 11 <appraise u8> <slot u8>` | sell, or appraise (quote only) |
| client | `81 10 00 00 00 00 01` | window closed |
| server | `5e …`, `80 e7 <delta i64> <reason u32>`, `80 e4 <total u32> <reason u32>`, `81 0f <goid> <descriptor> <price u32> <buyback u8>` | a purchase (reason 8) |
| server | `80 e7`, `80 e4`, `5f <slot>`, `81 12 00 <goid> <descriptor> <price>` | a sale (reason 7); `81 12 01 …` is an appraisal |
| server | `81 10 <string id u32> <close u8>` | a refusal, after a MODAL line |
| client | `5d <slot u16> 01 01` | recycle (reason 0x0f) |

- **Prices** come from the GOB's `InvItem/VendorPrice`; mxo-hd notes that all 41,788 rows match its
  `vendor_prices.csv`. The window shows them, and every reply carries the server's own price.
- **Sale price** is a tenth of the vendor price; the server decides it and the window shows its quote.
- **Money** is the HUD's `state.info`, from `80 e4` / `80 e7` (and the margin at login). It is shown in the vendor's
  title, the trade window (both sides), the Compile window and the crew and faction banks.

**Vendor NPCs in the world.** The server's vendor stock table keys vendors by static id. Checked against the client's
own statics (`tools/probe-social.ts vendors`): the ids mostly name doors, benches or nothing in this install's sector
data (Slums 0x393001e8 is a "Stance Site Invis Bench"), and the Downtown clothing merchant (GO 7105, static
0x11801fbe) isn't in the statics `src/world/objects.ts` reads. So:
- E (Use) sends `80 c8 <id> 02 00` for a static near you whose GOB name says Merchant or Vendor;
- the e2e opens a vendor the way the client does (`80 c8 <id> 02 00`) by id;
- `/vendor` uses the server's dev opener `?clientactions vendor` (the Mara tools vendor, 98).
Drawing vendor NPCs is lane D's (props); see "Gaps".

### Secure trade (TradeHandler, TradePackets)

| Record | Layout |
|---|---|
| client `81 82` | `<target handle u32> <has info u8> <info u32> <slot u8> <quantity u8>`; handle = `<view u16> <spawn u8> 00`, slot 0x6b = none |
| client `81 85` | `<action u8> <info trade u8> <info u32> <slot u8> <quantity u8>`; actions 0 add, 1 remove, 2 clear, 3 cancel, 4 accept, 5 reset accept |
| server `81 83` | to the requester: `<name off u16> <status u32> <has info> <info u32> <slot> <qty> <sized partner>`; status 0 opens the window, `0x1800000N` refuses (too far = 30 m, in combat, dead …) |
| server `81 84` | to the target: `<off u16> <has info> <info u32> <class u32> <instance u32> <qty> <sized partner>`, opens their window |
| server `81 86` | `<add> <yours> <has info> <info u32> <slot> <class u32> <instance u32> <qty>`: an offer changed (both accepts reset) |
| server `81 87` | `<status u32> <given u32> <received u32> <info change i64>`: accepted / reset / complete / cancelled / aborted |

### Crafting (CraftingHandler, CraftingSession, CraftingRequests)

1. **Session.** Activate the Code Compiler Tool (1271) with `80 b9` for ability 969, the tool's bag slot at body+35
   and the flag 1 at body+36. The server answers with `80 bd 05` (exclusive) and `80 bc` (a linked record: ability
   969, attribute 968). That opens Compile.uia. Closing the window sends flag 0, and the server turns both records off.
2. **Compile.** `81 2e <goid << 7 u32> <array off u16 = 9> <tool slot u8> <count u16> {<amount u32> <fragment goid u32>}`,
   one row per distinct ingredient. The server checks:
   - the recipe is known (the margin's `0a` list, or learned by decompiling);
   - its ingredients and the tool;
   - you have the information (12 % of the vendor price);
   - the contest `4 × skill(706) + roll > 4 × complexity + 50`.

   It then spends the information and sends `69` / `5f` for the ingredients and `5e` for the result. The reply is
   `81 2f <result> <slot> <item> <xp f32>` plus a system line ("Compiled …", "Failed to compile the item.",
   "You need the recipe's ingredients…").
3. **Ingredients** come from the install's `Cookbook.cbb` (the same file mxo-hd exported to `recipes.csv`). The window
   lists the known recipes you can compile first; each shows its ingredients, have/need, difficulty (GOB
   `InvItem/Complexity`) and cost.
4. **Decompile:** `81 31 <ability 276 u32> <slot> <tool slot> <known>` and the learned recipe `81 30`. They're decoded
   and in the model (learned recipes join the list), but there's no window action for them.
5. **"Recompile"** (compiling from an item code in central storage, `60` / `61`) is refused by the server for ordinary
   item codes ("unsupported compilation"); it isn't offered.

### Team, crew, faction (SocialHandler, SocialRequests, FCHandler)

| Action | Record | Who may |
|---|---|---|
| invite | team `80 8c`; crew / faction `6e <type> <off> <off> <sized invitee> <sized group>` | team leader; any crew member; faction master inviting a crew captain |
| answer | `6f <type> 08 00 <result u32> <sized inviter>` | the invitee |
| leave / disband | `71 <type>` / `77 <type>` | anyone / leader, captain, master |
| kick / make leader | `72 <type> <charId>` / `75 <type> <charId>` | team leader, crew captain |
| first mate | `80 87 <charId>` | crew captain |
| create crew | `80 84 <off> <off> <org> <sized invitee> <sized name>`: founded when the invitee accepts (`80 85`, `80 86`) | anyone without a crew |
| found faction | `7a <off> <off> <sized name> <sized invitee>`: immediate (`7c` modes 1 and 2) | a crew captain without a faction |
| faction rank / remove crew | `80 80 <crew> <promote>` / `73 <crew>` | captains by rank |
| bank | `78 <1 faction / 2 crew> <amount u32> <deposit u8>` → `79` | any member |
| loot mode | `80 90 <1..4>` | team leader |

- **Crew creation needs:** no crew yet; a name of 1–31 characters that isn't taken; an online recruit who is in no
  crew and has no pending invite. There is no level, cost, NPC or item requirement.
- Refusals come back as `6f … <0x0d0000NN>`. The windows show them by meaning, e.g. "only the team leader can do that".
- Crew and faction disband refusals are silent on the server.
- No `75` is sent when a leader leaves.

### Chat

| Channel | Client | Server delivers to |
|---|---|---|
| area (`/s`, `/say`, `/area`, `/shout`) | `28 10 …` | every other connected client (no range) |
| tell (`/t`, `/tell`, `/r`) | `29 …` | the handle; `2c` result |
| team (`/tc`), crew (`/cc`), faction (`/fc`) | `28 15/12/13 …` | the group's other online members (not echoed) |
| room (`/room <room> <text>`) | `28 18 00 <text off> <room off> <handle> …` | every occupant, the sender included |
| broadcast | server `2e c7` (system broadcasts, `?message`) | everyone |
| system / modal | server `2e 07 / 17 / d7` | you |

- The server's `2e` header is `<handle off u16> <room off u16> <text off u16>`. Stage 5 read u32 pairs, which hid the
  room. Room lines show as `[room name]`.
- **Slash commands.** The words are the client's own strings: 430 `/…` strings in `stringtable_client`, by
  `tools/probe-social.ts grep '^/'`. Each maps to the server's record:
  - chat: `/t /tell /r /s /say /area /shout /tc /cc /fc /em`;
  - rooms: `/room /roomcreate /roomenter /roomleave /roomdestroy /roominvite /roomuninvite /roomkick /roomban
    /roomunban /roomsetowner /roomallow /roomvoice /roomunvoice /rooms`;
  - groups: `/invite /disband /lootbykill /lootalpha /lootrandom /lootfreeforall`;
  - social: `/friend /ignore /who /afk /duel` (no `/ignorex`: un-ignore is Buddy List > Ignore > Un-Ignore, follow-up 2);
  - targeting and stances: `/target /sit /stand /dance[1-3]`;
  - position and session: `/whereami /loc /time /reconstruct /jackout /exit /quit /random`;
  - help: `/listemotes /commands /help`;
  - every emote command.

  `?…` stays a server command.
- **Line format** (parity follow-up): client.dll's line builder 0x62068300, not "[area] Name: ": tells "Neo whispers>text" /
  "whisper to Neo>text", shouts (`28 10 01`, the `2e` bShout byte) "Neo shouts>: text", other channels "[Team] Neo: text"
  unless the line is the pane's own stream (Area in the text pane). `?e2e=chatlines`.
- `/em` is `28` type `0x20` (follow-up 2; it was an area line `*Name text*` before PR 1188).
- **The 7.6005 client never sent the `/room…` RPCs** (it printed "Unrecognized command."). The server handles them,
  so the web client sends them.
- **Ignore list:** `80 e0` / `80 e2` (`/ignore`, the buddy list's Un-Ignore), answered by `80 e1` / `80 e3`; the stored list comes at
  login. The server doesn't filter, so the client drops ignored handles' lines (`state.chatFilters`).
- **Friends:** the Stage 7 buddy list, and `/friend` adds to it.

### Emotes (EmoteHandler, AnimationPackets)

- **The emote id is the command's own string id** in `stringtable_client`: `/clap` is `0x3a00000d`, sent as client
  `30 0d 00 00 3a`. The server's table (DataLoader, 196 rows) keys the same ids byte-swapped and gives each an action
  number (`/clap` is 4). The web client carries only those ids and numbers; the names come from the install.
- **Playing.** The server answers with an animation block on your own view, `02 00 01 28 <counter> 40 <stance> 25
  <action u16> 00 10 <pos> <ms>`, and the same block to every client with a view of you. Clips play only on the
  server's block, so you and the others see the same thing.
- **Paired emotes** (`/hug`, `/shakehands` … 17) ask the target (`31`); the answer is `32`, offered in a MessageBox.
- **Action → clip (stock 7.6005 pipeline):**
  1. `resource/Python/Monolith.ltp` (`emotes.pyc`, loaded by `client.dll 0x626042c0` / `0x62602550`, parsed at runtime
     by `src/formats/ltp.ts`) maps every server action id `1..239` to its exact suffix `actions[action]`, which
     `0x62598de0` turns into `<stance>_emote_<suffix>` (e.g. `/agree` action 7 → `stand_emote_nod`, `/pointleft`
     action 12 → `stand_emote_pointl`). Direct lookup in `animations.tbl` (`0x2400002d`) resolves 222 / 239 actions.
  2. The 17 paired-accept actions resolve via the Interactive Emotes ILDB (`0x3a0002fe`, listed in
     `ILMovementDatabaseListRezID` `0x3a0000dd`): each move's `ActionSelectionRule` carries `stand_emote_<suffix>`,
     and its `AGGR` / `DEFE` tracks carry the requester and partner `animations.tbl` clip ids (on `kind === 0x02`,
     `EmotePlayer` plays `actor` on the requester and `partnerClip` on `target & 0xffff`).

  Measured on the install (`tools/probe-social.ts emoteclips`): **213 of 213** emote rows (196 plain plus 17 paired)
  and **239 of 239** server actions resolve (0 missing; `?e2e=emoteclips`). `clipForEmote` remains as a fallback when
  `Monolith.ltp` is absent.
- **Stances:** `/sit` is `34 0a`, `/dance` … `/dance3` are `34 11` … `34 14`, `/stand` is `33`.

## Live evidence

All runs on mxo-hd `ad8aa10bd` (`--repo .local\src-ad8aa10bd`), each on a fresh disposable server (`mxotest_web5_*`,
`MXO_MOBS=world MXO_AGGRO=0 MXO_DEV_COMMANDS=1`), proxy observer WebWatcher, second client WebScout in an iframe.

**`play.html?e2e=social`: pass** (2026-11-25 13:17 UTC; the full result is `s8social-evidence/e2e-social-ad8aa10bd.json`).

| Step | Result |
|---|---|
| vendor | Stock of the Slums vendor opened by `80 c8 0x393001e8 02 00` (4 items). Appraise of EFGlasses (44010): 76,050, money unchanged. Sell: `80 e7` +76,050 (reason 7), total 77,050, the HUD and the window agree. Buy the cheapest (700): price 1,000 = GOB `VendorPrice`, money −1,000. Buy back: −100 (= what we were paid), the row clears. Second vendor (tools, 17 items): Code Compiler Tool bought, −1,000. Window closed with `81 10`. |
| trade | Two clients: a Code Bit and 250 information from WebRunner to WebScout, both accept in Trading.uia. Both see `81 87` complete; given 1 / received 1; WebRunner −250, WebScout +250; both windows close. |
| compile | **Native session.** Compile Items' chain loads bottom-up (Awakened; Write Code; then Coder Combat Style, Remote Proxy, Tinkering, Coder, Decompile, Cryptography, Repair Items, Programmer, Compile, in one batch). The Code Compiler Tool opens the session (`80 bd`, `80 bc` 969/968) and Compile.uia. Health Pill 1.0 (2399) from its five fragments: first try, `81 2f` result 1, "Compiled HealthReplenishPill.", information −8, pill in the bag, no fragments left. Close sends flag 0 and the server turns the session off. |
| groups | Team: invite, accept, promote, boot. Crew: created with WebScout, captain, two members, bank deposit 100 (money −100), first mate, kick, disband. Faction: founded by the captain, the crew listed, disbanded. Team, crew and faction chat delivered to the other client. |
| chat | Area, tell, team, crew, faction, broadcast (`?message`), a chat room (`/roomcreate`, WebScout `/roomenter`, `/room` line seen by both), ignore (WebScout `/ignore WebRunner`, `80 e1`; WebRunner's next area line never shows at WebScout; `/ignorex` clears it, `80 e3`), `/who`. |
| emote | `/clap` (`30 0d 00 00 3a`): the server's block (action 4) on our view plays `stand_emote_clap`; WebScout's view of us plays the same clip; the observer WebWatcher sees action 4 on our view. Clip coverage 167 / 213. |

**Regression runs on the same build, each on a fresh server:** `?e2e=fight` pass (melee kill and two gun shots,
damage shown = server, 24 / 24 clips), `?e2e=travel` pass (hardline trips between districts,
Loading Area respawn, elevator), `?e2e=relog` pass (respawned 0 units from where it walked, 28 / 28 avatars drawn).

**Screenshots** (notes folder, not the repo): `s8social-evidence/02-live-native-compile-session-ad8aa10bd.jpg` (the
live Compile.uia session with the recipe's ingredients and the "Compiled" line), `01-live-vendor-tools-and-two-client-trade.jpg`
(Vendor.uia and Trading.uia on both clients), `00-preview-*.jpg` (the layouts on synthetic data).

**Dev-server seed.** The template character has the Coder chain only up to Coder. `proxy/DevServer.cs` now also
seeds Decompile (276), Cryptography (297), Repair Items (512), Programmer (275) and Compile (277), all known and unloaded,
at level 10 (≥ every `ReqAbilityLevel` on the chain). Nothing is loaded by the seed, so other lanes' loadouts don't
change. Without these, the server refuses the compile session: "Compile Items requires its loaded ability…". The
e2e then still checks that refusal and the `81 2f` result 0, and falls back to the dev `?compile`.

## Follow-up 2 (mxo-hd `aef3bbaca`: PRs 1184, 1188, 1193)

### Vendor NPCs in the world (PR 1184)

- **Where they are.** The merchants are **designer statics**: each sector's `.sidgo` (the metr's SIDG reference),
  which the client didn't read. `src/world/objects.ts parseDesignerStatics`: a 16-byte `SIDG` header, a `DSHD`
  schema chunk at 16 (skipped by its size), then the same list as `.sid` buffer 3 (k ISHD blocks, count, 74-byte
  statics, sector-local). `tools/probe-merchants.ts` parsed every `.sidgo` to its end: Slums 1,493 / 1,493 (5,888
  statics), Downtown 792 / 792 (1,944), International 391 / 391 (1,175). All 15 merchants of the PR's mapping note are
  there with the note's ids and positions (the CSV y is the record's floor + 145, as for doors), e.g. Slums 847's
  `0x34f0089b` GO 7068, which no `.sid` / `.sidi` holds.
- **Which are vendors.** GOs with a Vendor component (`Vendor/VendorWelcomeAnimID`): 116 statics in the three districts
  (76 / 19 / 21). Every one has an `Info/MoreInfoID` nameplate string "Name

<… Vendor>" ("Helu <Weapon Vendor>",
  "Archivist Broker <Archive Key Vendor>"), so the client tests that string (`src/ui/s8social/vendor-npcs.ts
  vendorLabel`), not name patterns.
- **Drawn** by the props layer: `Model/DescriptionID` is a rigged `.moa` (`characters-NPC/Vendors/seated-*-vendor-*`).
  Their `AnimationID0` is a standing `Stand_Idle1`; the props layer now idles on the first clip of
  `Model/AutoAnimLoopedRezListID` (`Male_SittingVendor_Looping.rlb`; `.rlb` = u16 1, "**", u32 n, n rids:
  `src/formats/rlb.ts`), so they kneel at their blanket. (Fixed on the way: `Character`'s own locomotion idle replaced
  every looping prop NPC's clip once it loaded; props replay their idle after `ready`.)
- **Named, targeted, used.** A nameplate per vendor within 2,500 units (`social.vendorPlates`, play.ts). Clicking one
  targets it locally (`HudState.staticTarget`, shown in the Target window; a static has no server view, so the server
  target is cleared). **E** uses the targeted vendor within 400 units, else the nearest: `80 c8 <mxoId> 02 00`, and
  the server's `81 0d` opens Vendor.uia. `talkToVendor(id)` (open by id) is kept for tests only; the old
  "E near a Merchant/Vendor static" name match is gone.
- **Live** (`?e2e=social`): the nearest vendor to the spawn is Helu `0x393001f0` (GO 6607) at 16995, 400, 195, drawn
  as `NPCMpedCasual12`; walk to 160 units in front of it, click-target, press E: `80c8f00130390200` was sent and its
  stock (700, 698, 696, 692) opened; then the old appraise / sell / buy / buy-back steps on that window, all pass.
  Screenshot `followup2-evidence/01-vendor-npc-helu-mara.jpg`.

### Free-text emotes (PR 1188)

- `/e`, `/em`, `/emote` send `28 20 00 08 00 00 00 00 <sized text>` (ChatType `0x20`); the server relays a `2e` of
  type `0x20` to the others (no echo), so our own line is echoed locally as for area chat.
- **Style.** The line reads "Name text" ("WebRunner waves happily"), without the "[channel] Name:" prefix
  (`G.chatPrefix`). colormap.xml has no emote colour (its chat names are Area, Faction, Crew, Team, Tell, System,
  Admin, Self), so emotes use `Text_Chat_Area` on the area stream, as the server relays them. The exact stock colour is
  unrecorded; this is our choice from the colour map.
- Live: the observer (WebWatcher) got the `2e 20` line from WebRunner with "waves happily", and so did WebScout.

### Ignore and tells (PR 1193, coordinator's request)

- **Refused tell.** `2c <counter> 54 00 00 0e` (status `0x0e000054`, LTOBJSRV_SOECHAT_IGNORING: the recipient ignores
  you) shows **"Your message could not be delivered."**. The stock text is unrecorded: this is our wording.
  `G.parseTellResult` now returns the status; `G.tellFailureText` picks the line. **Not testable live until the
  re-vendor**: on `aef3bbaca` such a tell is still delivered and our ignore filter drops it (the e2e records which).
- **Telling someone you ignore** stays local, with the stock client's line (`stringtable_client 0x02000148`, "You are
  currently blocking communication with this user.  Check your ignore list or your chat options."; the install's
  string has two spaces after the first sentence), in `core.send.tell`, so every tell path gets it. Live: pass (no `29`
  sent).
- **Un-ignore** goes the stock way: Buddy List > Ignore > Un-Ignore (`80 e2`). The buddy list tree now has an Ignore
  group (`0x01000052`); right-clicking a row there offers Un-Ignore (`0xaa00005c`), as client.dll's menu 0x62061310
  does (the parity follow-up, `src/ui/parity/buddy-list.ts`, replaced the per-row button). The stock client registers no `/ignorex` (its
  string exists but nothing uses it), so we removed the command and `/unignore`; `/ignore` with no name takes the
  targeted player, else the stock hint `0x0200014a`. Live: WebScout un-ignored WebRunner from the buddy list (`80 e3`
  ok).

### Live runs (mxo-hd `aef3bbaca`, label `web3`, fresh disposable servers)

Server 1: `?e2e=social` pass, `?e2e=relog` pass (distance 0, observer delete 30.3 s), `?e2e=items` pass. Server 2:
`?e2e=social` pass (all 7 steps), `?e2e=items` pass. Details: `followup2-evidence/e2e-results-aef3bbaca.txt`.

## Gaps

- ~~Vendor NPCs aren't drawn.~~ Done in follow-up 2 (below): drawn from the `.sidgo` designer statics, used with E.
- **Inventory selection.** Selling and trading pick items in the vendor's and the trade window's own bag lists. Lane A's
  inventory window could feed a selection later.
- **Faction member tree, war status, alignment and transactions** (FactionStatus/FactionMembers/FactionAlignment.uia)
  are bound as client.dll binds them (PARITY-GAPS #13, `src/ui/parity/faction-*.ts`). The server sends no war status
  or transaction history, so those lists stay empty.
- **Team Find / Seek** (`80 91` / `80 92` → `80 93`) are wired in the stock windows (PARITY-GAPS #11, `src/ui/parity/team-find*.ts`). Mini-team isn't.
- **Paired emote clips** and the commands listed above have no clip.
- ~~Free-text `/em` goes as an area line.~~ Done in follow-up 2: `28` type `0x20`.
- **Mood** (`35`) isn't offered.

## Server proposal

Nothing in lane C needs a server change to pass. These are gaps against the original, found while building it; none
was made (mxo-hd is read-only here).

1. *(Resolved by mxo-hd PR 1184: the ids are now the `.sidgo` merchants'; see Follow-up 2.)* **Vendor static ids don't match the client's statics.** `vendor_items.csv` keys vendors by static id, but most of
   those ids name doors, benches or nothing in this install's sector statics (Slums 0x393001e8 is a bench; the Downtown
   clothing merchant 0x11801fbe isn't in the statics at all). The client can only open a vendor by its id, so a
   player can't find vendors by walking up to them. *Proposal:* key the vendor table by the NPC the server spawns
   (or spawn the vendor NPCs at the statics the table names), so `80 c8` on a visible vendor opens its stock.
   *Evidence:* `tools/probe-social.ts vendors`.
2. *(Resolved by mxo-hd PR 1188: `28` type `0x20`.)* **No emote-text record.** `/em <text>` has nothing to send, so the web client sends an area line `*Name text*`. If
   the original relayed it as its own channel, the server needs that record (`28` with the emote channel type).
3. **Ignore is client-side only.** `80 e0` / `80 e2` store the list, but the server still delivers ignored players'
   tells and area lines; the client drops them. The original's server-side behaviour is unknown; a server-side filter
   would save the traffic and match a client that trusts the server to filter.
4. **Room RPCs the 7.6005 client never sent.** The server's ChatRoomHandler accepts `/room…` records the retail client
   printed "Unrecognized command." for. The web client sends them; worth confirming they're meant to be reachable.
5. **Faction war status, alignment and transaction history** aren't sent, so FactionStatus / FactionAlignment /
   the bank's transaction list stay empty.
6. **Compile prerequisites in the seed only.** Characters need the whole Coder → Programmer → Compile chain loaded
   to compile (hds `AbilityLoadQualification`), which is faithful. A level-10 throwaway character only gets there
   through the dev seed above; no server change is proposed, it's noted so nobody reads the seed as a server fix.
