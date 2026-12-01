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

## The server

`NpcLoot.Roll(level, random)` rolls each family independently, with the share of retail corpses that held it:

| Family | Chance | What drops |
|---|---|---|
| Code Bit | 47% | Uniform tier 1–8 |
| Health Pill | 11% | One tier per ten levels, up to 5.0 (`HealthPillFor`; a server choice) |
| Exile weapon | 7% | Wooden Stake, Silver Bullet or Holy Water, uniformly |

The chances live in one place (`NpcLoot.CodeBitChance`, `HealthPillChance`, `ExileWeaponChance`).

Rolling families independently also reproduces retail's mean of about 1.07 non-event items per corpse. What's missing are the 0x14–0x44 families, so empty corpses are about 44% instead of retail's 20%.

## Not yet dropped

- **Weapons, clothing, tools and fragments (together about 36% of corpses).** They need two things first:
  - the descriptor byte carried through the corpse cache, the loot window and Take into the inventory's purity;
  - a level-appropriate item pool, since the retail samples don't show how gear was chosen.
- **Event items.** These belonged to live events and are left out.

## Tests

- `NpcLootTests` checks that Code Bit tiers cover 1–8 regardless of level, that pill tiers follow the level band, and that over 20,000 rolls the family shares land within ±2 points of the fit.
- The headless `loot-lifecycle-parity`, `corpse-loot-ui-reopen` and `corpse-loot-replacement-close` scenarios pass.
