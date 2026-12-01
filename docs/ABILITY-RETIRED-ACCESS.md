# Retired and unreleased ability access

This records the access answer for seven audit rows: 7 Detect Vulnerability, 13 Hyper-Strength, 366 Impart Invisibility, 871 Zen Master, 947 Packet Loss 1.0, 948 Packet Loss 2.0 and 1124 Disrupt Connection (Old). The shipped 7.6005 data does not let a retail player load or use any of them, and nothing shipped grants them. The project targets the 7.6005 client, so the parity answer is that they stay unusable. The server already enforces each gate. This package adds no grant, unlock or effect.

Two of these rows were retail player abilities at launch and were later retired. One was replaced. Two have no evidence of ever having been released.

| Row | Answer | Shipped 7.6005 gate | Supporting evidence |
|---|---|---|---|
| 7 Detect Vulnerability | retired | Stored ReqCharLevel 99. Its only role is as the owned parent that Precise Blow 15 requires, and it has no stored modifier. | Full-price buyback; 2005 guide; absent from the 2009 Awakened vendor stock |
| 13 Hyper-Strength | retired | Stored ReqCharLevel 99, with no grant, item or parent role | Full-price buyback; 2005 guide; absent from the 2009 Awakened vendor stock |
| 366 Impart Invisibility | retired | Stored ReqCharLevel 99, with no grant, item or parent role | Full-price buyback; 2005 guide (Master Shadow) |
| 871 Zen Master | retired | Stored ReqCharLevel 99. Only its own tree names it, as the discipline in `DisciplineBelongsTo`. | Full-price buyback, together with every other ability in its tree |
| 947, 948 Packet Loss 1.0/2.0 | unreleased | Stored ReqCharLevel 99, with no grant, item or parent role | No stored VendorPrice and no buyback entry; absent from the 2005 guide and the 2009 captures |
| 1124 Disrupt Connection (Old) | retired, replaced by 384 | `RequiresTool=1`, and none of the 869 shipped tools names 1124 | Tool 470 now names 1125; 384 uses the same strings; the 2005 guide documents the old effect |

## Primary evidence

**The load gate.** `CharStatsPrerequisite/ReqCharLevel` is 99 on all six level-gated rows. The client load validator at `0x621debc7` compares it with the level derived from EXP, and the retail cap is 50 ([DETECT-VULNERABILITY.md](DETECT-VULNERABILITY.md), [ABILITY-LOAD-PREREQUISITES.md](ABILITY-LOAD-PREREQUISITES.md)). The native client exempts an auto-included parent from that gate, but only when the player selects an owned child that can itself be loaded. In the prerequisite manifest, only 7 is such a parent: Precise Blow 15 and Punishing Blows 16 include it. 13, 366, 871, 947 and 948 are not in the prerequisite closure of any selectable template at or below level 50.

**No grant or item path.** A read-only sweep of all 44,406 GOB templates finds the following references:

- **7:** referenced only by `PreciseBlowAbility AblPre_DetVuln/ReqAbilityID`.
- **871:** referenced only as `DisciplineBelongsTo` by 860, 861, 862, 868, 869, 870 and 872. 872 also stores it as `Ability/AbilityID`.
- **13, 366, 947, 948:** no field names any of them.

No `TargetAbilityGrant`, item, golden ticket, NPC or vendor template references these rows.

