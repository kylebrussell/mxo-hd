# Corpse Info: "from searching a body"

Taking a corpse's Info printed nothing in chat. The client prints "You gained N information from searching a body." when the server sends `80 e7` with source `0x17`. On Take All the server sent only `80 e4`, the new total, with source 0. The client uses `80 e4` only to update the wallet, so no line appeared.

## What the client does

| RPC | Body | Client | Effect |
|---|---|---|---|
| `80 e7` | Value i64, Source u32 | Dispatcher `6217d432`, handler `621e5b90` | Prints "You %s %U information %s." (`0x8000002c`). The verb is "gained" (`0x80000029`) for a positive Value and "lost" (`0x8000002a`) otherwise. The source suffix comes from the jump table at `621e5e1c`. |
| `80 e4` | Value u32, Source u32 | Dispatcher `6217d36d`, handler `621e1cf0` | Sets the wallet. Source is not read. |

Source sets the suffix from the jump table at `621e5e1c`:

| Source | Suffix |
|---|---|
| 0 | "from an unknown source" |
| 1 | "from fighting" |
| 2 | "from completing a mission" |
| 4 | "from searching a container" |
| 7 / 8 | "from selling an item" / "from buying an item" |
| 0x0f | "from recycling an item" |
| 0x11 | "from leveling up a skill" |
| 0x17 | "from searching a body" (`ID_REWARD_SOURCE_BODY`, `0x26000016`) |

Sources `0x16` and `0x1a` print nothing.

## Retail

The captures in `research/packet-dumps` hold 53 retail Take Alls of a corpse whose window showed Info. Each one sends the following:

- `80 e7` with exactly that Info amount and source `0x17`, then `80 e4` with the new total and source `0x17`. An example is `0e 80 e7 f4 3d 00 00 00 00 00 00 17 00 00 00` followed by `0a 80 e4 7a 8d 78 00 17 00 00 00`, a 15,860-Info corpse in `actions_combat_marketplace_abilitychangecoder.log` at 10:28:50.
- Every retail `80 e7` with source `0x17` is followed by its `80 e4` with source `0x17`. There are 53 such pairs.
- One Take All credited nothing. It sent the `80 e4` with source `0x17` alone (`…Vector_abilityloadoutchange.log`).

## The server

`ServerPackets.BuildCorpseInfo(credited, total)` sends `80 e7` with +credited and source `0x17` only when Info was credited, then always sends `80 e4` with the total and source `0x17`. `ClaimCorpseLoot` now returns the amount it actually credited. That amount can be less than the corpse's Info when the signed account cap clips it.

Both corpse Take All paths use these records: the ordinary `NpcLoot.ClaimOrdinary` and the mission-corpse branch. A second Take All of a corpse whose Info is gone sends no `80 e7`.

These sources are **not changed** here, though they also send `80 e4` without an `80 e7` and so print no line:

- mission rewards (source 2);
- crafting and compiling;
- ordinary item compile;
- the faction bank deposit.

Each needs its own retail evidence.

## QA

- **Unit tests.** `LootInfoSourceTests` matches both builders byte for byte with the retail records and checks the total-only case. The earned-reward ledgers (`MervRewardLedger`, `ZionAfter1212RewardLedger`, `DisturbingTrendsRewardLedger`) accept the corpse `80 e7` only inside a Loot operation and require it to equal the window's Info. Their tests now carry the retail records.
- **Headless `loot-info-source`.** It kills WinterFrost, sends the client's target clear, then Take All. It expects `80 e7` with exactly the window Info and source `0x17` before `80 e4` with the new total and source `0x17`, and the wallet in the database to match. A second Take All sends no `80 e7`.
- **NativeQa mode `loot-info-source`.** The fixture is the Loot Gear Targets, with 300 s corpses and no dev commands. The tester kills a target, notes the window's Info N, and clicks Take All. The chat should read "You gained N information from searching a body." `--bootstrap-checks loot-info-source` proves that a stock probe's kill and Take All receive both records.
