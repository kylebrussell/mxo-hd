# Audit cosmetic rows: gameplay effect or metadata

This review covers the 14 rows that the ability audit marked `cosmetic`. For each row it decides from the shipped 7.6005 data whether there is a gameplay effect the server must implement. The sources are `gameobjects.pkb` (GOB SHA-256 `3e47f11012f6f219a26c9f5decfa10cbc00726c397937d03c3068254e5424103`), the shipped Python under `research/client-scripts`, and read-only string searches of `client.dll` (SHA-256 `cb5ffcc6bb046fc01e9b10cd8e0c5aa86a82ce8a6a50549c0af6b5c55f79cf3a`). The GOB sweep reads all 44,406 templates with `research/abilities/extract_catalog.py extract(..., raw_goids=True)`. It checks every integer field that stores one of these rows' ability GOIDs and every string field that names a callback.

| Row | Verdict | Evidence |
|---|---|---|
| 18 Coder | **metadata only** (tree container) | No StatModifier, grant, TestFunction or CastingScript. Seven children list it as their DisciplineBelongsTo (24, 27, 30, 36, 37, 970, 1008), and 23 and 276 list it as a prerequisite. No other template refers to it. The shipped [`CoderApplication(subject, invItem, buffValue)`](../research/client-scripts/crafting_server.py#L224) would add seven 60 s crafting records, but nothing calls it. No script calls it, no GOB string field names it, and `client.dll` has no such string. The callback is unreachable in 7.6005, so the server does not invent a `buffValue`. |
| 397 Game Master | **metadata only** | No modifier. Its only component 93 has AttributeLink 0. It has no children. The only other template that names it is the NPC prerequisite in NPCAssassin 714. No script names it. |
| 537 Data Miner | **metadata only** (tree container) | No modifier. It is the parent of 538–541, 621 and 622, and requires 621@30, 538 and 540. No script names `DataMinerAbility`. |
| 538 Data Node Goggles | **metadata only** (prerequisite tier) | No modifier. It requires 621@20. 537 and 539 require it. No tool or script names it. The locator flag the scripts read is 540 `AdvancedDataNodeGogglesAbility` ([misc.py](../research/client-scripts/ability/spy/misc.py#L228), [tempmods.py](../research/client-scripts/tempmods.py#L639)). |
| 539 Data Tap | **metadata only** (prerequisite tier) | No modifier. It requires 621@22 and 538. Nothing depends on it. The tap flag the scripts read is 541 `AdvancedDataTapAbility` ([misc.py](../research/client-scripts/ability/spy/misc.py#L222)). |
| 1199 Organization | **metadata only** (tree container) | Memory cost 0. It requires Awakened 2@1, and the organization abilities 1163–1198 list it as their parent. The per-ability [`TestOrgAbility`](../research/client-scripts/tempmods.py#L2538) belongs to those children, which are audited in their own rows (1180–1182). |
| 75 Resist Infection | **record only; consumer proven null** | It has one modifier, 1055 Debuff Area Radius Bonus, at learned level × 0.5, which is +25 at 50. 1055 reaches the radius only through 177's AttributeLink. That link uses 177's own coefficient, and the native getter zero-fills it ([ABILITY-DEBUFF-RADIUS.md](ABILITY-DEBUFF-RADIUS.md#initial-linked-attribute-default)). The stock client confirmed this for Howitzer 356's 1055 +5 ([PR1056](https://github.com/kylebrussell/mxo-hd/pull/1056#issuecomment-7121743549)). |
| 161 Uncanny Senses | **record only; consumer proven null** | It has one modifier, 577 Sneak Attack Detection, at learned level × 4.0 with a rank cap of 10, so +40. 577 has no AttributeLink. Its only shipped reader is `BaseSneakAttackDepAttr`. [`BaseSneakAttackTestFn`](../research/client-scripts/ability/spy/sneaks.py#L84) declares that dependency but sets `SUCCESS` without reading it. |
| 297 Cryptography | **record only; consumer proven null** | Decryption Skill 709 is stored, and no script or template reads it. The shipped `EncryptCode`/`DecryptCode` (rules 6003/6004) read the learned 297 × 4 and an `Encrypt/DecryptDifficulty` target. They also require `Tool/Class` 4001, the Decomp Tool, while Cryptography_Tool 614 is class 4004. No template uses rule 6003 or 6004, and none stores either difficulty. `CodeObj/IsEncrypted` appears only on 536 EncryptedCodeProxy. The tool action has no recoverable executor. |
| 512 Repair Items | **record only; consumer proven null** | Repair Skill 708 is stored, and 157 apparel `RepairMod`s add +1 to +3. Nothing reads it. The only shipped repair rule, `Repair` 1337 ([serverrules.py](../research/client-scripts/serverrules.py#L333)), returns SUCCESS without checking the ability, tool or skill. Its only RepairUsable template, HardlineJunctionBox 7456, has no shipped placement. No item stores a durability or condition field. Only the `InvItem/CantBeRepaired` flag exists. |
| 165 Tap Data Node, 622 Siphon Data Node | **blocked: data-node tapping executor** | Tap Data Node Skill 704 is stored, and no shipped script reads it. `TapDataNode_Subject`, `UpdateTapDataNode` and `TermTapDataNode` delegate to native `activateTapDataNode` and `updateTapDataNode`. The client only has the `TapDataNode` progress layout. The GOB stores rates (750, 1,000 and 1,100 Info/s), tool fields (TapBonus, RedFrag*, Sequence*) and node 606 (AccessLevel 0, InfoAmount 1100, Purity 50). It does not store the access contest, yield or depletion rules, and the shipped world data places no data node ([DATA-MINING.md](DATA-MINING.md)). 622 also stores `Ability/AbilityID` 165, which makes it the 165 alias that the advanced extractors activate. |
| 35, 697 Code Shaper | **real effect; blocked: aura executor and incoming pet viral path** | While toggled, the shipped 35 pulses `ApplyAuraEffect` 697 every 5 s. It has no IS drain, and `utility.turnOffAuras` lists it. 697 targets friendly simulacra (selector 19) within 10 m and gives Viral Defense 183 at caster level × 0.96 for 5 s. The server has no Code Shaper aura: `AbilityAuras.Handles(35)` is false. Even with that aura, the only incoming damage to a player pet is NPC melee retaliation (`CoderPets.MitigateRetaliation`). Nothing would consume a pet's Viral Defense. |

## Server behavior and tests

The six metadata rows and the two record-only rows need no new server code. `CosmeticRowResolutionTests` pins that state:

- `MetadataOnlyRowsAuthorNoModifierGrantCallbackOrExecutor`: loading any of 18, 397, 537, 538, 539 or 1199 changes no stat that the catalog can name. Each row has no modifier, grant, aura, buff, temp-mod, pet, utility, test, script or tool executor.
- `CoderDisciplineDoesNotReachTheShippedCoderApplicationCraftingBonuses`: loading Coder leaves every crafting total unchanged.
- `ResistInfectionPublishesOnly1055AndLeavesEveryDebuffRadiusUnchanged`: the only change is 1055 +25. The radius of 333, 38, 60 and 97 stays the same, and 177 stays at 0. The earlier `AbilityPassiveTests.DirectDebuffRadiusUsesCaster177WhileUnproven75LinkStaysExcluded` covers the same boundary.
- `UncannySensesPublishesOnlySneakAttackDetectionAtItsRankCap` and `SneakOpenerAdmissionIgnoresTheTargetsSneakAttackDetection`: the only change is 577 +40. Detection 204 does not change. The Suplex and Diving Frankensteiner rear admissions succeed against the same target whether or not it has 161 loaded.

The blocked rows stay `cosmetic`. Their server text names the missing system. Code Shaper 35/697 is now a `blocked` row too: its Viral Defense can only matter once an NPC deals viral damage to a player simulacrum, which belongs to the NPC combat lane. Until then an aura pulse would publish a number nothing reads. The pulse itself is fully sourced: `ApplyAuraEffect` 697 every 5 s, selector 19, 10 m, caster level × 0.96 for 5 s. It should be added together with that path.

**Cryptography and Repair Items are record-only.** Their skill stats have no reader anywhere in 7.6005, and their only shipped rules can never run:

- No template uses the encryption rules 6003/6004 or stores a difficulty.
- The repair rule 1337 ignores the ability, the tool and the skill.

In stock, loading either one therefore publishes its +50 skill record and changes nothing else. That is what the server does. Both rows move to `partial` with tests and evidence, and they wait only on the native record check below.

`CraftingToolSkillsPublishOnlyTheirUnreadSkillRecord` pins this behaviour for both:

- The skill is the only stat that changes.
- No stat links to the skill.
- The template is a tool ability with no casting script.
- No executor handles it.

**Tap Data Node 165 and Siphon Data Node 622 are blocked.** The audit's `remaining` column now records a single `blocked` item, which evidence cannot close:

- Tapping runs in the unshipped server natives `activateTapDataNode` and `updateTapDataNode`.
- No shipped script reads Tap Data Node Skill 704.
- The shipped data has no access, yield or depletion rules, and places no data node.

Recreating tapping would be a design choice, not parity.

## Native checks (Claude only)

Use the normal NativeQa lock and cleanup workflow on the PR head. Mode `ability-parity-metadata-rows` loads 18, 397, 537, 538, 539, 1199 and 75 with their stored prerequisites, and prints its numbered steps when the fixture is ready. It is a record and Archive check only. A pass becomes native family `metadata-only-discipline-load-stock`, with representative 397, for those seven rows.

Mode `ability-parity-record-only-skills` loads Cryptography 297 and Repair Items 512 with their stored prerequisites. Steps:

1. Check that Status > Bonuses shows Decryption Skill +50 and Repair Skill +50.
2. Run `?qaunload` and then `?qaload` for each of 297 and 512.
3. Confirm that only that row's line and its `80 bc` record disappear and return.

A pass becomes native family `record-only-skill-stock`, with representative 297.

161 needs no new run. Its existing `uncanny-senses` family ([PR480](https://github.com/kylebrussell/mxo-hd/pull/480)) already shows the stock client removing and restoring source 161's Sneak Attack Detection +40.
