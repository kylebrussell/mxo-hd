# Singleton items

Items flagged `InvItem/Singleton` in the GOB can be held only once. There are 613 of them: 512 Mission Archive Tickets, plus Pandora items, luggables, mission and event tickets, and the Winter Holiday Hats.

## What the client does

- **The check.** `client.dll` `0x625f1c10` reads `Singleton` (string at `0x6288c98c`). When it is set, the function asks whether the player already owns that item (`0x621ca270`).
- **The pre-check.** A purchase list (`0x622014d0`) pre-checks each item this way and prints `0x80000088` when it fails.
- **The refusal strings.** The client string table has three:

  | String | Text |
  |---|---|
  | `0x80000088` | "You already have one of that Singleton item." |
  | `0x80000087` | "Your trade partner already has a singleton that you are trading to them." |
  | `0x80000089` | "Collector trade failed because it would give you a duplicate Singleton." |

## The server

`research/items/extract_stackable.py` also writes `data/singleton_items.json` from the GOB. `ItemRules.IsSingleton` reads it. Every path below refuses a second copy, using the client's own text, and nothing changes:

| Path | Refusal |
|---|---|
| Vendor purchase | `0x80000088` |
| Vendor buyback | `0x80000088` |
| Corpse loot Take All | The singleton stays in the corpse; `81 8a`, which the client words as `0x80000085` ("You would have received %s but you have one and it is a singleton.", [LOOT-ANNOUNCEMENTS.md](LOOT-ANNOUNCEMENTS.md)) |
| Generic item add (`?additem`, mission loot, crafting results, data-mining tools) | `0x80000088` |
| Secure trade, when the receiver already holds an offered singleton | `0x80000087` |
| Collector exchange (a Singleton reward counts as unique) | `0x80000089` |

"Already owns" means any `inventory` row of that character: bag or worn. Central storage is kept in `char_abilities` and isn't counted. The client's own owned-item check (`0x621ca270`) was not traced further.

**Not covered:** Marketplace purchases and mail. Almost every singleton is `NonTradeable`, which those paths already refuse. The tradeable exceptions are luggables, which have their own exclusivity rule, and four Winter Holiday Hats.

## QA

- **`?clientactions vendor [static id]`.** The dev command now takes a vendor id. 1263536001 is the ticket vendor, which sells the Training Mission Ticket 45877 and the Archive tickets.
- **Headless `item-singletons`.** One ticket is bought. A second purchase is refused with `0x80000088` text and `81 10`, at no cost. `?additem 45877` is refused too. The bag holds one.
- **NativeQa mode `item-singletons`.** The same steps in the stock client.
- **Unit tests.** `ItemRulesTests` covers the flag and the three strings.
