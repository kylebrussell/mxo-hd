# Stage 5: UI/HUD

**Result: the HUD works in `play.html` against the disposable server, driven only by real server traffic.** That traffic is:
- the margin character data, which the proxy now forwards;
- the world RPCs;
- the 03 view lists.

Names, icons and the district map are read from the user's install at runtime.

Covered and checked live:
- chat both ways between two clients, including tells, `?commands` and system lines;
- vitals;
- the target window, for NPCs and players;
- the ability bar and ability list;
- inventory;
- team and crew;
- missions, offered by the server and accepted;
- the map with your position;
- a character panel.

Entry point: `mountHud(root, client, game)` in `src/ui/index.ts`. `play.ts` calls it after `ProxyClient.connect`; the change there is 4 lines.

## What works (live, 2026-11-24/25, disposable server `mxotest_web5_*`)

| Panel | Driven by | Checked live |
|---|---|---|
| **Margin forwarding** | Proxy `{t:"margin", records:[{type,name,hex}]}` | WebRunner: background 1192 B, loaded abilities 324 B (54), known abilities 798 B (133), hardlines 730 B (146), recipes 1896 B (473), contacts 30 B, end 0 B. After the relog, inventory 36 B (4 items) as well |
| **Chat** | `2e` (system and player lines), client `28`/`29`, `2c` tell result | Area chat from WebRunner reached WebScout (second client) and the WebWatcher observer: observer record `2e 10 00 05100000 24000000 30000000 … "WebRunner" … "hello from the browser HUD"`. Chat also worked from WebScout to WebRunner, a tell from WebScout reached WebRunner, and a tell to `NoSuchHandle` came back as `2c` "not delivered". Team chat (0x15) arrived after the team formed. `?sector` was answered with `Sector 1/915 slums_476_0: Mara …`. System lines that carry a client string id are resolved from `stringtable_client`, e.g. `2e 07 … 6400002e …` + handle gives "Character data for WebRunner has been written to the database." and death gives "You have died. Type /reconstruct to return to the Loading Area." |
| **Vitals** | Self creation (`Health`, `MaxHealth`, `InnerStrength*`, `Level`, names), own-view `02 00 02` attribute updates, `80 e5` exp, `80 e4` info | Logic Blast cost IS 200 → 194 (`02 00 02 80 80 80 10 c2 00`). The NPC hit back: 500 → 158 → 160 → 162 (regeneration) → 0, then "DEAD" and a Respawn button. Respawn (`81 4c`) gave `02 00 02 80 80 80 c0 f4 01 …`, health 500 |
| **Target** | Creations (name, level, health) plus attribute updates (players part 02, NPCs part 04); client `81 51 <view> <spawn> 00` | The nearby list holds 26 NPCs (Agents, E Pluribus Neo Crusader, Lupine Scrapper …) and the observer. Targeted the Crusader (view 17) and cast Logic Blast: NPC health went 4050 → 4039, and after a later cast 4039 → 4028, live in the target window. Targeted WebScout (player, view 31) and WebWatcher |
| **Ability bar and list** | Margin 06/07 plus `80 b2`/`80 b3`; client `80 b9` (cast), `80 ae` (load/unload); `80 ac` cast bar, `80 bd 01` cooldowns, `80 ba` refusals | 54 loaded and 133 known, all with names and 32×32 icons from the install. Logic Blast cast: `80 ac 3a00 … 2 s` cast bar, `80 bd 01` cooldowns of 4 s. Unload Head Butt: `80 b3 c500`. Load answers are the server's MODAL lines ("The requested abilities exceed your memory capacity.", "Load the required owned prerequisite abilities …"); the seeded template loadout is over its memory cap, so no load was accepted. That is server behaviour, not a client bug |
| **Inventory** | Margin 05 plus `5e`/`5f`/`65`/`69 01`; client `65` (move), `80 c6` (use) | `?additem 7332 ×2, 2565, 39412 ×2, 4` gave `5e …` and `69 01` (stack). The HUD shows Code Bit 1 ×2, Redpill Special, Health Boost 2.0 ×2 and Lockpick, with names and icons from the GOB. Move 4 → 8 was echoed with `65 0400 0800 00`. After a relog the same four items came back in **margin 05** (36 B), the move included. Use (`80 c6 0300`) was answered with refusal `80 ba bc000000 6b 06000000…` (ability 188, error 6), shown in chat |
| **Missions** | Client `80 94`/`80 98`/`80 9b`; `80 95`/`96`/`97`, `80 99`, `80 9c`, `80 a0`, `80 9e` | Asking Zion gave contact 2000 "Tyndall" (name from `stringtable_client`) with "Welcome to the Matrix" and "Courier". Info on Courier: "Carry a data disk between two Zion couriers." Accepting it gave the active mission "Courier", objective "Talk to Leto" and location 27200, 545, 13900. No retail data is needed: the server's `data/missions` is enough |
| **Team and crew** | `80 8d`/`8f`/`8e`, `70`, `72`, `80 86`; client `80 8c` invite, `6f` answer | WebRunner invited WebScout, WebScout accepted, and both HUDs list "WebRunner's Mission Team" (id 33554433) with both members. A fresh character's crew is `80 86` with crew 0, shown as "No crew" |
| **Map** | `atlas.xml` district page plus its `.txa` (BC2, CPU-decoded), your `position()`, entities, mission locations; client `81 54` where-am-I | Richland map, with the marker drawn on the map's own "Mara" label, at the same neighbourhood the server's `?sector` names. Before the e2e walk: 17020, 2693 → pixel 258, 159. After it: 17620, 3093 → pixel 259, 158, and `81 54` answered 17620, 495, 3093 |
| **Character** | Margin 02 (names, exp, info, CQ, trait, reputation, spent points) plus `80 b2` attributes | Focus 24, Perception 27, Reason 28 (4 spent), Belief 25 (11 spent), Vitality 26 (1 spent), CQ 200, trait 299 |

