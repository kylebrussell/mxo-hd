# EMCP Blast1025: conditional NPC executor (partial)

`general.py:157` starts damage at0, tests the target's `hasAbility[NPCEMPWeaknessAbility]`, then uses5000 and calls `dealAbilityDamage(..., Neutral, True)`. Catalog marker1026 is now an explicit per-NPC server grant. Names, caster ownership and ability request parameters never confer it. Activating1026 is refused. No production NPC receives the marker by default.

The stored1025 template has CastDirectObjects4, radius10, cast1s, recast30s, ExecutionFX0x28000a43, TestFunction2, MemoryCost1 and no stored IS cost or RequiresTool. The ordinary cast callback now evaluates visible living hostile same-district NPCs around the caster, using the existing selector4/same-floor area policy also used by Reactive Code942. Marked targets lose fixed neutral5000 without a damage roll, caster influence or resistance multiplier, through ordinary NPC HP/death/loot/reward handling. Ordinary targets lose0 and do not enter combat from a zero hit. Player subjects cannot own the NPC marker and take0. Existing cast/cooldown/control/lifecycle processing remains authoritative.

## Source ownership and limits

Read-only reproduction:

```powershell
python research/abilities/extract_emp_blast.py --client C:/Users/russe/Developer/mxo-client/MxO --output research/abilities/emp_blast_source.json
```

The [snapshot](../research/abilities/emp_blast_source.json) includes GOB SHA256, decoded1025/1026/item43046 templates and all raw byte-aligned references in every indexed ordinary/class record. Marker1026 occurs only in its own AbilityID. No production NPC grant owner is established. Server-side mission/event grants, indirect grants or runtime grants absent from this client GOB remain possible.

Item43046 `EMPDevice` (EMCP Device) has TriggeredAbility/ReqAbilityID1025, level1, IsAConsumable1, ExecuteRuleID10001, CantBeCrafted/CantBeDecompiled1 and Complexity35. This proves a consumable references1025; it does not prove item-only use or prohibit legitimately loaded1025. No invented item-only restriction is added. Item activation/consumption remains absent.

Remaining gaps: production marker grants/eligibility, TestFunction2/native target filtering, consumable source/wire contract, omitted engine IS default (existing server fallback20 remains), exact zero-damage output and native visuals. Target-hit FX currently reuses stored ExecutionFX, a server presentation choice requiring native comparison. The executor is partial coverage, not completed parity.

## Disposable fixture

`?combatdepth empweakness on|off [HP]` changes only the selected living hostile NPC. Optional positive HP explicitly sets fixture max/current HP. Exact MXO_DEV_COMMANDS=1 and database prefix mxotest_ are checked before lookup/mutation. No production caller-selected marker is accepted. `?combatdepth cast 1025` uses the ordinary ability handler.

Fresh scenario `ability-emp-blast` checks unmarked0, refusal of marker activation,30s cooldown denial, marked6000 to1000 and1000 to0, HP/FX packets and protocol parsing. Units cover target-specific grant/removal, unrelated grants, exact fixture gates and stored timing/selector values.

Claude-only NativeQa mode `emp-blast` owns2,17,1025 and starts at the normal NPC fixture. Read-only `--fixture-plan emp-blast` must report dev1 before setup. The worker never executes setup, opens the native client, takes its lock or submits broker requests. The PR contains the pinned-head one-pass native checklist.

## Source review of the open items

Each open item from the earlier review is either resolved or recorded as unrecoverable below.

- **IS cost: resolved, 0.** The 1025 record stores 47 bytes and ends before the IS-cost field. The native loader (`6231bad0`) reads only the stored bytes, and the getter (`622ffce0`) zero-fills anything past them ([ABILITY-DEBUFF-RADIUS.md](ABILITY-DEBUFF-RADIUS.md)). Stock therefore charges nothing. `AbilityCosts.ZeroFilled` now returns 0 for 1025 instead of the generic fallback of 20, and the 20 IS seen in the PR1178 native run was that fallback. 35 other audit rows also have no stored cost and still use the fallback. Among them are the exile weapons 207, 208, 547 and 1022–1024, which have the same record layout. They are left unchanged until each is reviewed.
- **TestFunction 2: type known, no roll.** `client.dll` maps TestFunction 2 to the viral attack/defense contest. Other abilities with the same selector and TestFunction 2 (38, 47, 97, 694, 701, 946) roll that contest for each target. `EMPBlast_DirectObject` itself never reads it, and nothing shows whether the server rolled it for this neutral fixed-damage script. Not rolling it remains a server choice, pinned by `AreaDisruptionTests` and `UiLagAreaTests`.
- **Item source: partly shipped.** The four `Collector_*_Merovingian_PDA` templates (39545, 39547, 39550, 39554) map `MISSIONREWARDS_EMCP_Codes_42` to `MISSIONREWARDS_EMCP_Stack_42`, with the dialogue in strings `dc00001a`/`dc00001b`. `EMCP_Codes` 43050 cannot be traded or sold. EMPDevice 43046's `ExecuteRuleID` 10001 is `serverrules.TestInvPickup`, a mission-key pickup rule, not an activation rule. The reward tables' contents are not shipped: `client.dll` has no `MISSIONREWARDS` strings.
- **Server-only, and not recoverable:**
  - which NPCs own the 1026 marker (NPC ability lists are not in the client GOB);
  - the reward-table contents;
  - the wire contract and result of using EMPDevice 43046.

  None of the 277 tracked capture files contains a 1025 request, a 1026 reference or "EMCP" text. The audit's `source-parity` item now names exactly these items.
