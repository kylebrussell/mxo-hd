# Loot announcements

When a player clicks Take All, the stock client prints one chat line for each item in the loot window: "You received X." for an item that went into the bag, and "You would have received X but ..." for one that did not. The server has to send these lines, one RPC per item. It sent none, so Take All was silent in chat.

## What the client does

Both RPCs reach the chat window through `6215bf60` on channel 9 (type byte `0x97`), the client's loot channel (`ID_CHAT_SYS_LOOT`, "Loot").

| RPC | Body | Client handler | Line |
|---|---|---|---|
| `81 89` | Receiver u32, Item u32 | `621e9f60` → `621e6a00` | "%s received %s." (`0x8000000c`). The receiver is "You" (`0x80000014`) when it equals the player's own id (global `0x629de4cc`), a team member's name from the roster, or "Unknown Player" (`0x2e00004e`). The item name comes from the client's own GOB, or "Unknown Item" (`0x80000015`). |
| `81 8a` | Item u32, Team u8 | `621e67f0` | If the client's singleton check `625f1c10` fails (a Singleton the player already holds): "You would have received %s but you have one and it is a singleton." (`0x80000085`). Otherwise, with Team 0: "You would have received %s but you did not have room in your inventory." (`0x8000000d`). With Team nonzero and a team of two or more: "No one in the group had room for %s." (`0x8000000e`). |

The dispatcher entries are at `62179446` (`81 8a`, constructor `62145c80`) and `6217947e` (`81 89`, constructor `62145b00`).

## Retail

`81 20` is the server's answer to Take All. `research/items/inspect_loot_announcements.py` finds 62 retail Take All answers with rows in `research/packet-dumps`, from 16 capture files. Every one comes with exactly one `81 89` or `81 8a` per row it lists. Rows of every kind appear: 71 plain items, 29 gear rows (instance bytes `0x14` to `0x44`) and 4 mission items (`0x82`, `0x83`).

- **The receiver** is always the capturing player's own character id, for example `0x1d475` in the 2009 captures. The same id leads that player's retail `80 86` crew member list, where this server sends `charId`. No capture shows another team member as the receiver.
- **Team** is always 0 in the 17 retail `81 8a` records.
- **Order.** The captures use two orders. Some send `81 20`, then the inventory updates, then the `81 8a` lines, then the `81 89` lines (`actions_combat_marketplace_abilitychangecoder.log` 10:41:33). Others send each `5e` followed by its `81 89`, then the `81 20` (the tutorial wardrobe in `luizoe_old_sniffer_Unknown.log` 17:23:54). Both handlers only print text, so the order does not change what the player sees.

Retail also listed the rows that did not fit in its `81 20` and then returned them to the window with `81 23`. This server already keeps those rows in the window by leaving them out of the `81 20`, which the client handles correctly, so that part is unchanged.

## The server

| Take All path | Change |
|---|---|
| Ordinary corpse (`NpcLoot.ClaimOrdinary`) | After the `81 20`: one `81 8a` (Team 0) per row left in the corpse, then one `81 89` per taken row. These replace the invented "Your inventory is full. The remaining items were kept." line and the `0x80000088` singleton line. |
| Mission corpse (`NpcLoot` → `GiveItems`) | The same lines. `InventoryHandler.AddItem` no longer prints its own full-bag or singleton refusal on this path (`reportRefusal: false`). |
| Take one (`81 1b`, which the stock client never sends) | The same lines for the one requested row. |
| Mission container (`MissionRuntime.OnTakeAll`) | One `81 89` per taken row. A mission item that does not fit keeps its existing handling. |
| Tutorial wardrobe (`TutorialMission.OnTakeAll`) | One `81 89` after each item's add, as in the retail tutorial capture. |

Receiver is the looter's `charId`. Lines for other team members, and the Team-nonzero `81 8a` that a team loot rule would send, are not implemented. Retail's team loot modes (`80 90`: random, alphabetical, most damage, free for all) were server rules with no capture of a team Take All.

## QA

- **`?lootitems <goid> [goid ...]`.** Needs `MXO_DEV_COMMANDS=1`. It puts up to eight known items, all plain, into the open corpse window and re-presents the window the ordinary way: `81 1a`, the client's `81 1a` echo, then `81 19`.
- **Headless `loot-announcements`.** It runs with 300 s corpses, like the native mode. The bag holds 92 rifles and a Training Mission Ticket, which is a Singleton. After a kill, `?lootitems 7332 2504 45877 2565 2565 2565` loads six rows. Take All takes Code Bit 1, the Wooden Stake and one Revolver. After the `81 20` come `81 8a` for the ticket and two Revolvers, then `81 89` with the player's own id for the three taken rows. No system-chat refusal is sent. A second Take All takes nothing and sends only the three `81 8a`.
- **Headless `full-bag-tutorial-loot`.** It also checks the mission corpse path: the `81 8a` for Bob's revolver when the bag is full, and the `81 89` once a slot is free.
- **Headless `full-bag-world-loot`.** A full bag's Take All now expects the empty `81 20` and the `81 8a` for Function Data. It used to wait for the invented line and then read a row the empty `81 20` does not have, so it failed on master too.
- **Corpse lifetime.** A corpse unspawns 30 s after death (`MobLifecycle.CorpseSeconds`). Take All on an unspawned corpse answers an empty `81 20`, and the stock client's window keeps its rows. The first native run of `loot-announcements` hit exactly this. The client sent its `81 1a` echo, a target clear (`81 51 00 00 00 00`) and then `81 1f` some 40 s after the kill, so the corpse was already gone. The mode and the headless scenario therefore keep corpses for 300 s (`MXO_MOB_CORPSE_SECONDS`). The scenario also sends the same target clear and waits 35 s before Take All; with the default 30 s it reproduces the empty answer.
- **NativeQa mode `loot-announcements`.** It runs the same six rows in the stock client against the passive Loot Gear Targets of `loot-gear-roll.csv`, then a natural corpse roll after recycling two rifles. `--bootstrap-checks loot-announcements` kills a target with plain close combat and checks the six lines.
- **Unit tests.** `LootAnnouncementTests` pins both builders to the retail records `81 89 75 d4 01 00 c9 09 00 00` and `81 8a 38 b6 00 00 00`, and checks the retail order.
