# Stage 8, lane A: items, abilities, casting and level-up

**Result: `play.html?e2e=items` passes live against mxo-hd `ad8aa10bd`** (proxy `--repo .local\src-ad8aa10bd`,
`MXO_MOBS=world MXO_AGGRO=0 MXO_DEV_COMMANDS=1`, observer on). Every step goes through the client's own windows
(`.uia` layouts and art from the install) and the records mxo-hd's handlers parse; nothing is faked on the client.
`?e2e=relog`, `?e2e=fight` and `?e2e=travel` still pass on the same build (below).

| Area | What works | Where |
|---|---|---|
| Inventory and paper doll | Six bags of 16 (slots 1–96) and the worn slots 0x61–0x6a in `Inventory.uia`; drag or click-click moves (65), equip (63, auto slot 6b) and unequip (64), merge onto a same-item stack (67), split from the right-click menu's "Split Quantity..." and "Choose Amount" (68; `src/ui/items/split.ts`), double-click use, two-click recycle (5d) | `src/ui/items/inventory.ts` |
| Live outfit | The server's own-view RSIDescription after 63 / 64 rebuilds our avatar; other players' avatars follow their RSI updates; the observer sees the same RSI | `src/ui/items/mount.ts`, `play.ts` entity hook |
| Pills | A known pill goes through the cast path (`80 b9` with the bag slot, `[34]=08 [35]=slot [36]=01`), anything else through `80 c6`; the buff bar shows the `80 bc` modifier with its duration and the 30 s own recast; a refusal (`80 ba`) is a chat line | `context.ts use()`, `src/net/items.ts PILLS` |
| Corpse loot | `Container.uia` opens on `81 1a` + `81 19` after a kill: Information and items with GOB names and icons; Take All (`81 1f` → `80 e4`, `5e`/`69`, `81 20`); Close (`81 1a`); reopen a corpse (`80 c7 … 05`) | `src/ui/items/loot.ts` |
| Central storage | `LoadingArea_CentralStorage_Items.uia`: deposit (`62 <bag> 6b 01`) and withdraw (`62 <storage> <bag> 00`) in the Loading Area; the server's `81 18` refusal elsewhere is shown in the window | `src/ui/items/storage.ts` |
| Abilities window | `InGame_Abilities.uia`: archive and loadout, list and tree tabs, the memory meter (capacity by level, cost from the GOB), Load/Unload (`80 ae`, prerequisites batched as the client does), the server's MODAL refusal shown in the description pane | `src/ui/items/abilities.ts` |
| Upgrade window | `LevelUp.uia` Abilities tab (`80 b7` → `80 e7`/`80 e4`/`80 b8`, cost computed as `AbilityTraining.Step`) and Attributes tab (`80 b5` → `80 b6`, pool = level − 1 − spent, cap 30); opened from the character window's Upgrade button | `src/ui/items/levelup.ts` |
| Casting | Non-combat (Hyper-Sprint: `80 bd 05` exclusive buff, own-view EffectID FX) and ranged (Logic Barrage 1.0 at an NPC 400–1,300 units away: `80 ac` cast bar, `80 bd` cooldown, `81 67`, the hit, the kill, the loot) through the HUD's cast path | `src/combat/effects.ts`, `hud.send.cast` |
| Level-up | `?addexp` / kill experience: the level-up line, the `81 8c` advice windows, a toast with the free attribute points, FX_CHARACTER_LEVEL_UP on the avatar | `src/ui/items/index.ts`, `mount.ts` |

## Evidence

### `?e2e=items`, run of 2026-11-25 13:17–13:18 (fresh DB, fresh character `Itm…`, ad8aa10bd)

`pass: true`; every phase passes. Key numbers:

