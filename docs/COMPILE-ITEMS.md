# Compile Items (969)

Compile Items now owns a server session bound to the activating Code Compiler Tool's bag slot. Opening the UI never compiles or consumes anything. Both existing execution paths (`60` stored-code materialization and `81 2e` recipe assembly) require that same live session and tool. The Loading Area's separate `60` path still works without an in-world session.

## Primary contract

The shipped string table's `010000d9` says to use a Code Compiler Tool to compile an item from an item code in central storage. Reproduce by reading `resource/string_tables/stringtable_client.sta` with `mxo-research/tools/client-data/sta.py` and `rezmap_ltb.read`; title `0100008a` is Compile Items. These are the `Info/MoreInfoID` and `Info/InfoID` in `data/ability_catalog.json`, resource969 `CompileActivateAbility`.

The catalog stores `RequiresTool`, `UsesUI`, `NonCombatOnlyAbility`, `IsAToggleAbility`, `AbilityIsExclusive`, `IsInterruptable` as1. Its while-enabled duration-type2 modifier targets attribute968, with no numeric bonus, cast time, IS cost or recast field. Parent277 (`CompileAbility`) grants969. `ClientRequiresTool` keeps this activation out of the ordinary Actions ability list; activate compiler1271 from inventory. The session does not manufacture a second recipe executor or an IS cost.

Binary evidence below is from client.dll SHA256 `cb5ffcc6bb046fc01e9b10cd8e0c5aa86a82ce8a6a50549c0af6b5c55f79cf3a`. Reproduce read-only with `mxo-combat-inspect.py dis ADDRESS SIZE`:

* `621ed3d7..621ed3e3`: item activation calls `621ecf10(ability,1,toolSlot)`.
* `621ecf26..621ecf3d`: the generic ability request stores that flag and tool slot. `621e5129..621e5138` serializes tool at packet+0x25 and flag at+0x26, body offsets35/36 in the41-byte `80 b9` body. The consumable-slot parser cannot parse close: it intentionally only recognizes flag1.
* `620806f0..62080738`: Compile-window close looks up `(969,968)`, tests its active state, then calls the same sender with `(969,0,window.toolSlot)`. Therefore start1 is idempotent, close0 ends only the matching slot; a repeated start is not a toggle-off.
* `621e123c..621e1276`: an on linked modifier with attribute968 calls `621d0ad0(sourceAbility,pendingToolSlot)`. `621d0ad0..621d0b58` explicitly distinguishes969 from970, opens the corresponding UI and stores the tool slot in compiler+0xc1 or writer+0x145. This is why969 uses `80 bc 1d` linked968, with source969, and the normal `80 bd 05` exclusive marker. Record IDs come from the shared session allocator.
* `620836b0..6208378c`: the compiler button sends `60`, decoded stored goid, archive slot, personal-inventory0, tool slot and FromCrafting1. This is distinct from `81 2e` recipe assembly.

`ability/hacker/crafting.py` has separate Compile subject/deactivate callbacks: subject plays stand-type idle; deactivate restores standing idle only if still in that stance. Native UI and animation acceptance remain a native check, not a headless claim.

## Authority and cleanup

