# Stage 8, lane C: economy and social

**Result:** vendors, money, secure trade, compiling, the team, crew and faction windows, the client's chat channels
and slash commands, the ignore list, chat rooms and emotes work in `play.html`. They are driven by mxo-hd
`93bd36ca4`'s own handlers, and they use the client's `.uia` layouts and art. `play.html?e2e=social` exercises all of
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

## Protocol (all from mxo-hd 93bd36ca4, read-only)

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
  - social: `/friend /ignore /ignorex /who /afk /duel`;
  - targeting and stances: `/target /sit /stand /dance[1-3]`;
  - position and session: `/whereami /loc /time /reconstruct /jackout /exit /quit /random`;
  - help: `/listemotes /commands /help`;
  - every emote command.

  `?…` stays a server command.
- `/em` is sent as an area line `*Name text*`, because the server has no emote-text record.
- **The 7.6005 client never sent the `/room…` RPCs** (it printed "Unrecognized command."). The server handles them,
  so the web client sends them.
- **Ignore list:** `80 e0` / `80 e2` (`/ignore`, `/ignorex`), answered by `80 e1` / `80 e3`; the stored list comes at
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
- **Action → clip.** The rule (`clipForEmote`), in order:
  1. `Stand_Emote_<Name>`;
  2. the shortest `stand_emote_<name>*`;
  3. any `*emote_<name>*`;
  4. a stand clip containing the name.

  Measured on the install (`tools/probe-social.ts emoteclips`): **167 of 213** emote rows (196 plain plus 17 paired)
  resolve.
- **The misses:**
  - two server rows whose ids name non-command strings (a silence notice and an inventory notice);
  - the paired emotes (two-person clips with other names);
  - a few commands whose clip has another name (`/agree`, `/pointleft`, `/hearnoevil`, `/takeaknee` …).
- **Stances:** `/sit` is `34 0a`, `/dance` … `/dance3` are `34 11` … `34 14`, `/stand` is `33`.

## Live evidence

_(filled in below from the live runs)_

## Gaps

- **Vendor NPCs aren't drawn.** The server's vendor table doesn't match this install's static ids (see above), and
  NPC statics aren't among the statics the client reads. Vendors open by id, by `?clientactions vendor`, or by E near
  a Merchant/Vendor static when one is loaded.
- **Inventory selection.** Selling and trading pick items in the vendor's and the trade window's own bag lists. Lane A's
  inventory window could feed a selection later.
- **Faction member tree, war status, alignment and transactions** (FactionStatus/FactionMembers/FactionAlignment.uia)
  aren't bound. The server sends no war status or transaction history.
- **Team Find / Seek** (`80 91` / `80 92`) are decoded server-side but not wired. Mini-team isn't either.
- **Paired emote clips** and the commands listed above have no clip.
- **Free-text `/em`** goes as an area line.
- **Mood** (`35`) isn't offered.

## Server proposal

_(see the end of this file after the live runs)_
