# Progression parity audit

This audit covers the path from a new character to the level cap. For each progression path it records what retail did and what the server does. It also records which test proves it end to end, and what is still missing. Line references are to master `fb5c84b06`.

Status values:

- **done**: matches the retail evidence and a headless scenario covers it over the real protocol.
- **partial**: implemented, but part of the retail behaviour is missing or rests on an OURS policy.
- **gap**: retail had it and the server does not.
- **untested e2e**: implemented, but only unit tests cover it.

The constants below come from the client's own server-side Python, decompiled under [research/client-scripts](../research/client-scripts), and from the retail captures under `research/packet-dumps`.

## 1. Experience sources

### 1.1 NPC kills

**Retail.** [experience.py](../research/client-scripts/experience.py) `ComputeExperience`:

```
rank x 3^((1 + npcLevel - playerLevel) / 7) x (playerDamage / totalDamage)
x 5 x (level - 1)    (level 1 counts as 2; XPKnob 1)
```

Kills by an owned NPC (a simulacrum) give 0. The rank constants are console variables. Weakling 67 and Tough 135 fit all 15 captured kill rewards exactly. `ComputeGroupBonus` multiplies a team member's experience by 1.2, 1.5, 1.6, 1.75 or 2.1 for teams of 2 to 6.

**Server.** [KillExperience.cs:25](../hds/world/Structures/KillExperience.cs) implements the solo formula. [CombatHandler.cs:1101](../hds/world/Client/RpcHandlers/CombatHandler.cs) `RewardNpcDefeatCore` pays it through `PlayerRewards.GrantExperience` ([MissionRuntime.cs:1941](../hds/world/Structures/MissionRuntime.cs)). The rewards are `80 e6` (gain, type 01), then `80 e5` (total), then the level-up check. Tutorial fights give nothing, as in retail.

Open-world kills are shared by [KillShares.cs](../hds/world/Structures/KillShares.cs). Every NPC keeps a ledger of the health each player took off it ([Mob.cs](../hds/world/Structures/Mob.cs) `HitEnemyWithDamage`). A simulacrum's damage counts for its owner. At death, each player's share is their damage over the total.

A team's damage is pooled. That share, times `GroupBonus` for the teammates who receive it, is split evenly between them, each at their own level. A teammate receives a share if they dealt damage, or if they are alive in the district within 100 m. Three choices here are OURS: the pooling, the even split and the range. The engine code that called `ComputeGroupBonus` is not in the scripts. Kills inside a mission still go through the mission checkpoint.

NPC rank comes from the retail spawns. Every captured NPC creation carries NPCRank, where 1 is boss, 2 is tough and 3 is weakling: Chopper Runners are 3, Chopper Jumpers 2, and A.S.P. Majors and Special Agents 1. `mob_parsed.csv` keeps it in column 17. Each world NPC now spawns with its captured rank, instead of 1 for all, and pays that rank's multiplier ([KillExperience.cs](../hds/world/Structures/KillExperience.cs) `RankMultiplier`). A level 1 Chopper Jumper killed at level 2 pays 675, the captured tough reward.

**Safeguard (OURS, production only).** Nothing in the scripts or captures bounds the formula, so a level 10 character's kill of a level 79 boss would pay 358,722,675 (level 50). With `MXO_KILL_XP_LEVEL_CAP` (default 2 with `MXO_ENV=production`, off otherwise) a kill pays at most what reaches the start of level + N. Ordinary kills are untouched ([KillExperience.cs](../hds/world/Structures/KillExperience.cs) `Bounded`; [HOSTING.md](HOSTING.md); headless `kill-xp-level-cap`).

No kill of a rank 1 NPC was captured, and `BossKillMultiplier` was a console variable. Bosses take the tough 135, which is OURS. NPCs without a captured spawn, such as mission NPCs, pay as weaklings, as `ComputeExperience` does when the rank is unset.

**Tests.**