**The retirement refund.** The shipped `rshooks.VendorBuyback` ([rshooks.py](../research/client-scripts/rshooks.py#L87)) normally pays a tenth of an ability code's price. It has a hard-coded `abilitySellFullPriceList` that instead refunds the whole VendorPrice plus training premiums. The list has 15 entries: 7, 9, 13, 14, 15, 16, 119, 196, 366, 860, 861, 868, 869, 870 and 871. In other words, these abilities could be sold back for everything they cost. Every entry is either level-99 gated itself or requires a level-99 parent. The server already pays this refund (`VendorPricing.GetSellPrice`). 947 and 948 are not on the list and have no VendorPrice.

**Launch-era existence.** The 2005 Prima guide (`mxo-research/prima`, copyrighted, not in the repo) lists the following in its ability index and code tables:

- Detect Vulnerability, Hyper-Strength, Precise Blows, Punishing Blows and Ignore Pain, as Awakened abilities.
- Impart Invisibility, under Master Shadow.
- Disrupt Connection, under Master Assassin. The guide's formula describes a stealth attack that needs a tool. It lowers the target's Combat Tactics and Viral Transmission by a contested modifier. The listed IS cost is 60 and the character requirement is 33, matching 1124's stored ReqCharLevel 33.

The guide does not mention Zen Master, Trojan Horse or Packet Loss.

**The July 2009 retail stock.** The tracked retail captures contain 112 distinct abilities in complete `81 0d` vendor opens. The five or six Awakened vendor opens list 1, 2, 5, 6, 8, 10, 11, 184, 197, 198, 217, 298, 628, 1099, 1100 and 1101. None of 7, 9, 13, 14, 15, 16, 366, 860–871, 940–948 or 1124 appears in any open. `data/vendor_items.csv` does list 7, 9, 15 and 860–871, in one repeated 20-item row. That file was parsed from older, incomplete logs, and no retail vendor open in the corpus confirms that row.

**1124.** See [ABILITY-1124.md](ABILITY-1124.md) and [ABILITY-1124-RESEARCH.md](ABILITY-1124-RESEARCH.md):

- Native `Inventory.findToolForAbility` (`0x625f12c0`) requires a component-10 tool whose `ReqAbilityID` names the ability. No shipped tool names 1124.
- Disrupt Connection Tool 470 names 1125.
- The new 384 shares 1124's Info strings and carries the replacement passive modifiers.
- No shipped script or GOB field references the Old GOID.
- The captures contain no 1124 cast.

The 2005 effect is documented only by the guide, and 7.6005 ships no executor for it, so recreating it would be a design choice rather than parity.

## What a level-99 gate does and does not prove

The gate alone does not prove retirement. The shipped organization parents 1163–1198 also store ReqCharLevel 99. They are loaded as implicit parents (1163 under 1180, for example) or are granter templates. The answer for each row above therefore rests on the combination of evidence:

- the stored gate;
- the absence of any parent, grant or tool path;
- the refund list or the missing price;
- the dated sources.

## Related rows outside this package

The same evidence covers rows the audit already marks `done` for their effects: 9, 14, 15, 16, 119, 196, 860, 861, 868, 869 and 870 are on the full-price list, and 940, 941, 943 and 945 are level-99 gated with no price. Their native passes used QA-forced levels or owned parents. A level-50 player can still load the following:

- 14, by owning 9.
- 15 and 16, by owning 7.
- Parts of the Zen Master tree, through the selectable internal children 862 and 872 if a character owns those codes. No 2009 vendor sold them.

No other route exists. Those rows are not reclassified here, because their effect evidence stands. A follow-up could mark them retired as well.

## Server behaviour and tests

There is no runtime change. `AbilityMemory.Plan` refuses any root whose stored ReqCharLevel exceeds the EXP-derived level. It admits an auto-included parent only when an admitted child requires it. 1124 is refused before any cost or cast. `RetiredAbilityAccessTests` pins the following:

- the level-99 refusal at every retail level, with every parent owned;
- no grant or prerequisite role for 13, 366, 871, 947 and 948;
- 7 loading only alongside 15;
- the full-price sell-back for 7, 13, 366 and 871;
- no price for 947 and 948.

`DisruptConnectionEligibilityTests` covers 1124.

In the audit, these rows stay `inaccessible`. A reviewed `access` check in [retired-access.json](../research/abilities/evidence/retired-access.json) closes their remaining item, so the empty remaining column is the recorded answer. 1124 moves from `missing` to `inaccessible`.

## Reproduce

```powershell
python -X utf8 research/abilities/inspect_retired_access.py --client C:/Users/russe/Developer/mxo-client/MxO
```

The script prints the level-99 reachability table, the full-price list, the vendor-open counts from `research/packet-dumps` and, with `--client`, the read-only GOB reference sweep. It writes nothing.

No native client, game session or database was used.