Install data, loaded in the browser over the dev `/install/` route:
- `stringtable_client`: 30,027 strings in 44 ms.
- `atlas.xml`: 57 pages in 8 ms.
- GOB: index of 44,406 records, plus the attribute tables (44 MB, 4,342 tables), read and scanned in 154 ms.
- Node probe (`tools/probe-hud.ts`):
  - 1,384 of 1,404 ability templates are named, and 1,139 have an icon in rezmap.
  - 1,837 of the first 2,000 goids are named.
  - Examples: 215 "Locate Data Node", 44 "Download Mission Map", 537 "Data Miner".
  - The four district maps are all present.

Tests and checks:
- `npm test`: 53 tests (29 before, plus 24 new synthetic tests in `tests/hud.test.ts`).
- `npx tsc --noEmit` and `npm run build` are clean.
- The Stage 2 `?e2e` run after the HUD went in: **pass**.
  - Observer relayed position Δ 0 and saved position Δ 0; 23 moves; 49 sectors in 2974 ms.
  - `?sector` gave "Mara"; no problems reported.
- After merging master (Stage 4: entities, nav, interpolation) into `stage5`: `npm test` 71 tests pass, tsc and build are clean, and the Stage 4 `?e2e` run **passes** with the HUD mounted.
  - 49/49 relayed updates matched; saved position Δ 0.002.
  - The HUD alongside: 30 entities, 49 loaded and 133 known abilities, 4 inventory items from margin 05; `?sector` answered in chat.

**Evidence** (screenshots in the notes folder `stage5-evidence/`, not the repo):

| File | Shows |
|---|---|
| `00-hud-in-world-sector.jpg` | HUD in the world, `?sector` |
| `01-vitals-death-target-npc-chat.jpg` | Death from NPC damage, chat with client strings |
| `02-map-richland-mara-missions.jpg` | Map |
| `03-two-clients-chat-tell-team.jpg` | Second client in an iframe; chat, tell and team on both |
| `04-inventory-abilities-character-from-margin.jpg` | Inventory, abilities and character panels from margin data |
| `05-target-npc-cast-bar.jpg` | Target window and cast bar |
| `06-npc-hit-4039-4028-death-respawn-button.jpg` | NPC health dropping, death, Respawn button |
| `07-e2e-pass-map-after-walk-whereami.jpg` | Map after the e2e walk, with the `81 54` answer |
| `08-merged-stage4-e2e-pass-with-hud.jpg` | Merged build: Stage 4 nameplates and the HUD together |