- Unit: `KillExperienceTests`, `KillSharesTests`, `NpcRankTests`.
- Headless: `team-kill-share` (a team of two shares a real kill; a bystander gets nothing), `npc-rank-tough-kill` (a real Chopper Jumper spawns as rank 2 and pays 675 at level 2), `open-world-first-level` (two real Chopper Runner kills take level 1 to 2), `earned-level-three` and `earned-level-four` (one real kill crosses the threshold, then a relog), `captured-rewards-17` and `captured-rewards-50`.

**Status: done** for weakling and tough kills, the damage share and the team share. Boss amounts are OURS.

### 1.2 Missions

**Retail.** Captured Welcome-mission completions send `80 a2`, then `80 e6` with type 02, then `80 e5`. At level 2 they gave 5,500 or 3,000 XP, depending on difficulty. No reward formula ships in the client scripts.

**Server.**

- [MissionRewards.cs:15](../hds/world/Structures/MissionRewards.cs) scales the authored reward by completion-time level. This scaling is an explicit **OURS** policy ([MISSION-REWARDS.md](MISSION-REWARDS.md)).
- Kill XP inside a mission is committed with the mission checkpoint ([MissionPersistence.cs:159](../hds/world/Structures/MissionPersistence.cs)).
- Mission computer hacks award `serverrules.ComputerHack` XP ([MissionPersistence.cs:128](../hds/world/Structures/MissionPersistence.cs), [MyWorldDbMissions.cs:113](../hds/databases/mysql/MyWorldDbMissions.cs)).

**Tests.**

- Unit: `MissionRewardTests`, `CapturedMissionReferenceTests`.
- Headless: `mission-rewards-welcome`, `mission-rewards-hothouse`, the Machines, Merovingian and Zion chain scenarios (each checks XP against all gain events), and `team-shared-mission-kill`.

**Status: partial.** The flow is done; the reward amounts are OURS.

### 1.3 Tutorial

**Retail.** The tutorial's only experience is the 501 XP from `grantExperience(a, 501)`, sent with type 03. It takes the character from level 1 to 2 ([tutorial-wire-spec.md](../research/missions/tutorial-wire-spec.md) step 29).

**Server.** [TutorialMission.cs:863](../hds/world/Structures/TutorialMission.cs) grants 501 with type 03.

**Tests.** `TutorialPacketTests` and the tutorial headless scenarios.

**Status: done.**

### 1.4 Pick Lock, Disable Security Devices and Hack Computer

**Retail.** [serverrules.py](../research/client-scripts/serverrules.py) `DoorPickLock` (rule 4000), `SecurityPBXDisable` (1012) and `ComputerHack` each end with `addExperience(int(67 + 1 x (L x 67 x 5 - 67)))`, where L is level - 1. The reasons are `RST.LOCKPICK`, `RST.DISABLEDEVICE` and `RST.HACKCOMPUTER`.

In the decompiled `DoorPickLock` and `SecurityPBXDisable`, the multiplier is only assigned inside `if level != 1`. At level 1 the rule raises before `addExperience` runs. `ComputerHack` assigns it unconditionally.

**Server.**

- Hack Computer pays inside missions (section 1.2).
- Pick Lock and Disable Security Devices now pay `UtilityAbilities.DeviceExperience`, which is the Hack Computer amount: 335 per level above 1, and 0 at level 1 as in the decompiled rules ([UtilityAbilities.cs](../hds/world/Structures/UtilityAbilities.cs)). Disable pays for an alarm as well as for access, as `SecurityPBXDisable` does.
- The XP is paid only for a use that the object's current state offers, so an opened safe or a spent panel cannot be farmed with forged uses. This guard is OURS.
- The gain uses the client's own lines: reason 29, "from lock picking", and 31, "from disabling a security system". These come from the client.dll `80 e6` jump table, either side of 30, the Hack Computer reason (PR #1432).

**Tests.**

- Unit: `UtilityAbilityTests`.
- Headless: `utility-mission-locked-safe` (16,415 XP at level 50 once, failures and a forged re-pick pay nothing) and `utility-security-and-traps` (the panel pays once, and the `?progression panel` fixture pays again).

**Status: done.**

### 1.5 Hardline discovery (Synchronize)