`CraftingSession` serializes start, close, validation and executor authority on `ClientData.craftingSync`, shared with both crafting handlers. It snapshots the district and world generation. Every execution rechecks ownership of compiler1271 in the exact slot, loaded969 (including277's grant), in-world/non-LA/alive/noncombat status and ability control gates. A different compiler slot cannot borrow a session. Invalidating the original tool ends it instead of allowing a later replacement request to resurrect it. The writer970 shares this state with its own tool531 binding; switching modes ends the old record before starting the new one. Both sourced scripts use typing stance3, which restores standing on cleanup only if still typing.

Matching native close, another ability request, entering combat, positive health damage, death/control clear and hardline/LA transitions send the linked record off and toggle off once. The view tick checks tool loss, unload and control/world eligibility even without another compile request. A new world clears stale state without replaying the prior world's records. Reconnection creates fresh ClientData. Accepted displacement ends the shared typing session before a window-close RPC, following the [retained Writer trace](WRITE-CODE.md#movement-and-session-close). The Compiler shares that existing protocol and typing lifetime. A yaw update or repeated position leaves the session active. If a timed compile is pending when the player moves, it returns `61 01` and keeps the code charge and Info. Positive damage and other ability requests continue to use the local interruption policy under the stored exclusive/interruptible flags.

`?compilesession [off]` reports/revokes the actual session only with exact `MXO_DEV_COMMANDS=1`; it cannot grant a tool, load an ability, start a session or compile an item. Existing `?compile` remains a separately gated deterministic QA shortcut; it is not the native activation path.

## Ordinary item-code contest cost

The shipped `crafting_server.py:CompileTest` debits Info before evaluating the contest. A completed ordinary `60` contest now spends the validated quote even when the roll fails. It reports `61 01`, updates the displayed Info, and preserves the archive charge. A win commits the charge, item and Info together. Cancellation and invalid or stale requests return without a debit. The stock fixture `ability-parity-starter-compile-contest-spend` exercises a guaranteed failure followed by an Analyser write and a successful compile.

## Remaining economy boundary

The `60` executor materializes owned ordinary item and equipment codes as
well as the documented subset of bits and fragments. The existing `81 2e`
executor assembles known recipes with its script-backed contest and cost.
Ability-code copying, full archive purity rules, and compile XP remain open.
Ability 969 remains partial in the generated audit.

## Owned equipment codes

The Compiler and Loading Area accept owned ordinary codes with a valid
explicit charge count when the named item is a craftable recipe result with
a known price and complexity. The stored `DefaultCodeCharges` field applies
to new codes created by the Writer. Existing codes keep their own charge
count and encoding. The exact owned slot is checked again within the atomic
item, charge and Info transaction.

In `compile-owned-equipment-code`, Redpill Special (2565) has complexity 1,
VendorPrice 10 and no authored default charge count. The disposable fixture
holds two direct charges in archive slot 400 and an owned Compiler in bag 1.
Compile once in world with skill 50 for a three-second guaranteed contest.
Compile the remaining code from the Loading Area Code Archive. Each success
adds one separate revolver and debits 1 Info. The code goes from two charges
to one, then disappears.

## Loading Area compile refusals

The Code Archive's Compile button at `0x620400a9` calls the
`60` sender at `0x621d4b90`, which sets the inventory-busy byte.
The stock `61` handler at `0x621ca250` forwards the result to
the in-world Compiler window (ID `0x2b`). The Loading Area cursor
stays busy when it receives only that result. An Archive refusal sends the
[no-op cursor release](CENTRAL-STORAGE.md#what-the-server-does-ours-from-the-above)
alongside its original `61` result and a visible reason. On success the
ordinary bag and archive updates release the cursor.

Use `loading-area-compile-refusal` from Mara Central booth 152
(17000,495,2300). In **Equipment > Code Archive**, compiling Lock Pick at
100 Info returns `61 04` and keeps both codes. In the same window,
compile Redpill Special for 1 Info. The headless replay also verifies the
full-bag and depleted-code refusals.

## Reproducible verification and native handoff

Units exercise native start/close parsing, exact tool/world/eligibility authority and on/off wire records. Fresh headless `compile-session-authority` proves both executors refuse no-session requests, zero-IS activation emits UI state without producing items, repeated start is idempotent, wrong tool and stale close are refused, matching60 consumes one owned source, and close/tool loss/unload revoke authority. `compile-storage-depletion` and `native-crafting-requests` preserve successful native recipe behavior after tool activation. The fresh relog also verifies the new helper stays disabled with dev commands0.

Native preparation is for Claude only. Use the PR's exact full pinned head, build matching Release server and NativeQa, inspect `--fixture-plan compile-items` (must report dev1) and `--build-info ROOT 2,17,277` before setup. Run NativeQa with mode `compile-items`, default focused loadout2/17/277, owned unloaded discipline ancestors, compiler1271 in bag1, bits4..11 and ordinary Antibiotic2399 item code in archive slot400. The fixture retains source/snapshot assembly hash equality and records `CompileItemsQa=true` provenance. Do not execute setup while a different native lock/session owns the client.

One pass on that pinned head: double-click compiler1 first. Confirm outgoing `63 01 6b`, same-slot acknowledgement `65 01 00 01 00 00`, explicit refusal text, bag1 unchanged and clock cursor released. This must not open Compile. Then right-click compiler1 -> **Activate Item**; record outgoing969/tool1/flag1 and incoming source969 linked968/toggle-on, visible Compile UI and stand-type idle. Confirm opening alone changes no cash/archive/bag item. Close the UI: record969/tool1/flag0, matching record/toggle-off, closed UI and standing idle. Reopen, expand the consumables category and select the Antibiotic item-code row. Click Compile once: record `60 5f 09 00 00 90 01 00 01 01`, receive `61 01` and the unsupported-compilation notice, and verify cash, archive charge and bag remain unchanged. This tests a real listed row and reliable refusal; it does not claim successful item-code compilation. Stored Code Bits are deliberately absent from this UI; their bounded successful compilation is headless-only. Reopen, unload parent277 or move/remove the compiler and verify session/UI off; reload/restore/reopen. Enter combat or take damage and verify off, with no stale replay materialization. Leave for LA and return, checking no old state survives and the LA's separate stored-code operation still works. Record native animation/UI differences as failures, not cosmetic execution success. No native pass is asserted here.


## Native follow-up source evidence

The same pinned client binary explains the missing Code Bit row. `620827d0..620828ce` scans all 0x208 archive slots. Nonzero entries with the sign bit set and bit `0x04000000` set are skipped (`62082811..25`); this includes every `0x84000000 | GOID << 7 | countMinusOne` stored Code Bit/fragment. Ordinary item codes have no ability/code flags, decode by `(value >> 7) & 0x7ffff` (`62082842..45`), resolve the item prototype and category, then populate rows (`62082a75..62082acd`). The native fixture seeds Antibiotic (GOID2399, catalog HealthReplenishPill, recipe in `data/recipes.csv`), value `2399 << 7` plus one charge in level1, slot400. The actual UI list/selection remains Claude's native acceptance check; source filtering alone is not a screenshot claim.

The selected row uses `620836b0..6208378c`: slot+0x28 identifies its archive entry, packed value is decoded to GOID, `62080400` constructs opcode60; the sender writes GOID at+1, archive slot at+5, personal0 at+7, tool at+8, FromCrafting1 at+9. Existing `StoredCompile` always replies61 and explicitly refuses ordinary item codes without changing resources. No new item economy or encoding flag is invented.

Double-click equip remains distinct from activation. The server now refuses unsupported tools, missing/short/overlong/out-of-range mount requests, invalid weapon destinations and mismatched clothing destinations, with an explicit notice and a same-slot65 acknowledgement. This no-op acknowledgement is a deliberate server policy grounded in the client consumer, not a claim that retail emitted a particular refusal opcode. `62179955..621799b2` dispatches65/personal0 to `621e1960`. At `621e1971` it calls `62019fe0`, which clears UI busy byte+0x25 and calls cursor setter `620a7520(0)`. `621e1980..621e19c7` saves the source's entire12-byte descriptor, copies destination to source, then saved source to destination: identical indices preserve every descriptor byte, with no delete/free/decrement branch. It refreshes both affected slots and the pending inventory action manager (`622609c0`, `62261060`) and emits the normal swap event. Malformed requests without a safe slot use slot0 swapped with itself; valid refusals use the original source. No server inventory or RSI mutation occurs. Native clock release still requires the one-pass check above.

The `compile-session-authority` fresh scenario covers these real63 refusals, preserves tool ownership and inactive session, retains automatic weapon double-click/unequip, sends the native2399/slot401/tool3 request and verifies61 refusal, source/charge/cash/bag invariance, then still performs the bounded successful bit compilation and lifecycle checks. Unit tests cover refusal frame safety and the shared native fixture mode decision. Remaining and health-callback fixtures keep their Disguise Tool; compiler mode retains its compiler.
