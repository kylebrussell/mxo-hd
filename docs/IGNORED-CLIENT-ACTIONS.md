# Remaining client actions (P7)

This is an audit of **every row marked ignored on master `10e2cdf`**, rather than a claim that every request has retail parity. Native QA is pending. Client files and captures were inspected read-only. The server's new support service, knowledge articles, compilation policy and GM text reports are explicitly local policies.

## Implemented behavior and authority

* `2a <Afk u8>` updates AFK in the own view (47), existing observer views (35), and subsequent creation records. Tells to an away player still deliver and tell the sender the recipient is away. AFK is session presence, not a database setting. `62240b40` allocates the two-byte request; Object12 maps its attributes.
* `81 4d <ElapsedTime u32>` returns that same unsigned field. Retail echoed it; `62143a6c` allocates six bytes. It is not repurposed as a server timestamp.
* `80 c6 <bag slot u16>` resolves the authenticated player's slot to the existing supported consumable and calls the same inventory effect/timer/removal path as `80 b9`. Dead, duel-defeated and incapacitated players cannot use this alternate sender. Unsupported consumables remain unsupported. The four-byte constructor is `621d35c0`.
* `81 10 <StringID u32> <CloseUI u8>` invalidates the vendor session only for an exact five-byte body with CloseUI=1. CloseUI=0 and malformed shapes do not close it. Opening a vendor records actual data-loaded stock and district; buying requires a current session and a listed item; selling requires a current session. Unknown IDs no longer open an unrelated fallback vendor, and district is part of lookup. World-generation/district changes invalidate the session. Vendor proximity is still the existing interaction policy; this does not claim a reconstructed retail trading radius. Constructor `6210a180` allocates seven bytes.
* `81 17 00000000 00` clears the active collector. `81 41 <CurrentFloor u16>` clears the elevator selection; it neither teleports nor guesses a destination from the floor field. `81 1a` closes the selected loot window without discarding the corpse's remaining loot. Their native sizes are 7 (`62071840`), 4 (`620ae350`), and 2 bytes respectively. A replayed exchange/floor/loot operation must acquire a new selection.
* `60 <ObjectID u32> <archive slot u16> <PersonalInventoryItem u8> <tool slot u8> <FromCrafting u8>` supports materializing an owned uploaded Code Bit or fragment into the bag. `6208375a..62083782` proves that ObjectID is the **decoded goid**, not the packed archive value; the complete record is ten bytes. PersonalInventoryItem=1 is refused. LA requests must actually be in LA; FromCrafting requests must be in-world, alive and able to act, out of combat, with an active [Compile session](COMPILE-ITEMS.md), loaded Compile Activate (969, including its parent grant) and Code Compiler 1271 in the session's supplied tool slot. The archive row must match both slot and goid. One SQL transaction checks current cash/capacity and commits archive charge, bag stack/item and information cost. The answer is `61` result 0 success, 1 failed, 3 full or 4 insufficient information. **Local policy:** a stored fragment materializes deterministically, consumes one archive charge, and uses the [stock archive quote](CENTRAL-STORAGE.md#loading-area-compile-quote) in LA and the script's compile cost and discount in the world. Equipment-code and ability-code copying, success odds and the rest of the retail archive economy remain unimplemented. This is distinct from `81 2e` recipe assembly and does not duplicate P8's last-charge notification fix.

## Local petitions and knowledge base