**Retail.** Synchronizing a new hardline (`80 fa` construct, hardline, 01) was followed in the same packet by `80 e6 <gain> 1b 00 00 00` and `80 e5 <total> 1b`. Reason 0x1b appears only here. The captured samples are below. L is the level before the gain.

| Capture | Hardline | L | Gain |
|---|---|---:|---:|
| luizoe Unknown 17:30:04 | 1/129 Uriah Industrial (SW) | 2 | 1,567 |
| luizoe Unknown 17:33:20 | 1/49 Mara (NW) | 2 | 2,432 |
| crashover2k 020 2-person | 1/49 Mara (NW) | 2 | 2,432 |
| luizoe Recursion 19:48:08 | 1/146 Tabor Park (W) | 2 | 2,432 |
| luizoe Unknown 17:38:41 | 1/152 Mara (Central) | 3 | 4,358 |
| luizoe Recursion 19:54:50 | 1/128 Achan (N) | 4 | 6,000 |
| medanon niobe3 | 2/69 | 50 | 79,416,249 (no `80 e5`) |

The default Mara hardline (1/153), which the Loading Area tutorial exit registers, never pays. Rajko's level-50 re-synchronizes of known hardlines send `80 fa` without any `80 e6`.

Hardline 49 paid 2,432 at level 2 in two different characters' captures, so the amount is deterministic. The four level 2 and 3 samples fit `ComputeGenericExperience(L, t)` exactly: `C x 3^((1 + t - L) / 10) x 5 x (L - 1)`, truncated. Here C is 202/3 (about 67.33), and t is 19 for hardlines 49, 146 and 152 and 15 for hardline 129. The level 4 sample, 6,000, does not fit a whole t; it may be capped. No per-hardline level table has been recovered.

**Server.** [TeleportHandler.cs](../hds/world/Client/RpcHandlers/TeleportHandler.cs) records the discovery and sends `80 fa`. For a new discovery it then pays [HardlineDiscovery.cs](../hds/world/Structures/HardlineDiscovery.cs) through the ordinary gain with reason 0x1b (`80 e6` and `80 e5`).

The amount is the fit described above, an OURS policy: C = 202/3, task level 19 except the captured 15 for 1/129. It reproduces the four level 2 and 3 samples exactly. It gives 5,857 for 1/128 at level 4, where retail paid 6,000. Known hardlines pay nothing.

**Tests.**

- Unit: `HardlineDiscoveryTests`.
- Headless: `hardline-discovery-experience`. A level 3 character's first Synchronize at Mara Central gives `80 fa`, then `80 e6` 4,358 and `80 e5` with reason 0x1b, as in luizoe Unknown 17:38:41. A second Synchronize pays nothing. `?progression unsync` and an ordinary relog leave 1/152 out of the login list (HardlineUploadRequired on), and Synchronize pays again.

**Status: partial.** The flow and the level 2 and 3 amounts match retail. The other per-hardline amounts and the level 50 presentation are not recovered.

### 1.6 Crafting (compile, Write Code, decompile)

**Retail.** experience.py defines `ComputeExperienceWriteCode` and `ComputeExperienceDecompile`, both `67 x 3^((1 + complexity - L) / 10)`, level-scaled. The engine calls them, and no script does. No crafting-related `80 e6` was captured; the only reasons seen are 01, 02, 03 and 1b.

**Server.** Compile and Write Code give no XP ([CRAFTING.md](CRAFTING.md) and [COMPILE-ITEMS.md](COMPILE-ITEMS.md) list compile XP as open).

**Tests.** None.

**Status: gap.** The formula is known, but the hook point and the item complexity mapping are not.

### 1.7 Data nodes

**Retail.** Developer interviews say tapping paid experience ([DATA-MINING.md](DATA-MINING.md)). No capture or script gives a formula.

**Server.** No XP.

**Status: gap.** No evidence-based formula exists.

### 1.8 Golden-ticket experience boosts

**Retail.** `rshooks.ExperienceBoostHalfLevel` and `ExperienceBoostQuarterLevel` add `level_exp_reqs[level] / 5` and `/ 10`, with reason `RST.GOLDEN_TICKET`.

**Server.** None. No shipped item has been found that calls them.

**Status: gap** (low priority; event items).