| Phase | Result |
|---|---|
| Level-up | `?addexp 16482500`: level 1 → 20, MaxHealth 1,100, five `81 8c` advice windows, the level-up line, 6 toasts |
| Equip | Coat 47260 from slot 1: `63 01 6b` → `65`, `65`; own RSI `0280114208c8003123…` → `0280158208c800312a…` (coat 5→22, coatcolor 3→10); our avatar rebuilt (`rsi:…2a…`); the **observer's** view 52 got the identical RSI |
| Pill | Health Boost 2.0 (39412) from slot 2 through the cast path: `80 ac`, `80 bc`, `5f`, `80 bd`; MaxHealth 1,100 → 1,300; buff record ability 188, stat 106 +200, 599.4 s left; own recast 29.4 s; count 1 → 0 |
| Load and cast | Hyper-Sprint (184): unload (`80 b3`), load (`80 ae … b8 00 00 00 14 00` → `80 b2`), cast: `80 bd` (exclusive on), four `80 bc` modifiers on the buff bar, EffectID 0x12463119 played twice on our avatar |
| Attribute | Upgrade window, Reason +1, Apply All: `80 b5 04 00 01 00 00 51 00 00 00 01` → `80 b6` ok; Reason 8 → 9, pool 19 → 18 free |
| Unequip | `64 65 00` → `65`; coat back in the bag; RSI coat 0 (the server zeroes the part rather than restoring the creation coat) |
| Stack | Three `?additem 7332` → one stack of 3 (`5e`, then `69 01` counts); split 1 (`68 02 6b 01…`) → 2 + 1; merge (`67 04 00 02 00 00`) → 3; move (`65 02 00 60 00`) → slot 96 |
| Ranged | Logic Barrage 1.0 (57, owned at level 0): Upgrade window +1 (`80 b7 39 00 06 00 01`, Information 1,000 → 800, `80 b8` level 1); load batched its discipline Hacker Style (1006); `?weaken 1`; cast at E Pluribus Neo Crusader 532 away: `80 ac`, `80 bd` (3.1 s cooldown), `81 67`, experience, `81 1a` + `81 19`; NPC dead; our position unchanged (0.00) |
| Loot | Window visible with 1,185 Information and Code Bit 8 (7339); Take All: `80 e4`, `5e`, `81 20`; Information 800 → 1,985, Code Bit 8 in the bag |
| Storage | Outside the Loading Area: `81 18` status 0x0c00029c (InvalidTransaction), shown as "Central storage is only open in the Loading Area."; `?die`, respawn into the Loading Area (district 901); deposit the 3 Code Bits (`5f`, `5e` storage entry 14, `81 18` 0); withdraw to slot 4 (`5f` storage, `5e` bag); out through Richland.Mara (Central) (152) back into the world |

Final run on the committed code: 13:30, a second fresh server, after `?e2e=fight` on it: pass, all phases.
Earlier runs the same day: 13:02 (the committed e2e, before the extra phases) and 13:12 / 13:13 (all phases) passed too.
One 13:12 run failed only because an unrelated MODAL broadcast ("Player with View ID 5 jacked out!") ended the
load wait early; the wait now ignores MODAL lines that aren't about abilities.

### Other e2e runs on ad8aa10bd (same server, after the changes)

| Run | Result |
|---|---|
| `?e2e=relog` | pass: nav, avatars, indoor, select; relog distance 0; the observer deleted our view after 30.9 s |
| `?e2e=travel` | pass: 5/5 trips, leak, respawn through the Loading Area, elevator |
| `?e2e=fight` (fresh server) | pass: E Pluribus Neo Crusader died in 8 rounds; gunfight 4 shots, Blood Noble died; clips, damage match |

**Run `?e2e=items` last on a server, or on its own.** Its ranged phase uses `?weaken 1`, which leaves every hostile
NPC within 5,000 units at 1 health for the rest of that server's life. A `?e2e=fight` run after it on the same server
failed only its gun check: the Lupine Scrapper died in the close-combat round before a shot was fired (`shots 0`).
On a fresh server `?e2e=fight` passed (above).

### Screenshots (notes folder `s8items-evidence/`, not in the repo)

- `00-preview-upgrade-inventory-offline.jpg`, `01-equip-coat-47260-avatar-paperdoll.jpg`,
  `02-unequip-coat-back-in-bag.jpg`, `03-abilities-loadout-memory-7of50-hypersprint.jpg`: the previous agent, on 93bd36ca4.
