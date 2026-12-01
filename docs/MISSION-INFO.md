# Mission Info: "from completing a mission"

A completed mission paid its Info silently. The client prints "You gained N information from completing a mission." only for `80 e7` with source 2. The server sent only `80 e4`, the new total, with source 2. The client uses `80 e4` just to set the wallet, so no line appeared. The client side is the same as for corpse Info; see [LOOT-INFO.md](LOOT-INFO.md).

| Source | Suffix |
|---|---|
| 2 | "from completing a mission" (`0x8000001b`, from the jump table at `621e5e1c`) |

## Retail

Six retail mission completions in `research/packet-dumps` paid Info: four in `luizoe_old_sniffer_Recursion.log` and `Recursion_Char.log`, and two in `luizoe_old_sniffer_Unknown.log`. Each sends `80 e7` with exactly the Info that the mission's `80 a2` summary names, then `80 e4` with the new total. Both carry source 2, and they come after the XP pair (`80 e6`, `80 e5`).

Here is mission 1201 completed in `Recursion.log` at 19:53:54. It is the same mission the headless `mission-rewards-welcome` scenario runs.

```
80 ab …                                          reputation
80 a2 00 … 0c 7b 00 00 f8 2a 00 00 …             summary: 31,500 Info, 11,000 XP
80 e6 f8 2a 00 00 02 00 00 00                    +11,000 XP, mission
80 e5 89 58 00 00 02 00 00 00                    XP total
80 e7 0c 7b 00 00 00 00 00 00 02 00 00 00        +31,500 Info, "from completing a mission"
80 e4 b2 d9 00 00 02 00 00 00                    Info total 55,730
```

Ten more `80 e4` records with source 2 come without an `80 e7`. Their summaries name no Info, or they are tutorial and zero-Info completions. The client prints nothing for them.

## The server

`MissionRuntime` completion now sends `ServerPackets.BuildInfoCredit(InfoCredited, InfoTotal, 2)` where it used to send the bare `80 e4`. That is `80 e7` with +credited when something was credited, then `80 e4` with the total. It only runs when the mission pays Info, and not when the completion was already committed. `BuildCorpseInfo` is the same builder with source `0x17`.

The earned-reward ledgers (`MervRewardLedger`, `ZionAfter1212RewardLedger`, `DisturbingTrendsRewardLedger`) now accept one positive `80 e7` with source 2 before each mission `80 e4`, and require the two to be equal.

## QA

- **Unit tests.** `MissionInfoSourceTests` matches the builder byte for byte with the retail mission 1201 records and checks the total-only case. The ledger tests carry the new delta.
- **Headless `mission-rewards-welcome` and `mission-rewards-hothouse`.** They now wait for `80 e7 <Info> 02 00 00 00` before the `80 e4` total. A relog announces no mission Info.
- **NativeQa mode `mission-info-source`.** It runs Welcome to the Matrix (1201) from the Mara contact. Completing it should print "You gained 31,500 information from completing a mission." with the wallet up by 31,500.