## 2. XP curve and level-up

**Retail.**

- Thresholds come from client.dll 0x625d8590/0x625d8610 and agree with `rshooks.level_exp_reqs`. Captured level-ups agree too: 500, 5,000, 21,000 and 60,000 XP for levels 2 to 5.
- `rshooks.GoUpALevel` recalculates MaxHealth and InnerStrengthMax and raises the current values by the same amount. It sends `ID_LEVEL_UP_FEEDBACK` as a system message and plays `FX_CHARACTER_LEVEL_UP` (0x280005b9).
- It opens advice windows at levels 3, 8, 9, 10 and 15. The level 3 window was captured as `81 8c ... 2e 00 00 80 ...`.
- Captured own views show MaxHealth 200, 250, 300 and 350 and InnerStrengthMax 103 to 112 at levels 2 to 5.
- Every captured level-50 own view, unbuffed, shows MaxHealth 2,600 and InnerStrengthMax 247. That covers Rajko NearTheEnd (Zombies, Jump, Agents and others), crashover2k afterwhoruneo old_world (959 records) and proxy, Vector, and actions_combat. The higher values seen (2,655 and 2,737) are buffed. Both ends fit one step per level whatever the attributes: 100 + 50 x level and 97 + 3 x level.

**Server.**

- [PlayerProgression.cs:24](../hds/world/Structures/PlayerProgression.cs) `ExperienceForLevel` and line 38 `LevelForExperience` handle the thresholds.
- Line 66 `ApplyLevelUps` sends the own-view level, maxima, current values and effect, the feedback line and the advice windows (line 130). It also updates other players' views and saves the level.
- Lines 49 and 55 hold the HP and IS steps.

The same steps hold to level 50, matching the captured level-50 own views exactly. Several level-ups in one gain present once, with each crossed level's advice window in order.

**Tests.**

- Unit: `PlayerProgressionTests`, `LevelUpAdviceTests`.
- Headless: `open-world-first-level`, `earned-level-three` (level 3 advice), `earned-level-four`, `other-view-level-up-and-equipment`, `level-fifty-seed-moves`, `level-curve-to-fifty` (level 1 to 49 in one gain with all five advice windows, then a kill to 50 at 2,600 and 247, then XP without a level).

**Status: done.** Captures cover levels 1 to 5 and 50. No level 6 to 49 own view was captured, but the linear steps meet the level-50 values exactly.

## 3. Attribute points

**Retail.** The client offers `level - 1` points (client.dll 0x625c5320). The five attributes start at 8 and cap at 30 (GOB). The request is `80 b5` and the reply is `80 b6`. No Info is spent. Captured: the tutorial's 52+1 request answered with status 0 and NewLevel 9.

**Server.** [AttributeAllocation.cs:110](../hds/world/Structures/AttributeAllocation.cs) handles the request. The whole batch commits atomically against the persisted XP and the cap ([ATTRIBUTE-ALLOCATION.md](ATTRIBUTE-ALLOCATION.md)). The margin sends spent points through `CharacterAttributes.BuildSpentPoints` ([PlayerProgression.cs:418](../hds/world/Structures/PlayerProgression.cs)).

**Tests.**

- Unit: `AttributeAllocationTests`.
- Headless: `attribute-allocation-authority`, `attribute-lifecycle-parity`.

**Status: done.** Respec (`GoldenTicketRespec`) is not implemented.

## 4. Ability (Info) training

**Retail.** Upgrades cost Info: `200 x (old + 1)^2` per level. The cost is multiplied by LevelingCost and UpgradeCostMultiplier, plus the mastery base-step term (client.dll 0x62518f00). Captured prices: Awakened 1 to 2 costs 800, Write Code 1 to 4 costs 2,900, Detection 1 to 50 costs 8,584,800. 7.6005 has no separate ability-point currency. Training is capped by the character level derived from XP and by AbilityLevelCap.

**Server.** [AbilityTraining.cs:160](../hds/world/Structures/AbilityTraining.cs) handles `80 b7`. The Info debit and the new level commit together ([ABILITY-TRAINING-AUTHORITY.md](ABILITY-TRAINING-AUTHORITY.md)).