- `10-central-storage-loading-area-deposit.jpg`: the storage window in the Loading Area with a stored Code Bit 1.
- `11-ad8aa10bd-equip-coat-avatar-paperdoll.jpg`: the coat on the paper doll and on our avatar (third person).
- `12-pill-health-boost-buff-bar-and-level30-refusal.jpg`: the Health Boost buff on the buff bar and in the combat
  log; the level-30 pill's refusal ("Health Boost 3.0: refused (not now).") at level 20.
- `13-ranged-kill-loot-window-levelup-toast.jpg`: Logic Barrage kill, the loot window (21,725 Information, Code Bit 8),
  the level-up toast and FX (level 34 from the kill's experience).
- `14-upgrade-window-attributes-pending-raises.jpg`: the Upgrade window's Attributes tab with raises pending.

## Fixed on the way: the cast-time animation moved us

Every ability with a casting time makes the server send our own view
`02 00 01 28 <ctr> 40 00 29 <anim u32> 00 01 <x y z f32> <time u32>` (`PlayerPackets.sendPlayerAnimation`, also
`?playanim`). `src/net/views.ts` read action 0x29's block without the u32 animation id, so the position came out
shifted by four bytes: `server set our position to 0.0, 17020.0, 495.0`. The client then walked from there and sent
that position to the server. Action 0x29 now reads `anim u32` before the ability context (unit test in
`tests/views.test.ts`), and `?e2e=items` checks that a ranged cast leaves our position unchanged. This is a small edit
in a shared file (`readState`, two lines and a field on `AnimBlock`); it was found by this lane's ranged cast.

## Fixed: the ranged-phase flake (follow-up, server `aef3bbaca`)

**The failure.** In the final sweep, server B: Logic Barrage at E Pluribus Neo Crusader, 126 units away. The records
were `80 ac`, `80 bd`, `81 67`, `81 68`, `2e`, with no refusal, no death within the fixed 12 s, and no corpse for the
loot phase.

**Cause.** The distance was not it.
- Logic Barrage is a free-cast viral attack. Before damage, the server rolls our viral accuracy against the NPC's
  defence (`FreeCastViralContest.Npc`, called from `AbilityTargets.LandOne`). The `81 67` line says which way it went:
  - `0x240000f1`: a hit, values `[attack, 0, defence, 0]`;
  - `0x240000f2`: a deflect, which does no damage and gets no refusal.
- A fresh level-20 character rolls on bonus 0 against bonus 0 (`inputs=0/0`): live rolls 39/25, 47/3, 50/34 and
  others, mostly hits, but not always.
- After a deflect the 1-health NPC (`?weaken 1`) fights back (`AbilityTargets.Land` → `MobAggro.Retaliate`).
  E Pluribus Neo Crusader is a gunman and opens fire: the sweep's `81 68` lines. The old phase never cast again.
- Checked on a throwaway server with the server's QA draws forced to a deflect (`MXO_FREECAST_VIRAL_QA=1`, attack
  draw 12000, defence draw 30383, so rolls 22/58), from 430 units:
  - three deflects (`hit=False qa=True`);
  - `[AGGRO] E Pluribus Neo Crusader opens fire on <char>` at 4.3 m, hits of about 349;
  - the 1,300-health character died in the fourth round, and the next cast was refused because the caster was dead.
  - Excerpt: `followup-evidence/forced-deflect-server-log.txt` in the notes folder.
- On a normal server a cast from **64 units** hit (47/3) and killed the same NPC type, with its loot window. So
  distance changes neither the roll nor the retaliation.