## Architecture

```
proxy/BrowserSession.cs   margin: {t:"margin", charId, sections, records:[{type, name, hex}]}  (raw blocks, typed)
src/net/margin.ts         margin 02 background, 05 inventory, 06/07 abilities, 08 hardlines, 0a recipes, 0b contacts, 0d MOTD
src/net/game.ts           HUD RPCs, both directions (chat/tell, target, exp/info, abilities, inventory, missions, team, crew, where-am-I, respawn)
src/net/attrs.ts          attribute updates in 03 lists: own view (48 attrs), other players (36), NPCs (47); view deletes
src/ui/state.ts           HudState: the model, fed only by ProxyClient events
src/ui/data.ts            GameData: names, icons and maps from the install (lazy; starts when the page has an install)
src/ui/install/*.ts       gob.ts (GOB index, Info field offsets, records), sta.ts, atlas.ts, pixels.ts (BC1/2/3 + ARGB → RGBA)
src/ui/index.ts, dom.ts, style.ts   mountHud and the panels (vanilla DOM, CSS injected once)
```

- **The proxy stays a carrier.** It tags each margin block with its type and name but doesn't decode it. Decoding lives in TS, with unit tests.
- **The HUD only reads `ProxyClient`.** It uses the stored `rpcs`, `views` and `creations` plus `on()`, and calls `client.rpc()` to act. Apart from `play.ts`/`play.html`, the only change to Stage 2 files is an optional `records` field on the `margin` event type in `client.ts`.
- **Keyboard (when not typing):**
  - Enter: chat
  - Tab / Esc: next target / clear target
  - 1–0: ability bar
  - K abilities, I inventory, P team, J missions, M map, U character
  - Keys typed in HUD inputs are stopped at the HUD root, so play.ts's WASD never sees them.
- **Chat commands:**
  - `/t Name text`: tell
  - `/team …`, `/crew …`, `/faction …`
  - `/where`: `81 54`
  - `/invite Name`
  - `?anything`: server command

## Formats established

### GOB (`gameobjects.gob` in `packmaps/gameobjects.pkb` at 0x8af9d1..0x476488a)

Verified on the 7.6005 install, matching mxo-hd's `research/abilities/extract_catalog.py`:
- **Header:** 6 × u32 at 0x10, then an index of `count × (key, offset, size)` at 0x28.
- **Attribute tables** (`attrsAt` .. `componentsAt`, 44 MB): `u16 rows × (u32 len, name, type, offset, flag)`.
- **Record:** `name, kind, ?, ncomp, ?, ncomp × 5, storageSize, layout u16, table u16, component u16, ? u16, storedSize, storage`.
- **Name and icon:**
  - `Info/InfoID` (string id), `Info/IconID` (rezmap rid of a 32×32 A8R8G8B8 `.txa`) and `Info/MoreInfoID` sit at the table row's offset in storage.
  - Ability ids use the key `0x80000000 | id << 10`; items use the goid.

### `.sta`

`u32 header`, then `u32 id, u32 byte length, UTF-16LE` records. `stringtable_client` is rid 0x02000016.

### `atlas.xml` (loose)

- `ATLAS_PAGE` gives `ImageID` (a 512×512 `.txa`; the districts are BC2), `LowerLeft`/`UpperRight` as world x z, `Parent` and `Header` (a string id).
- Mapping: `u = (x - x0) / (x1 - x0)`, `v = (z1 - z) / (z1 - z0)`, with north (+z) up.
- **Confidence: good.** The marker lands on the map's own neighbourhood label for the neighbourhood the server names. A pixel-exact street alignment hasn't been measured.

### Margin data, as the server builds it (`MarginClient.loadCharacter`)