**Tests.**

- Unit: `AbilityTrainingTests`.
- Headless: `ability-training-authority`, `training-lifecycle-parity`.

**Status: done.**

## 5. Loadout memory cap

**Retail.** Capacity by level comes from the client.dll 0x625d86f0 table: 16 at level 1, 24 at level 2, rising to 100 at level 50. Costs are MemCost or InventoryMemCost.

**Server.** [AbilityMemory.cs:10](../hds/world/Structures/AbilityMemory.cs) holds the capacity table. `80 ae` loads are admitted against it ([ABILITY-MEMORY.md](ABILITY-MEMORY.md)).

**Tests.**

- Unit: `AbilityMemoryTests`.
- Headless: `ability-memory-admission` (exactly 16 admitted and 17 refused at level 1), `ability-memory-ui-compatibility`, `loadout-lifecycle-parity`.

**Status: done.**

## 6. Archetype tree unlocks and prerequisites

**Retail.** Abilities are bought as codes from vendors (bag item 46). They are learned by Upload at a hardline or in Loading Area Central Storage. A load must satisfy `ReqAbilityID`/`ReqAbilityLevel`, met by owned or loaded parents, and `ReqCharLevel` (client.dll 0x621de9f0). The shipped graph has 1,429 edges and 53 character-level prerequisites.

**Server.**

- Vendor acquisition: [VendorHandler.cs:129](../hds/world/Client/RpcHandlers/VendorHandler.cs).
- Upload: [CodeStorageHandler.cs:69](../hds/world/Client/RpcHandlers/CodeStorageHandler.cs).
- Load admission: [AbilityLoadQualification.cs:10](../hds/world/Structures/AbilityLoadQualification.cs).

See [ABILITY-ACQUISITION.md](ABILITY-ACQUISITION.md) and [ABILITY-LOAD-PREREQUISITES.md](ABILITY-LOAD-PREREQUISITES.md).

**Tests.**

- Unit: `AbilityAcquisitionTests`, `AbilityLoadQualificationTests`.
- Headless: `ability-acquisition`, `ability-load-prerequisites`, `hardline-upload-atomic`.

**Status: done.**

## 7. Hardline booths: upload, load and training

**Retail.** The client opens the Abilities (load) panel from the hardline radial or the Loading Area. Upload is booth action 04. No retail capture shows the server refusing an off-hardline `80 ae` or `80 b7`. The client simply doesn't offer them.

**Server.** Upload is booth-only ([TeleportHandler.cs:298](../hds/world/Client/RpcHandlers/TeleportHandler.cs)). Loads ([PlayerHandler.cs:509](../hds/world/Client/RpcHandlers/PlayerHandler.cs)) and training are accepted anywhere on world, which is an explicit OURS policy in ABILITY-TRAINING-AUTHORITY.md.

**Tests.** The headless scenarios `booth-lifecycle-parity`, `hardline-upload-atomic` and `la-hardline-sync`.

**Status: partial.** The server trusts the client's booth gating for loads. There is no evidence of a retail server-side refusal, so none is added.

## 8. Reputation and faction standing

**Retail.** Mission contacts are chosen by reputation range. Every captured Welcome-mission completion sends `80 ab` for orgs 1, 4 and 5, value 0, before `80 a2` (luizoe Recursion 42241, 54879 and 94506). The amounts critical missions paid are not captured.

**Server.**

- Contacts use reputation ([MissionContacts.cs:142](../hds/world/Structures/MissionContacts.cs)).
- Reputation changes only through the dev `?rep` command ([ChatHelper.cs:140](../hds/world/Helpers/ChatHelper.cs)).
- Mission completion sends no `80 ab`.

**Tests.** The headless scenario `organization-reputation` (the `?rep` path).

**Status: partial.** Earning reputation from missions is a gap. Faction and crew standing doesn't gate levelling.

## 9. Level cap

**Retail.**

- Level 50 is the cap. `level_exp_reqs[50]` repeats `[49]`, so there is no level 51.
- At level 50, retail kept sending `80 e6` for kills, missions and hardline discoveries, but without `80 e5`. The gain field held a per-character constant: Rajko and medanon 79,416,249; crashover2k 45,728,749 for both a kill and a mission.
- Attribute points stop at 49, and memory at 100.