**Fix** (`src/ui/items/ranged.ts`; the phase moved out of `mount.ts`).
- **Target.** The nearest NPC in the 400–1,300 band (the passing runs' setup) is chosen (`pickRangedTarget`). With
  none in the band, the phase steps back from the nearest one to 700 units (`retreatPoint`, through play.ts `walkTo`,
  a new optional `walkTo` on `ItemsHostOptions`). If a wall is in the way, it tries the spot turned ±0.5, ±1 and
  ±1.6 rad around the NPC.
- **Waits.** These follow the server:
  - the contest line (`81 67`, parsed by `src/net/ability-message.ts`), the NPC's death or a refusal (`80 ba`), with
    a 10 s safety cap;
  - on a hit, the death (at most 5 s);
  - on a deflect, the cooldown from `80 bd`, then another cast at once (up to four casts);
  - on silence (the cast fizzled: out of range or sight), another NPC.
- **Result.** Each cast is recorded in `ranged.cast.attempts` (`outcome`, distance, ms). `feetMoved` is measured from
  the last cast to its outcome, so retaliation can't fail the cast-animation check.
- **Tests.** `tests/ability-message.test.ts` (5): the `81 67` layout built as `AbilityMessages.Build` writes it, hit
  and deflect, a truncated record, target choice and the stand-off point.

**Live.**
- `?e2e=items` passed on three fresh servers (each run last on its server):
  - Blood Noble at 804, 628 units, and E Pluribus Neo Crusader at 415;
  - one cast each, a hit and the kill in about 2.1 s;
  - loot and storage passed.
- The step-back, driven live with the same functions: 120 → 700 units in one try.
- The forced-deflect run above failed as it should: three deflects, then the refusal of a dead caster.
- On the same build: `?e2e=travel` (×3), `relog` and `fight` passed. `items` ran last on each server.
- **After merging master (followup2: per-row loot, up to six kills for a single-item corpse).** That phase casts
  through the same `castUntilHit`: a deflected NPC is cast at again after the cooldown instead of being left shooting.
  - One fresh server: `?e2e=travel`, then `?e2e=items`, both passed.
  - The items run also met a second silent failure: the first cast (E Pluribus Neo Crusader, 597 units) logged
    `[ABILITY] Sight blocked ability 57 on view 16` (`AbilityTargets.Land` → `CombatSight.Between`): no line, no
    refusal.
  - The phase saw no outcome within 10 s and moved on to the next NPC: Blood Noble at 952, a hit (83/36) and the
    kill.
  - The single-item take passed.

## One `.uia` module registry (merge with master, 2026-11-25)

Lanes A (items) and B (missions) each wrote a `src/ui/uia/modules.ts`. The merge keeps **one**: lane B's API is the
canonical one (`registerUiaModule({ id, layouts: [{ key, rid, root, file }], build(host) })`, `UiaModuleHost`,
`ModuleWindow`, windows returned in the instance's `windows`), extended with what lane A needs:

- `host.mount(key, roots?, { id?, visible?, movable?, follow? })`: mount by layout key (a module layout or a
  `HUD_LAYOUTS` key such as `inventory` / `abilities`), undefined when the install lacks it; `id` defaults to the key,
  `visible` to false. The layout-object form `host.mount(layout, roots, { id })` is unchanged.
- Window names beyond the HUD's `WindowName` (`ModuleWindowName`: `upgrade`, `loot`, `storage`), for
  `instance.windows` and `host.toggle`.
- `ModuleWindow.onToggle(open)`: called by the default show/hide before it applies; returning false cancels (loot sends
  `81 1a` when its window is closed by name).

`src/ui/items/*` now return a `win: ModuleWindow` from each builder; `index.ts` collects them as `windows`
(`inventory`, `abilities`, `upgrade`, `loot`, `storage`). There is **one Container window**: the items loot window
shows every `81 19` (it now reads the title string id at offset 2, so a mission container keeps its name); the missions
module's own `missionLoot` view is used only when the items module is absent. `tests/uia-modules.test.ts` checks both
modules register and that layout keys are unique and don't shadow HUD layouts.

Known overlap left as is: a level-up shows both lane B's EventMessage icon / dialogue line and lane A's toast.

**HUD Inner Strength after a Hyper Jump** (reported by lane D): the jump reply is an own-view update with part mask 03
(state and attributes); `HudState.onView`'s pattern search only matches mask 02, so the debit never reached the HUD.
`play.ts` now passes every decoded own-view update's attributes to `HudState.onSelfAttrs` (IS, IS max, health, max
health). Live: the HUD goes 100 → 80 within 24 ms of the jump, then 88, 96, 100 as the server regenerates it (5.5 s).
`?e2e=world` still reports `innerStrength.after` 100 because it samples about 15 s after takeoff.

**Live after the merges** (mxo-hd `ad8aa10bd`, fresh disposable servers, label `web1`): server 1 (master `55623aa`):
`?e2e=mission` (Courier, 60 s), `?e2e=social` (vendor, peer, trade, compile, chat, groups, emote), `?e2e=relog`
(distance 0, observer delete 30.9 s), then `?e2e=items` (all 9 phases): pass. Server 2 (master `6e9985f`, lane D in):
`?e2e=world` (create, props, music, jump, hyperJump, runLock, trip), `?e2e=mission` (Courier, 67 s), `?e2e=social`
(all 7 steps), `?e2e=relog` (distance 0, 30.7 s), then `?e2e=items` (all 9 phases, loot window shown): pass.

## Protocol notes (all from mxo-hd `ad8aa10bd`, read-only)

- **Stacks:** `?additem` and loot use `InventoryHandler.AddItem`: a stackable item joins a same-item stack with room
  and the server sends `69 01 <slot u32> <(count-1)<<2 u32>`; otherwise `5e` into the first free slot. Split `68`,
  merge `67`, move `65` are `StackHandler`'s; a move onto a taken slot is refused, so the window only moves into free
  slots and merges same items.
- **Unequip** zeroes the coat part and its colour (`processUnmountItem`), it does not bring back the creation coat.
- **Storage:** `CentralStorageHandler.IsOpenFor` = `DistrictIsLA()`. Every refusal is `81 18 <single> <code> <status>`
  with an LTPS code (`CentralStorage.cs` 35–49; `STORAGE_STATUS` in `src/net/items.ts`). No SYSTEM line comes with it.
- **Ability kills drop loot:** `CombatHandler.ApplyAbilityToNpc` → `RewardNpcDefeat` → `NpcLoot.Drop` (`81 1a`, `81 19`
  to the killer only).
- **Upgrade window** lists the loaded abilities, as retail; an ability owned at level 0 (new characters own several)
  is upgraded through the window by id before it can be loaded.
- **Hyper-Sprint** is an exclusive buff (`80 bd 05 … 01`): no duration and no cooldown; its four modifiers stay until
  dismissed (`80 bb`) or replaced.

## Hotbars

The HUD's ability bar is the loadout (the first ten loaded abilities by loadout slot). The loadout itself is
persisted by the server (`80 ae` / margin 06), so the bar comes back after a relog with the same abilities; arbitrary
shortcuts (items, abilities in a chosen order, more rows) are not persisted: **the server doesn't store hotbars**.
Its only use of the client's `81 8d` CLIENT_SHORTCUT_ADDED is the tutorial (`RpcManager.cs` 143 →
`TutorialMission.OnShortcutAdded`). Lane D owns the extra rows and bindings; the proposal is below.