**Header:** `10 <u32 0> <charId> <u16> <count u8> <last u8> <type u8> <10 00 | 00 00> <u16 size> data`. The proxy forwards only `data`.

**Background (type 02):**
- `[8 × u32 appearance if returning] <trait u32> <first 32> <last 32> <background 1024> <exp> <cash> 01 <cq> <time> <7 × i16 rep> <contact mask> <in world> <16 fixed> <count> {attr 00 00 00 u16}`.
- `AddStringWithFixedSized(s, n)` writes n+1 bytes, so the strings are 32/32/1024 bytes.

**Inventory (type 05):** 9-byte rows, `slot u8, goid u32, 00 00, (count-1)*4, purity`, or `slot, 2e000000, descriptor`.

**Abilities (types 06/07):** 6-byte rows, `slot u16, descriptor u32`. The descriptor is `0x80000000 | id << 10 | level`.

**Contacts (type 0b):** a fixed block whose meaning the server doesn't document. It's exposed as words only.

### View attribute updates

- One mask byte per 7 attributes, with 0x80 meaning "more follow", then the values.
- Index tables:
  - own view: Object12 `attributesSelfView`
  - other players: Object12 `AddAttribute` second index
  - NPCs: `AttributeClass3827` second index
- The finder needs every set bit to be in the table and checks the values for plausibility. Like Stage 2's movement search, it is a heuristic until Stage 4's schema parser lands.

## Gaps

- **`.uia` layouts aren't used.** There's no decoder anywhere (mxo-research, mxo-hd), and a first look shows CUI class names, an 800×600 design size and sprite-sheet rids, but no documented geometry. The HUD uses its own CSS layout, with the client's chat colours from `colormap.xml` (hard-coded values, not read at runtime).
- **The Python UI isn't a spec.** `Monolith.ltp` holds game rules only (combat, abilities, missions, NPCs), no UI modules, so the HUD's behaviour comes from the server handlers and RPC docs. The chat/HUD UI lives in `client.dll`.
- **Hotbar shortcuts.** The retail hotbar lives in the UI config (margin 0x0c, only for the NativeQa fixture). The HUD bar shows the first 10 loaded abilities by slot, passives included.
- **Ability loads were never accepted** in this run, because the seeded loadout exceeds memory. The server's refusal text is shown. Loading on a character with free memory, or after unloading enough, should show `80 b2`; only unloads (`80 b3`) were seen accepted.
- **Item use:** `80 c6` on Health Boost 2.0 was refused (error 6, the generic refusal). The pill path through `80 b9` with the item slot (ConsumableItems) isn't wired yet.
- **Unknown RPCs on world entry** are counted but not shown:
  - `80 bc` (combat-tactic and buff modifiers, 38–45 per session)
  - `3a 05` settings
  - `7c` faction
  - `81 a9` URL
  - `80 a3` briefing
  - `81 67`/`81 68` combat
- **Crew and faction** were only seen empty. No crew was formed: `6e` crew invites aren't wired into the panel.
- **The second client ran in an iframe.** "Chat to a second tab" was done with a second `play.html` in an iframe, which is a separate document and proxy session, because the shared browser pane refused another tab (tab cap). It's the same code path as a tab.
- **Map scope:** only the 4 district pages and their neighbourhoods are used. Sublevels, interiors and the hardline overview aren't. Entities without a creation position aren't drawn.
- **Respawn.** After `81 4c` the server also sends `80 fd` (jack-out finish, to the Loading Area), which Stage 2's session doesn't follow; the HUD only shows the heal.

## Server proposal

None needed. Everything above works against the unmodified server.

## Next steps

1. Decode the `80 bc` modifier records into a buff bar, and `81 67`/`81 68` into combat text.
2. Use pills through `80 b9` with the inventory slot (ConsumableItems).
3. Investigate a `.uia` decoder (measure the container across all 226 files) to place panels and draw the retail art.
4. Draw the target selection in the 3D view once Stage 3 avatars exist, and pick by click.
5. Cache the GOB Info-field table in IndexedDB (it's derived per install, never committed) so a cold start doesn't re-read the 44 MB of tables.
