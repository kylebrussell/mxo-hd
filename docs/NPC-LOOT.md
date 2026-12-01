# NPC corpse loot

A killed NPC's corpse holds some Info and up to a few items. Info follows the shipped `rshooks.RunPocketChange`: level × 5 × 0..99 (`KillExperience.PocketChange`). The items are the open question.

## What retail used, and what is shipped

Retail's `rshooks.RunReward` picked items with `rewardselection.DeterminePopulateReward(rule, table, container)` from the `RewardTables` modules. Neither `rewardselection` nor `RewardTables` was shipped, and the client has no copy of them. The tables are therefore server-only, and the item odds below are a **server choice fitted to the retail windows**, not recovered data.

## The retail windows

`research/abilities/inspect_npc_loot.py` reads every retail loot window in `research/packet-dumps`. A loot window is the `81 19` packet that opens a corpse's loot list. The script names the killed NPC from the server packets before each window and drops re-opened windows of the same corpse. That leaves **55 distinct corpses from 16 capture files**.

| Family | Corpses holding it |
|---|---|
| Code Bit 1–8 | 47% |
| Event items (Halloween masks, Flyman kill items, ZeroOneParts, letters, car keys) | 42% |
| Weapons | 16% |
| Clothing | 15% |
| Health Pills | 11% |
| Exile weapons (Wooden Stake, Silver Bullet, Holy Water) | 7% |
| Tools (Program Launcher, Data Node Locator, Disguise Tool) | 5% |
| Fragments | 4% |

Not counting event items, a corpse held 0 items 20% of the time, 1 item 53% and 2 items 27%.

- **Code Bit tier doesn't follow NPC level.** A level-1 Chopper Runner dropped Code Bit 5, a level-4 Watchman Code Bit 8, and level-79 zombies tiers 3 through 8. Every tier except 7 appears across the 26 Code Bits.
- **Health Pill tier is unclear.** The samples are 1.0 at level 1, 2.0 at level 10, and 5.0 at levels 13 and 79.
- **Gear carries a descriptor byte.** Each item entry starts `00 00 00 <descriptor byte>`. Code Bits, pills and exile weapons carry 0. Weapons, clothing and tools carry 0x14 to 0x44: the top byte of the item's instance descriptor, which also encodes purity.

## Item quality

Each loot row starts `00 00 00 <instance byte>`. That byte is the top byte of the item's instance descriptor. The 7.6005 client packs two values into it:

- **Stability** in bits 28–30: `getInstDataFromStability`, `0x62691650`, computes `(min(s, 7) & 7) << 28`.
- **Purity** in bits 26–27: `getInstDataFromPurity`, `0x626916b0`, computes `(min(p, 3) & 3) << 26`.

The shipped `crafting_server` reads both when decompiling. The retail gear rows decode to purity 1 or 2 and stability 1 to 4:

| Byte | Purity | Stability |
|---|---|---|
| 0x14 | 1 | 1 |
| 0x18 | 2 | 1 |
| 0x24 | 1 | 2 |
| 0x28 | 2 | 2 |
| 0x34 | 1 | 3 |
| 0x38 | 2 | 3 |
| 0x44 | 1 | 4 |

Code Bits, pills, exile weapons and fragments carry 0. A plain inventory row is `0x0c`, purity 3 and stability 0.

## The server

Every family is rolled independently at its share of the retail corpses. **All chances, pools and quality weights are a server choice, fitted to the 55 retail corpses.**