## Server proposal

1. **Persist hotbar shortcuts per character.** What: store each `81 8d <type u32> <inventory slot u32> <class data u32>
   <instance data u32>` against the character and a bar/slot index, add a matching remove record, and send the saved
   bars back at world entry (after the ability list, before `05`). Why: retail players' bars survived relogs; today
   only the loadout does, and a browser client can't fall back to local files across devices. Evidence:
   `hds/world/Client/RpcManager.cs` 143–144 (dispatch only to the tutorial), no table in `SQL/reality_hd.sql`
   (`grep -i shortcut` is empty). Until then mxo-web derives the bar from the loadout.
2. *(Done by mxo-hd PR 1189; see Follow-up 2.)* **Take a single item from a corpse.** What: a handler for the client's per-item loot take (the Container window's
   item click; `CLIENT_LOOT_ALL` 0x117 is declared in `NetworkProtocolHeaders.cs` but nothing dispatches it), answering
   with `81 20` for that item. Why: today only Take All (`81 1f`) exists, so the window can't leave an unwanted item.
   Evidence: `RpcManager.cs` 386 handles only `CLIENT_LOOT_ACCEPT`.
3. **Send a status line with storage refusals.** Minor: `81 18` refusals come without a SYSTEM line; retail's client
   shows its own LTPS string, which mxo-web maps by code. No change needed if the client strings are the intended
   path; listed so the mapping in `STORAGE_STATUS` is checked against a retail capture when one exists.