`81 ae` (CS Assist's New Ticket Submit) creates a ticket or stores a bug report in `local_bug_reports` and answers `81 af`; `81 b0` edits or cancels a ticket (and, with TicketID 0, creates one for `?clientactions petition`); `81 b2` lists the owner's most recent 100 open tickets (a cancelled ticket leaves the list: the stock client allows a new ticket only while its list is empty, 0x62093c40); `81 b4` reads an owned ticket. `local_support_tickets` is an InnoDB/utf8mb4 table. The authenticated character owns every operation: request TicketID alone conveys no authority. New IDs come from SQL, cancellation persists, cancelled tickets cannot be edited, parameters bind all text, and at most ten tickets can be open. The process serializes quota/update work. UTF-8 text is limited to 3500 bytes; a text of 300 bytes or more comes as long-string field 0 (`81 ab` / `81 ac`, client.dll 0x6258e0a0) and is taken from the mail upload; malformed UTF-8, offsets, booleans, trailing data and incomplete chunks are refused with an acknowledgement and explanation. No external service, email or chat recipient is contacted. Administrators review this table locally; automatic replies, assignment, staff comments and a staffed service are not implemented.

`81 b7` supplies one local category and subcategory. `81 b9` searches three bundled local articles, `81 bb` retrieves one by its opaque local ID, and `81 bd` supplies the local-support policy. These are our content, not a copy of the retail knowledge service. There is no browser fetch or external URL execution.

Read-only evidence slices and the DLL hash reproduce with `python research/client-actions/extract_evidence.py <client.dll> research/client-actions/evidence.json`; the script translates PE virtual addresses to file offsets and never loads or executes the client.

The response layouts come from constructors/consumers, not guessed text packets:

| Response | Native evidence | Layout (raw offsets) |
|---|---|---|
| `81 b1` | `62147e00`, `621b13c0` | result u32 at2 (zero success), TicketID at6, Cancel at10 |
| `81 b3` | `62147f40`, `62147790`, `62164430`, `621b2db0` | embedded record at2; id at3, creation at7, modified at11, status at15, category at19, subcategory at23, character string pointer at27 relative to raw2, More at29; id0 clears cache |
| `81 b5` | `62148100`, `621b2ea0` | TicketID at2, result at6, body pointer at10, IsChunked at12, comment count at13 |
| `81 b8` | `6212e4d0`, `621b20a0` | embedded 12-byte `81 ad` category at2; subcategory array pointer at14, More at16; strings in each embedded record use that record's base |
| `81 ba` | `62148540`, `621b1d80` | result at2, title pointer6, ID pointer8, match percent u16 at10, More at12; empty title terminates an empty result |
| `81 bc` | `621486f0`, `621b22f0` | result at2, title pointer6, body pointer8, IsChunked at10 |
| `81 be` | `62148880`, `621b0d00` | result at2, body pointer6, IsChunked at8 |

The ticket status switch at `6209699a`/`62096bf8` maps 0 to string `0200017b` (New), 1 to Unused, 2 to Player, 3 to CSR, 4 to Pending Closed and 5 to `02000180` (Closed). Local cancellation uses **5**, not the tempting but incorrect value 1. Category/subcategory IDs 1/2 are local assignments.

## Restricted GM inspection

`81 57` inspects a current player view using the full view/spawn handle and three boolean switches. `81 59` and `81 5b` query a crew/faction by name. Their SnoopManager field is **u8**, followed by a name pointer u16: the native constructors `621a5122` and `621b7d02` allocate five bytes, not eight. They never treat the client manager field as a privilege.

All three require the authenticated character ID to be an exact member of the server environment allowlist `MXO_GM_CHARACTER_IDS` (comma-separated numeric IDs). Default is nobody. A handle, character name, supplied faction ID, substring match, or dev-command enablement cannot grant GM privileges. Reports contain actual current loaded abilities, bag slots/counts, active buff IDs, stored crew/faction bank/leader/member information, sent privately as local system text. The native structured chunk viewers (`81 5a`/`81 5c`) are not reconstructed: these rows remain **partial**, not full native snoop parity.

## Round 2 priorities

| Impact | Action and evidence | Result |
|---|---|---|
| High when blocked | Post-tutorial jack-in (`81 01`). The Norajob creation trace has the bare request followed by `80 fa 01 00 00 00 99 00 00 00 01` and `81 07`. The Morpheuzz and first-mission traces name the same hardline. | Accept the request once, from the Loading Area after a server-recognized tutorial finish or skip. Keep the existing `05` compatibility route with the same admission. |
| Medium | Loading Area archive Compile (`60`). The stock archive sender and `61` results are documented in [Client actions](CLIENT-ACTIONS.md#item-requests-in-detail). Ordinary stored codes already have an in-world executor and charge format. | **OURS:** extend the existing direct LA policy to supported ordinary item codes. Use the shipped base cost, one charge, and the same atomic archive/bag/Info update. The in-world tool, contest and timing rules still apply when FromCrafting=1. |
| Medium | Decompile Items (`81 31`). Owned item/slot, contest, recipe notification and result are already verified. Separate SQL writes could persist the recipe and consume a replacement item if the source changed. | Match the owned source under a SQL lock. One transaction consumes the source and persists the recipe. A failed commit emits a failed result, with no item loss or recipe notice. |

The other ignored actions have lower demonstrated impact or an unresolved response
contract. World-entry `80 be` has no direct captured response. `81 aa` has an
interruption flag and user datum, with no demonstrated mapping to a server-owned
completion token. `81 46` still has no established ranges or units and no sender
was found for `81 47` or `81 4a`. Constructs, hovercraft, clock, target
damage, `81 56` and `39` remain deferred. Central storage `62` is served.

`client-action-followups` starts on the verified Mara Central hardline 152
stand (17000,495,2300). With a stock-written disposable UI template, hotbar
page 2 has Decompile Items in slot 1 and the Item Decompiler tool in slot 2.
Open Inventory, use the page 2 shortcut and click the pill in bag slot 5.
Use the nearby booth's Loading Area action for the archive check. The fixture
bootstrap replays the inventory request, the booth radial and the captured
zero-Item archive request. It verifies both flagged rows in the actual Margin
known-abilities block. Run `client-action-tutorial` as a fresh fixture to
log directly into the Tutorial and check Skip Tutorial independently.
Headless scenarios also cover the tutorial request and replay, archive charge
depletion, and a rejected recipe commit followed by a successful decompile.

## Round 2 follow-up ranking

The ranking weighs lost items or Info first, followed by blocked player actions
and missing presentation. It includes implemented handlers that still answered
some requests incorrectly.

| Rank | Player impact | Stock action | Evidence and disposition |
|---|---|---|---|
| 1 | High | Vendor Buy `81 0e` | The vendor charge and item update commit together. [Refusals](ABILITY-ACQUISITION.md#vendor-buy-refusal) return the existing Buy failure response for both inventory items and ability codes. |
| 2 | High | Marketplace List `81 2b` | The stock Lock Pick code trace uses container 0, slot 396. Source removal, posting and the [listing fee](#marketplace-listing-fee) commit together. A [refused listing](#marketplace-listing-refusal) returns `81 2c` with the original source and UI data. |
| 3 | High | Marketplace Buy or De-list `81 26` | Checkout used to write the listing, bag, and wallets separately and could only deliver to the bag. Now it commits delivery, sale state and payment together. An ordinary item code returns through a known-abilities `5e` record. |
| 3a | High | Secure Trade Accept `81 85` | Both accepted offers now [settle inventory and Info in one transaction](SECURE-TRADE.md#atomic-settlement). A failed final write closes the trade and keeps both participants' assets. |
| 3b | High | Bag Merge and Split `67`/`68` | [Personal bag moves](CLIENT-ACTIONS.md#atomic-personal-bag-moves) now commit both slots together and send a visible refusal on rollback. |
| 3c | High | Central Storage `62`, `67` and `68` | [Archive moves](CENTRAL-STORAGE.md#atomic-moves) now commit both slot writes before publishing an update. A failed write keeps the source item. |
| 3d | High | Bag Move or Swap `65` | [Bag slot swaps](CLIENT-ACTIONS.md#atomic-bag-slot-swaps) now commit both actual row moves. Failure restores the cursor with the existing same-slot acknowledgement. |
| 3e | High | Weapon Equip or Unequip `63`/`64` | [Weapon equipment](CLIENT-ACTIONS.md#atomic-weapon-equip-and-unequip) now commits the displacement and the equip together. A failed write or unavailable bag slot keeps the held weapon. |
| 3f | High | Clothing Equip or Unequip `63`/`64` | [Clothing equipment](CLIENT-ACTIONS.md#atomic-clothing-and-appearance-changes) now commits the inventory moves and appearance together. A failed write or unavailable bag slot keeps the outfit and both item rows. |
| 3g | High | Ordinary corpse Take All `81 1f` | [Corpse loot](CLIENT-ACTIONS.md#atomic-ordinary-corpse-take-all) now commits Info and fitting items together. A failed write keeps the corpse contents available for retry. |
| 3h | High | Crew and faction bank `78` | [Bank transfers](CLIENT-ACTIONS.md#atomic-crew-and-faction-bank-transfers) now commit group and personal balances together before publishing the ledger delta. |
| 3i | High | Faction Recruit `7a` | [Faction founding](GAMEPLAY-BREADTH-PEERS.md#atomic-faction-founding) commits the faction, starting crew rank and member affiliations together. A failed founding keeps the name available and sends no invitation. |
| 3j | High | Faction invitation acceptance `6f 01` | [Faction admission](GAMEPLAY-BREADTH-PEERS.md#atomic-faction-admission) checks the original crew and faction and commits the rank and affiliations together. |
| 3k | High | Faction roster Remove `73` | [Faction ejection](GAMEPLAY-BREADTH-PEERS.md#atomic-faction-ejection) commits the crew's removal and its member affiliations together. A refused write keeps the roster available for retry. |
| 3l | High | Faction Disband `77 01` | [Faction disband](GAMEPLAY-BREADTH-PEERS.md#atomic-faction-disband) commits the archive marker, crew resets and member affiliations together. A refused write keeps the roster and treasury available. |
| 3m | High | Crew roster Remove `72 02` | [Crew member removal](GAMEPLAY-BREADTH-PEERS.md#atomic-crew-member-removal) commits the roster deletion and the character's crew and faction resets together. A refused write keeps the member in both groups. |
| 3n | High | Crew roster Make Captain `75 02` | [Crew captain transfer](GAMEPLAY-BREADTH-PEERS.md#atomic-crew-captain-transfer) commits the crew roles and any faction-leader change together. A refused transfer preserves both groups' leadership and releases the roster input lock. |
| 3o | High | Crew Create `80 84` plus invite acceptance `6f 02` | [Crew founding](GAMEPLAY-BREADTH-PEERS.md#atomic-crew-founding) commits the crew, roster and affiliations together. The stock failure result releases the window and preserves the requested name for retry. |
| 3p | High | Existing crew invite `6e 02` plus acceptance `6f 02` | [Crew admission](GAMEPLAY-BREADTH-PEERS.md#atomic-crew-admission) checks the invited crew and commits both affiliations and the roster entry together. A refused write leaves the invitee available for a fresh invitation. |
| 3q | High | Crew Disband `77 02` | [Crew disband](GAMEPLAY-BREADTH-PEERS.md#atomic-crew-disband) commits the archive, roster deletion and affiliation resets together. A refused write keeps the roster and treasury intact. |
| 3r | High | Crew Leave `71 02` | [Crew leave](GAMEPLAY-BREADTH-PEERS.md#atomic-crew-leave) commits departure and succession together. A refusal rebuilds the stock panel from the saved roster. |
| 3s | High | Faction Leave `71 01` | [Faction leave](GAMEPLAY-BREADTH-PEERS.md#atomic-faction-leave) commits the crew rank reset and member affiliations together. A refusal restores the faction panel and the crew stays affiliated. |
| 3t | Medium | Faction roster Promote and Demote `80 80` | [Faction rank changes](GAMEPLAY-BREADTH-PEERS.md#atomic-faction-rank-changes) verify the current captain and ranks in the same transaction as the write. A failure preserves the roster and returns the stock rank error. |
| 3u | Medium | Crew roster Make First Mate and Demote `80 87` | [Crew first mate](GAMEPLAY-BREADTH-PEERS.md#atomic-crew-first-mate-changes) checks the current captain and member when committing the role change. A failure keeps the original first mate. |
| 3v | Medium | Marketplace Selling `81 29` | [Seller listing pages](#marketplace-selling-pages) keep the stock list responsive when a character has many listings. |
| 3w | Medium | Marketplace Browse `81 24` | [Browse pages](#marketplace-browse-pages) continue after the last listing ID when the player clicks More. |
| 3x | High | Hardline Upload `80 c7` / `80 c8` action 04 | [Bulk code upload](CENTRAL-STORAGE.md#atomic-hardline-upload) commits the bag and archive updates together. An archive write failure keeps the original stacks and reports a stock Upload Status refusal. |
| 3y | High | Central Storage Move to bag `62` | [Item codes require Compile](CENTRAL-STORAGE.md#item-code-compile-check). Moving stored Code Bits or fragments still delivers the material directly. |
| 3z | Medium | Loading Area Compile `60` | [Compile refusals](COMPILE-ITEMS.md#loading-area-compile-refusals) release the stock cursor and explain why the code was kept. |
| 3aa | Medium | Code Archive Recycle `5d` | [Writer and marketplace codes](CENTRAL-STORAGE.md#recycle-a-writer-code) accept the stock one-unit quote and commit the archive removal and Info payout together. |
| 3ab | Medium | Code Archive Merge `67` | [Same-item code merges](CENTRAL-STORAGE.md#merge-item-codes) preserve the destination's charge format and commit both slot writes together. |
| 4 | Medium | Mail Send and Take Attachments `81 e5` / `81 fc` | Each sends or claims attachments in one SQL transaction. Database failures and full bags return a refusal while preserving the transfer for retry. See [native mail transaction check](CLIENT-ACTIONS.md#native-mail-transaction-check). |
| 4a | Medium | Mail Delete or Undelete and inbox close `81 f4` / `81 f6` | [Mail status writes](CLIENT-ACTIONS.md#atomic-mail-status-changes) restore the saved row on a refused change and apply inbox-close status updates as one operation. |
| 4b | High | Mail from an ignored sender `81 e5` | [The mail transaction](CLIENT-ACTIONS.md#mail-and-ignores) checks every recipient's stored ignore list before consuming a bag item, moving Info or creating a message. |
| 4c | Medium | Open unread mail `81 f0` | [Mail read recovery](CLIENT-ACTIONS.md#mail-read-recovery) returns the saved message and attachment list when the read marker cannot be written. |
| 4d | High | Mail to a qualified address `81 e5` | [Mail recipient validation](CLIENT-ACTIONS.md#mail-recipient-world) keeps a message for another world out of a same-named local inbox and preserves any attachments. |
| 4e | High | Add or remove an ignore `80 e0` / `80 e2` | [Ignore writes](CLIENT-ACTIONS.md#ignore-list-write-refusal) update the live filter after the saved edit succeeds. A refused write reports failure and keeps the existing filter. |
| 4f | Medium | Add or remove a buddy `80 d6` / `80 da` | [Buddy List writes](CLIENT-ACTIONS.md#buddy-list-write-refusal) report a refused edit through the stock result and preserve the saved and displayed list. |
| 4g | Low | Save character background `81 96` | [Inline and chunked profile saves](CLIENT-ACTIONS.md#character-background-saves) report the result with `81 97`. A failed write or incomplete upload keeps the previous text. |
| 4h | Medium | Mail to a full inbox `81 e5` | [Inbox capacity](CLIENT-ACTIONS.md#mail-inbox-capacity) is checked inside the send transaction. A refusal leaves the sender's pill and Info available for retry. |
| 5 | Medium | Archive Compile `60`, Decompile Items `81 31` | [Owned ordinary item and equipment codes](COMPILE-ITEMS.md#owned-equipment-codes) compile using their stored charges. Decompile learns new recipes and recovers fragments from known recipes using the shipped contest and [the current yield policy](CLIENT-COMBAT-ACTIONS.md#decompile-fragment-recovery). The ability-code archive economy remains open. |
| 6 | Low | Drop Luggable `5c`; Use Pill `80 c6` | [Light luggables](DATA-MINING.md#archive-travel) support flagged drops at Archive boundaries. [Carried Datamine taps](DATA-MINING.md#datamine-taps-and-master-shadow) can end Master Shadow, [pulse their shipped effect](DATA-MINING.md#carried-tap-effect), and [stay out of Secure Trade and mail](DATA-MINING.md#non-tradeable-taps). [Restorative pills](CLIENT-ACTIONS.md#restorative-pill-consumption) commit the dose before starting reuse or effects, including [Health Boost](HEALTH-BOOST-PILLS.md#authority-and-lifecycle) and [Anti-Stun](ANTI-STUN-PILLS.md). Supported pill families, including [RSI modification pills](CLIENT-ACTIONS.md#rsi-modification-pills), [Quicksilver Pill](CLIENT-ACTIONS.md#quicksilver-pill), [Tactic Boosts](CLIENT-ACTIONS.md#tactic-boost-consumables), the [IS Booster](CLIENT-ACTIONS.md#inner-strength-booster), [Blue Marbles](CLIENT-ACTIONS.md#blue-marble-consumables), [Health Inhalers](CLIENT-ACTIONS.md#health-inhalers), [Optimizer and Overdrive items](CLIENT-ACTIONS.md#optimizer-and-overdrive-consumables), [SSR Gum](CLIENT-ACTIONS.md#ssr-gum), [Andvaranaut Coupler](CLIENT-ACTIONS.md#andvaranaut-coupler), [Smith's Rage Pill](CLIENT-ACTIONS.md#smiths-rage-pill), and [event health regeneration items](CLIENT-ACTIONS.md#event-health-regeneration-items), work. Heavy attachments need carrying-state evidence, and additional consumables need verified effect rules. |
| 6a | Medium | Manual luggable Drop `5c` and Take | [Manual transfer failures](DATA-MINING.md#manual-transfer-refusal) keep both the item and its original location. Drop also clears the pending inventory cursor. |
| 6b | Medium | Drag a mission item to an NPC `66` | [Hand-in](CLIENT-ACTIONS.md#item-requests-in-detail) checks the current NPC spawn and the tracked bag slot. A stale slot or wrong target keeps the item and objective intact. |
| 7 | Low | FX completion `81 aa`, world-entry `80 be`, range `81 46` | Senders are known. No reply or authoritative state transition is established. `81 47` and `81 4a` still lack a reachable sender. |
| 8 | Low | Local support `81 b*`, GM inspection `81 57/59/5b` | Local support and private GM text reports work. External ticket service and structured GM viewers remain open. |

### Marketplace browse pages

The Buy layout contains `MSMoMP_Button_More`. The `81 25` consumer
at `0x62203ca0` appends 22-byte listings and enables More from
`MoreItems` at offset 4. It saves the final row's listing ID and
`0x621ff430` sends it in `81 24` at offset 20. The retained
rifles and tools pages contain 25 rows each in ascending listing ID,
with several price reversals within each page.

The stock `81 24` fields are category, class, instance, a pointer to
the excluded-organization byte array, maximum buying price, listing
ID and forward flag. The server filters unsold matches before taking
up to 25 rows after that ID. Nonzero class and instance filters match
the stored class and descriptor. MoreItems is set when another match
exists.

Use `marketplace-browse-pages` from the Mara Central booth
(17000,495,2300). In Loading Area Marketplace, search Codes > Code
Fragments > Code Bit. Click More twice for pages of 25, 25 and 11.
Buy the only Code Bit 2, priced at 300. A fresh search has pages of
25, 25 and 10, with Code Bit 1 in every row.

### Marketplace selling pages

The stock Selling window opens with `81 29 00 00 00 00 01`. Its
`81 2a` consumer at `0x622038e0` appends 24-byte rows and reads
`MoreItems` at raw offset 4 and `Status` at 5. When `MoreItems`
is set and there is a row, `0x622039b3` sends the last listing's ID
with `SearchForward=1` through `0x621ff510`.

The server returns up to 25 owned, unsold listings after the supplied
ID. A 26th matching row sets `MoreItems`. Each full reply is 611
bytes, so larger Selling lists arrive as several bounded replies.

Use `marketplace-selling-pages` from the Mara Central booth
(17000,495,2300). In Loading Area Marketplace > Selling, the 61 seeded
listings arrive in pages of 25, 25 and 11. De-list the Lock Pick code
priced at 1,060. It returns to Possessions for a fee of 32. Reopening
Selling shows 60 listings in pages of 25, 25 and 10.

### Marketplace listing refusal

The `81 2b` request's last four bytes are `ClientUIData` (client.dll
`0x621fbdc0`, printer `0x621fd6b0`). The stock sender at `0x621fbef0`
leaves these bytes zero. The 33-byte `81 2c` response has
`ClientUIData` at offset `0x19` and `Status` at `0x1d` (constructor
`0x6214209d`, printer `0x62155130`). Both success and refusal echo the
request's source container, slot and UI data. A refused listing returns
`LTPS_SPINVALIDINVENTORYTRANSACTION` (`0x0c00029c`) with the existing
explanation and leaves the source and wallet intact.

Use `marketplace-listing-refusal` from the Mara Central booth
(17000,495,2300). Go to the Loading Area and drag the one-charge Lock
Pick code from Possessions into Selling. List for 1,100 Info. The
disposable database CHECK refuses this price. Verify the `81 2c`
refusal, the retained code and the unchanged balance of 2,000. The
100,000 price also exercises an unaffordable fee of 3,000.

### Marketplace listing fee

The stock Sell dialog multiplies the entered price by the float32
constant 0.03 and rounds up with `ceil` (client.dll `0x620cf9d3–0x620cf9fa`,
constant `0x62878ae8`). Both retail listings at 1,000 returned 30 in
the `81 2c` Fee field at offset `0x12`. The server uses its existing
marketplace payment records for the posting debit.

New listings use the stock quote for the immediate Fee and the persisted
Fee read back in `81 2a`. One transaction locks the source and wallet,
charges the fee, removes the source and saves the listing. The debit
and resulting wallet go out after commit (`80 e7`, `80 e4`, reason 5).
Manual withdrawal still charges the recorded fee. Existing listings keep
their stored value, including older 5% entries.

In `marketplace-listing-refusal`, retry the one-charge Lock Pick code at
1,200. Expect the dialog quote and both listing views to show 36, Info
to go from 2,000 to 1,964, and one listing after reopen. De-listing
returns the code and takes Info to 1,928.

### Marketplace checkout refusals

Checkout returns its correlated 81 27 result before a visible explanation
when the bag or Code Archive is full or a purchase cannot be saved.
The client handles insufficient Info and missing listings through its
own mapped responses.

The marketplace-checkout-refusal fixture adds a disclosed CHECK in its
disposable database. The first Buy stages the delivery and both wallet
writes, then the CHECK refuses the listing's final sold update. The
listing and both wallets are kept. A normal purchase in the same
window succeeds. The headless replay also lifts the CHECK and buys the
original item once, at its original price.

### Marketplace restrictions for Datamine taps

Marketplace listing checks the shipped non-tradeable flag on the locked
inventory row. Checkout also checks that flag before moving either wallet
or delivering a previously listed tap to a buyer. The owner can withdraw
the item for its recorded de-list fee. Browse filters protected items
before counting the page. A purchase from a cached Browse row returns
81 27 status 0x0c000298 and a chat explanation. The stock handler at
62201dc9–62201e59 maps this status to its unavailable-item message and
evicts the row. It uses the generic database-error message for
0x0c0002a7, which PR1330's stock run displayed.

The marketplace-nontradeable fixture seeds a legacy tap listing at
200 Info and a valid Code Bit 2 at 300. Browse shows only the bit.
Buying it leaves 200 Info, and the next search is empty. Headless QA
covers the cached-row refusal and owner withdrawal. The Browse paging
regression includes a hidden tap before the end of its first page.

### Marketplace bag stacks

A retained retail Code Bit 8 purchase (luizoe_recursion1, 09:37:36,
July 30, 2009) has `5e 44 00 ab 1c 00 00 00 00 4c 00 01` and an
`81 27` with the same descriptor. The buyer paid 20,000 Info for all
20 bits. The stock Selling sender at `0x6204439d` supplies the bag slot
and total asking price, with no separate quantity field.

`81 2b` now escrows the whole stack for supported stackable items.
The persisted listing amount byte is `(count - 1) * 4`. A purchase or
de-list decodes it into the delivered inventory row in the same
transaction as the wallet and sale changes. An invalid bag quantity is
refused without incurring any fee.

Use `marketplace-bag-stacks` from the Mara Central booth
(17000,495,2300). In Loading Area list the bag 5 stack of 20 Code Bit 8
for 20,000, then de-list it. The two 600 fees leave 48,800 Info. Buy the
remaining stack of nine at 9,000 under Codes > Code Fragments > Code
Bit. The bag should contain both stacks and 39,800 Info.

### Live Marketplace sale notice

An online seller receives the stock `81 28` after a committed sale. The
constructor at `0x62141d8d` allocates 22 bytes with five u32 fields:
listing ID, class, descriptor, buying price and profit. The dispatcher at
`0x6217a2b3` calls `0x621fc720`, which uses the listing ID to remove the
matching row from the cached Marketplace lists and open panes. It does
not use the price or profit to change Info. We fill profit with the sale
price less the recorded posting fee and publish the actual wallet credit
through the existing Info records. A rollback, stale retry, or owner
de-list sends no sale notice.

Use `marketplace-sale-notice` from the verified Mara Central booth
(17000,495,2300). Enter Loading Area and open Marketplace > Selling. Keep
Selling open and send `{"actor":"QAFriend","action":"market-buy"}` to the
headless helper. Code Bit 2 (300 Info, listing 98001) should disappear and
Code Bit 1 (200 Info) should stay. CSR has 800 Info and can de-list Code
Bit 1 in the same window for 6, leaving 794.

### Marketplace bag ability codes

The stock Sell path reads class 46 and its ability descriptor from the
selected bag slot (client.dll 620442e1 through 62044316). Marketplace
List, Selling, Browse and Buy now publish that class and the rank-1
descriptor for genuine ability codes. Stored listings retain their
ability GOIDs, so existing listings use the same wire format. Buy and
De-list return one usable code in an uploadable bag slot, using the same
encoding as vendor purchases.

The marketplace-bag-ability-code fixture lists a seeded Hyper-Dodge
code, de-lists it, and buys a second one. The headless path also uploads
the purchased code and checks the single known rank-1 entry.

### Marketplace archive codes

The marketplace uses the low seven bits of the captured class-46 descriptor
for the charge count (1–127). Listing accepts both flagged storage rows and
older unflagged Write Code rows whose category matches a shipped recipe.
Checkout stores `CodeStorage.BaseValue(goid)` and `charges - 1`, then sends the
flagged storage add. Marketplace delivery uses slots 384–519 by server
policy, with the actual u16 slot in the storage add. The `81 27` buy result
echoes the requested byte slot and keeps the marketplace descriptor.

Use `vendor-purchase-full-bag` at Mara Central to attempt a Lock Pick purchase
at 5,000 Info, recycle one shirt for 340, then buy for 1,000. Use
`marketplace-archive-code` from the same booth to list CSR's code for 1,200
(36 Info fee), then buy QAFriend's pre-posted code for 1,000. Compile the bought
code in the archive. Expect `61 00`, a Lock Pick in the bag, and 864 Info
after the 100 Info compile. De-list and re-list CSR's code for 36 each. The
fixtures print the stands and steps.

The vendor refusal's `81 10` carries a zero StringID, which bypasses the
stock popup. Ordinary vendor purchases now also put the refusal in visible
chat (`2e c7`). The inventory-full status used by mail and the marketplace
has no verified mapping to the vendor's popup StringID.

## Original ignored-row audit

The following rows remain ignored; adding a switch that accepts and does nothing would not improve parity. P3 PR113 is now integrated: `5c` is partial for light luggables with pickup/drop persistence; heavy attachments remain absent. Actual combined counts are 118 handled / 14 partial / 15 ignored / 19 not sent (166 rows). Since then `81 55` (/stuck) is handled by a local Loading Area policy (CLIENT-ACTIONS.md).

| Request | Evidence and remaining reason |
|---|---|
| `80 be` | Inventory/ability manager world-entry sender `621e2cf0`, no fields. Existing captures show no direct reply; following `80 bc` is correlated with normal world-entry effects. An active-effects query is still a guess, so no unsolicited effect replay is invented. |
| `81 01` | Handled for the server-owned tutorial exit. The request supplies no destination and has no effect during ordinary Loading Area visits. |
| `81 56` | Thirteen view-manager send sites, no fields. Purpose and response contract remain unknown. |
| `39` | Direction byte; eight captures, seven with value2. Which operation is directed remains unknown; it is not treated as movement/yaw. |
| `81 46` | `62241a50` allocates10 bytes; `6225909d..622590c5` parses two integer words and sends them. The name `/range`, units, which ranges change and authority are not established. No guessed interest-radius or weapon-range control. |
| `81 37` | `62078cd0`/`62078d03` writes the imported tick count into TimeRequested. `62079687` invokes it through a common UI timer; it is not proof of a `/time` slash request. Dispatcher137 goes to `6217e9b0` (no inbound case). Exact clock response remains unknown; neither an echo nor UTC chat spam is claimed as parity. |
| `3b` | Two no-field senders; C1 now identifies `/targetdamage` (string600000d3, dispatcher62258267/leaf62259838). Response and reporting semantics remain unknown; see CLIENT-ACTIONS-FOLLOWTHROUGH.md. |
| `81 47` / `81 4a` | Classes exist but no native senders were found. No effect invented. |
| `80 89` | `62038cd6` allocates9 bytes: embedded submessage at2, transaction u8 at3, slot u8 at4, data u32 at5. `621c8e40` accepts successful `80 8a` transaction codes1..6. Which transactions equip/delete/deliver which owned hovercraft object and their economy are not established, and no hovercraft inventory/backend exists here. No arbitrary request data is persisted as a craft upgrade. |
| `80 f2` | FactionID query; `80 f3` has factionID plus array of38-byte `{status u8 at1, constructID u32 at2, fixed name32 at6}` records (`620b4940`, `62161de0`). No faction-construct registry/creation or instance ownership source has been recovered. An empty fabricated registry is not marked handled. |
| `80 f6` | The stock constructor at `620b4a70` writes the requested faction and construct as two u32 values. The selection now uses the same refusal path as the hardline action. The server reads the player's loaded 166 and current faction and sends an unavailable notice to eligible members. Instance and key lifecycles, the Info price, faction war state and capture/ownership remain open. The refusal leaves both resources unchanged. [Hack Construct Key](UTILITY-ABILITIES.md#hack-construct-key-166) |
| `80 ef` | `62083ae0`/`62083b00`: four-byte frame with firewall/defence bytes. No ranges, target faction-instance identity, authority model or defence consumer is established. Saving cosmetic bytes without affecting a construct would be a stub, so no faction mutation is added. |
| `62` | Central-storage bag movement is Claude PR110's separate ownership. P7 leaves its implementation untouched. |
| `81 aa` | UserData u32 plus Interrupted byte, sender in the elevator/FX UI (`620ae450`). No proof equates it to `81 91` callback tokens or authoritative ability completion, so it cannot complete arbitrary casts/reward callbacks. |

## Validation and one-pass native checklist (Claude only)

Unit coverage checks exact layouts/offset bases, malformed UTF-8/pointers/chunks, unsigned echo, archive-vs-bag authority and exact GM allowlists. Fresh scenarios `ignored-actions-support`, `ignored-actions-gm`, `ignored-actions-window-close`, and `ignored-actions-presence-trade-compile` exercise real SQL and packets; the support case also starts a fresh server against its disposable database. Run at `--parallel 1` (maximum two simultaneous servers including the persistence check).

No agent launches/drives the client, writes broker requests, acquires its lock, runs a fixture that creates the lock, touches the main DB or character2, or changes system settings. The following is for Claude alone. Native **CSR_Tester110 only**; helpers are headless. Use a fresh output folder and the exact PR head:

```powershell
$root='C:/Users/russe/Developer/mxo-wt/codex-package-p7-client-actions'
$head=(git -C $root rev-parse HEAD).Trim() # compare with the PR's full SHA before starting
$qaRoot=Join-Path $env:TEMP ('mxo-p7-native-'+[guid]::NewGuid().ToString('N'))
dotnet build "$root/tools/NativeQa/NativeQa.csproj" -c Release
dotnet "$root/tools/NativeQa/bin/Release/net8.0/NativeQa.dll" --build-info $root
$plan = dotnet "$root/tools/NativeQa/bin/Release/net8.0/NativeQa.dll" --fixture-plan ignored-actions | ConvertFrom-Json
if ($plan.Environment.MXO_DEV_COMMANDS -ne '1' -or $plan.Environment.MXO_GM_CHARACTER_IDS -ne '110') { throw 'Wrong ignored-actions fixture environment' }
dotnet "$root/tools/NativeQa/bin/Release/net8.0/NativeQa.dll" $root $qaRoot $head ignored-actions
```

The ignored-actions fixture uses the same `NativeQaFixturePlan.EnvironmentFor(mode)` for the read-only plan and actual server launch. The plan exits before directory, client-lock or database work; its CLI regressions run from empty test directories and cover all eight explicit QA modes (remaining, ignored-actions, coder-pets, styles, data-mining, death-presentation, actions, health-callbacks), plus default/unknown disabled. The earlier remaining-only setting was a fixture regression, not an intended restriction on the other documented QA helpers. This fixes the ce534a5 native fixture failure: `/afk` displayed its native AFK tag, but every helper was correctly blocked because dev commands had been configured off. No support/compilation native pass is claimed from that run.

The ignored-actions mode keeps Mara start, provides full500HP, 100000 information, compiler1, pill3, bits4..11 and a single archived Code Bit1 in slot400. Only the copied native110 gets the fixture GM allowlist; this is a server-side fixture grant. `?clientactions` requires **exactly** `MXO_DEV_COMMANDS=1`, and snoop additionally requires that separate allowlist. Do not infer a native pass from helper packets or displayed text alone.

1. Log in as `CSR_AbilityQA` / placeholder password, select only CSR_Tester. Type `/afk` (or `?clientactions afk 1` if the slash toggle is inaccessible). Confirm the AFK indicator; toggle back with `?clientactions afk 0`. The headless observer/late-view checks establish wire propagation; native appearance remains to observe.
2. Open Help/Customer Support. Confirm category **Local server support**, subcategory **General assistance**. Create a short petition `P7 native check`. Confirm saved-ticket feedback, the ticket listed as **New**, and readable text. If Help's controls cannot submit, type `?clientactions petition P7 native check`, then reopen the native list. Record the assigned number. Cancel that owned ticket in Help or `?clientactions cancel <number>`; reopen the list and confirm it is gone. Do not treat a mere chat acknowledgement as a pass of the native list/detail UI.
3. Search knowledge for `stuck`; open **Stuck or defeated** and confirm readable local text. Search a nonsense word and confirm completion with no stale result. Open the policy/about view if available; confirm it explicitly describes local support and does not contact SOE. `?clientactions kb stuck` invokes the same canonical server request but is only a fallback if the search control is inaccessible.
4. Double-click pill3 or use `?clientactions pill 3`. Confirm exactly one owned pill disappears and its existing timer appears. Type `?clientactions vendor` to open the existing Mara tools-vendor fixture through its normal stock/session handler (a gated shortcut because right-click menus are inaccessible). Buy a Lock Pick, close the window with its close control, then type the same shortcut and buy another. Confirm the bag has both and the information cost was applied. Unknown-stock/close/replay authority is covered headlessly; do not claim native spoof/replay testing. Collector, elevator, mission-container, tutorial-wardrobe and corpse close/reopen guards are covered headlessly; this Mara fixture does not claim native coverage of those distant interactions.
5. Exit normally to the Loading Area. In archive storage select the single Code Bit1 from slot400 and press Compile. Confirm the bag Code Bit1 count rises from20 to21 and that archive entry disappears. A second press/reopen must not regenerate it. Other archive equipment/ability sources are explicitly outside this implementation. Return by a known hardline.
6. Type `?clientactions snoop`: confirm a private report of actual loaded abilities, own inventory slots and buff IDs. It is a local text report, not the retail chunk window. With helpers connected, have QAFriend send `?clientactions snoop`; it must get the privilege refusal and no inventory details. Do not grant helpers GM privileges. Existing unknown-purpose requests and construct/hovercraft backend gaps have no native success claim.
7. Close the client; stop the fixture normally by its `stop` file. Wait for `stopped.json` and verify main110 reset to Mara `(23828,495,13984)`, full HP/IS, flag0 and mission986 only, and its lock released. Record exact SHA, native results/limits and the normal cleanup outcome. Never reset/select another main character.

For step6, Claude may create `helpers` and use the existing NativeQa helper format in its README (`actor=QAFriend`, `action=chat`, `text=?clientactions snoop`). This package never executes that native workflow.