**Server.**

- `MaxLevel` is 50 ([PlayerProgression.cs:14](../hds/world/Structures/PlayerProgression.cs)). `LevelForExperience` stops there.
- XP keeps accumulating, and `80 e5` is still sent.
- The `characters.exp` column is a signed `int(11)` ([reality_hd.sql:72](../SQL/reality_hd.sql)). `PlayerRewards.GrantExperience` caps the total at 2,147,483,647, which is OURS. A gain is credited only up to the cap, and past it nothing is sent or saved.

**Tests.**

- Unit: `PlayerProgressionTests` (the level-50 threshold).
- Unit: `ExperienceCapTests`.
- Headless: `level-fifty-seed-moves`, `attribute-allocation-authority` (49 points), `level-curve-to-fifty`, `experience-total-cap`.

**Status: partial.** The level cap and the saved total hold. The level-50 gain presentation differs from retail: retail sent no `80 e5`, and the gain field carried an unexplained constant.

## Dev fixture

`?progression` needs MXO_DEV_COMMANDS=1 and refuses charId 2. It sets up each step for a native check in a couple of minutes, and every grant goes through the ordinary paths. NativeQa mode `progression` starts CSR110 as a fresh level 1 character at Mara Central.

| Command | Effect |
|---|---|
| `status` | Shows level, XP, the next threshold, attribute points by level, memory capacity and Info. |
| `nearlevel <N>` | Raises XP to one short of level N. |
| `kill [npc level] [rank]` | Grants a solo kill. Rank 3 is weakling (the default), 2 tough, 1 boss. |
| `killshare [npc level] [rank]` | Pays a kill this player dealt all the damage for, through the team-share path. |
| `unsync` | Forgets the nearest hardline, so the next Synchronize there is a new discovery. It also prints what that will pay. The stock booth offers Synchronize only for a hardline missing from the login list, so this needs HardlineUploadRequired on (the `progression` mode sets it) and a relog. |
| `lock`, `panel` | Spawns a locked Wall Safe or a Security Panel at the player's feet, and prints what Pick Lock or Disable will pay. NativeQa mode `progression-devices` has the abilities and tools. |
| `nearcap` | Raises XP to one short of the saved-total cap. |
| `info <amount>` | Grants Info for training. |

## Status

| Path | Status | Proof |
|---|---|---|
| Kill XP, solo weakling | done | `open-world-first-level`, `earned-level-three/four` |
| Kill XP, damage share, team share and group bonus | done (OURS pooling, split and range) | `team-kill-share` |
| Kill XP, Tough/Boss rank | done (tough captured; boss OURS at the tough multiplier) | `npc-rank-tough-kill` |
| Mission XP and Info | partial (OURS amounts) | `mission-rewards-*`, chain scenarios |
| Tutorial XP | done | tutorial scenarios |
| Hack Computer XP | done | Machines critical scenarios |
| Pick Lock / Disable Security Devices XP | done | `utility-mission-locked-safe`, `utility-security-and-traps` |
| Hardline discovery XP | partial (fitted amounts) | `hardline-discovery-experience` |
| Crafting XP | gap | none |
| Data node XP | gap (no formula) | none |
| Golden-ticket XP boosts | gap (low priority) | none |
| XP curve and level-up presentation | done (captured 1-5 and 50) | `earned-level-*`, `level-curve-to-fifty` |
| Attribute points | done | `attribute-allocation-authority` |
| Ability (Info) training | done | `ability-training-authority` |
| Memory cap | done | `ability-memory-admission` |
| Tree unlocks and prerequisites | done | `ability-acquisition`, `ability-load-prerequisites` |
| Hardline booth upload, load and training | partial (client-gated) | `booth-lifecycle-parity`, `hardline-upload-atomic` |
| Reputation from missions | partial | `organization-reputation` |
| Level cap | partial (total capped; level-50 gain presentation differs) | `level-curve-to-fifty`, `experience-total-cap` |