## Follow-up 2 (mxo-hd `aef3bbaca`)

### Single-item corpse loot (PR 1189)

- **Server route.** `81 1b <ListID u32> <ObjectID u32 = GOID> <InstanceData u32>` (14 bytes) is live in the vendored
  build (`.local/src-aef3bbaca` `RpcManager.cs` case `0x11b` → `NpcLoot.TryTakeOne`). InstanceData is the window row's
  leading u32 from `81 19` (`00 00 00 <flags>`, so `0x08000000` for the mission item, which goes through
  `MissionRuntime.OnMissionItemLooted`). ListID isn't read; we send the `81 19` u32 at offset 12 (0). The reply is the
  same `81 20` as Take All, with InfoAmount always 0: **Information comes only with Take All**.
- **Not a stock action.** client.dll 7.6005 compiles `81 1b` but never sends it (mxo-hd docs/CLIENT-ACTIONS.md
  "Looting single items"); the stock Container window has Take All only. This is a server route only non-stock
  clients use, and **Take All stays the faithful default**; the per-row Take is a web-client extra.
- **Client.** Each Container row has a Take button (`0x0100001b` "Take") and double-click: `I.lootTakeOneRecord`. The
  model removes the claimed row (the mission row by its 0x08 flag, an item by GOID, one copy) and keeps the corpse's
  Information unless the pending request was Take All (`ItemsModel.lootPending`).
- **Live** (`?e2e=items`, fresh server): E Pluribus Neo Crusader's corpse, 4,345 Information and Code Bit 8 (7339).
  The row's Take button: `5e` + `81 20` claimed [7339], bag 0 → 1, our Information 800 → 800, the corpse kept its 4,345;
  then Take All: `80 e4` + `81 20`, 800 → 5,145. All nine phases pass. A corpse rolls no item about a quarter of the
  time (`NpcLoot.Roll`), so the e2e then kills more of the weakened NPCs (up to six) until one has an item. The mission
  row path is covered by unit tests only (no mission corpse in the e2e).

### The 3D character in the Status and Inventory windows

- The original draws your character in `StatusBase_CharacterRenderPlaceholder` (Status_Base.uia, 192 × 258) and in the
  paper doll (`Inventory_PaperDoll_Background`, 107 × 179, behind the worn-slot buttons); ours showed a white panel
  of text there. `src/game/character-preview.ts` now draws **your own avatar's CharacterModel** (the one the world
  draws, so the RSI and equipment follow the server's own-view RSIDescription) idling, into a canvas inside each widget.
  The Status panel's background text moved to that widget's tooltip.
- **Cost.** It renders only while one of the widgets is on screen (polled at about 3 Hz otherwise), at the widget's CSS
  size (capped at 256 px), at most 30 fps, no MSAA or post chain; its own CharacterRenderer on the shared device; the
  model's buffers and textures go 10 s after the windows close. Measured live: 0.2 ms CPU per frame for both canvases.
- Screenshots: `followup2-evidence/02-status-and-inventory-character-preview.jpg`, `03-inventory-character-preview.jpg`.

### Live runs

Server 1: `?e2e=social`, `?e2e=relog`, `?e2e=items` pass (that corpse held only Information, which led to the retry
kills). Server 2: `?e2e=social`, then `?e2e=items` pass with the single take above.
`followup2-evidence/e2e-results-aef3bbaca.txt`.

## Gaps and next steps

- **Ranged weapons from the inventory** (equip a gun into 0x69, Free Fire) are the combat lane's gunfight; this lane
  checks only that a gun equips into the weapon slot (EquippedItemID) through the paper doll.
- **Level-up past the seed:** levels are raised only through `?addexp` (dev) on a fresh character, with
  `MXO_AGGRO=0`; the seeded characters stay at level 10. A ranged kill of a high-level NPC gives a lot of experience
  (level 20 → 34 in one kill in a manual run), which is the server's own reward.
- **Recycle** (`5d`) is wired to the window but not in the e2e (it destroys the item for Information).
- Loot reopen (`80 c7 … 05`) is wired, not exercised live.