| Family | Chance | What drops | Quality byte |
|---|---|---|---|
| Code Bit | 47% | Uniform tier 1–8 | 0 |
| Health Pill | 11% | One tier per ten levels, up to 5.0 | 0 |
| Exile weapon | 7% | Wooden Stake, Silver Bullet or Holy Water | 0 |
| Weapon | 16% | The base gun series (Revolver, AutomaticRifle, SemiAutoPistol, Shotgun, Submachinegun), limited to guns a player of the NPC's level can wield, from the top ten levels of that range. Retail showed Revolver0 (level 0) from a level-1 NPC and level-45 guns from level-79 NPCs. | Rolled |
| Clothing | 15% | Any of the 2,543 plain `Fclothing_` / `Mclothing_` items | Rolled |
| Tool | 5% | Any of the 869 ability tools in `data/ability_tools.json` | Rolled |
| Fragment | 4% | `VariableFrag_R`, at one tier per ten levels | 0 |

- **Rolled quality.** Purity is 2 55% of the time and 1 otherwise. Stability is 1, 2, 3 or 4 at 40/40/15/5%. These come from the 20 retail gear rows.
- **The resulting spread.** About 27% of corpses come up empty (retail 20%), and the average is about 1.05 items per corpse (retail 1.07).
- **Where the constants live.** All of them are in `NpcLoot` and `LootGear`.

### The quality byte end to end

- **Corpse.** `NpcLootCache.Corpse.Instances` stays aligned with `Items`.
- **Loot window.** The row's leading byte is the item's instance byte.
- **Take All and take-one.** The item is written with `purity = byte << 24` and is sent in the `5e` with that descriptor byte. An item with its own quality never joins a plain stack.
- **Relog.** The margin inventory (`05`) now sends the stored descriptor's top byte, or `0x0c` for a plain row. It used to send `0x0c` for every row.

### Not dropped

- Event items, which belonged to live events.
- The stat-bearing `Armor_` / `Shield_` clothing variants and named or `E1_` / `E2_` guns, which have no level data to place them.
- Mission corpses keep their scripted drops.

## Loot lines

Take All prints "You received X." per taken item and "You would have received X but ..." per item left behind, from the server's `81 89` and `81 8a`. See [LOOT-ANNOUNCEMENTS.md](LOOT-ANNOUNCEMENTS.md).

## QA

- **`?lootroll [corpses] [level]`.** Needs `MXO_DEV_COMMANDS=1`; the defaults are 20 corpses at the player's level. It rolls corpses with the live rules and prints the tally in chat: families, Code Bit tiers, gear purity and stability, and a few gear lines. If a corpse window is open, it also loads up to four sample gear items into it. The window is re-presented the ordinary way: `81 1a`, then the client's `81 1a` echo, then the new `81 19`.
- **`?iteminfo [bag slot]`.** Dev only. It prints each bag item's stored descriptor byte, purity and stability. The stock loot and bag tooltips don't show these values, so this is the native check.
- **NativeQa mode `loot-gear-roll`.** Kill one of three passive level-50, 300 HP Loot Gear Targets beside CSR (`tools/NativeQa/Fixtures/loot-gear-roll.csv`; the 30,000 HP Melee Dummy outheals close combat), run `?lootroll 20` with its window open, Take All, then `?iteminfo`.
- **Bootstrap proof.** `--bootstrap-checks loot-gear-roll` has a stock probe kill a target with plain close combat, with no `?weaken`. It then checks the corpse window and `?lootroll`.
- **Headless `loot-gear-roll`.**
  1. Kill an NPC and run `?lootroll 200`. Every sample row carries a purity 1–2 / stability 1–4 byte.
  2. Take All. Each `5e` and inventory row stores that byte.
  3. `?iteminfo` reports each row's purity and stability.
  4. Relog. The margin inventory carries the byte again. The scenario echoes `81 1a` before Take All, as the stock client does.

## Tests

- `LootGearTests` covers the bit layout against the seven retail bytes, the quality weights, the weapon level band, the pools, the combined family shares over 20,000 corpses, and corpse alignment.
- `NpcLootTests` covers the plain families.
- The headless `loot-gear-roll`, `loot-lifecycle-parity`, `corpse-loot-ui-reopen` and `corpse-loot-replacement-close` scenarios pass.
