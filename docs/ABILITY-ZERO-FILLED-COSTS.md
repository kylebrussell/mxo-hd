# Abilities with no stored IS cost

Some ability templates store a record that ends before the `Ability/AbilityInnerStrengthCost` field. The native GOB loader (`6231bad0`) reads only the stored bytes, and the getter (`622ffce0`) zero-fills any field past them ([ABILITY-DEBUFF-RADIUS.md](ABILITY-DEBUFF-RADIUS.md)). The stock client therefore sees a cost of 0 for these abilities. The server used to charge a flat fallback of 20 IS instead.

`AbilityCosts.Cost` now follows the native getter:

1. A retail-measured cost still wins (`AbilityCosts.Retail`).
2. Otherwise the stored `AbilityInnerStrengthCost` is used. A stored 0 is a real 0.
3. Otherwise, when the template exists but its record ends before the field, the cost is **0** (`AbilityCosts.ZeroFilled`).
4. Only an id with no template at all keeps `AbilityCosts.Default` (20).

This is the same evidence accepted for EMCP Blast 1025 in #1430. The project works from the client rather than waiting for captures. The data is also consistent with this rule: of the 47 retail-measured costs, none belongs to a template without the field, and 46 match the stored value exactly.

## Affected rows

161 audit rows have no stored cost. Most are passives, trees or disciplines that are never cast, so cost never applies to them. The rows below can be used by a player.

| Row | Ability | How it is used | IS before |
|---|---|---|---|
| 9 | Energized Attacks | toggle or style | 20 |
| 14 | Power Shot | close-combat special | 20 |
| 15 | Precise Blow | toggle or style | 20 |
| 16 | Punishing Blows | toggle or style | 20 |
| 17 | Self Defense | toggle or style | 20 |
| 44 | Download Mission Map | utility action | 20 |
| 101 | Aikido | toggle or style | 20 |
| 129 | Handguns | toggle or style | 20 |
| 132 | Karate | toggle or style | 20 |
| 133 | Kung-Fu | toggle or style | 20 |
| 142 | Open Locks | utility action | 20 |
| 147 | Rifles | toggle or style | 20 |
| 156 | Stealth Awareness | cast | 20 |
| 158 | Submachine Guns | toggle or style | 20 |
| 186 | Improved Sneak | toggled cast | 20 |
| 207 | Wooden Stake Attack | close-combat special | 20 |
| 208 | Silver Bullet Attack | close-combat special | 20 |
| 276 | Decompile Items | cast | 20 |
| 277 | Compile Items | cast | 20 |
| 297 | Cryptography | cast | 20 |
| 363 | Improved Invisibility | toggle | 20 |
| 507 | Escape And Evasion | toggled cast | 20 |
| 512 | Repair Items | cast | 20 |
| 547 | Holy Water Attack | close-combat special | 20 |
| 872 | Zen Master | toggle or style | 20 |
| 969 | Compile Items | toggled cast | 0 (crafting session) |
| 1008 | Coder Style | toggle or style | 20 |
| 1022 | Enhanced Wooden Stake Attack | close-combat special | 20 |
| 1023 | Enhanced Holy Water Attack | close-combat special | 20 |
| 1024 | Enhanced Silver Bullet Attack | close-combat special | 20 |
| 1025 | EMCP Blast | cast | 0 (since #1430) |
| 1111 | Sneak | toggled cast | 20 |
| 1112 | Spy Style | toggle or style | 20 |
| 1114 | Disguise | toggled cast | 20 |
| 1137 | Concealment Grant | toggled cast | 20 |
| 1180 | System Control | toggle or style | 20 |
| 1181 | Champion of Zion | toggle or style | 20 |
| 1182 | Retribution | toggle or style | 20 |

"IS before" is what the generic cost path charged whenever it ran. 969 Compile Items (a crafting session) and 1025 EMCP Blast were already 0. Toggles and styles are charged on activation only when that request reaches the generic cost path.

## Tests and native check

- `ZeroFilledCostTests` pins every row above at 0. It also checks that stored and retail-measured costs are unchanged, and that only an id with no template keeps the flat fallback.
- `GeminiLaneClosureTests` now expects Holy Water 547/1023 to cost 0, and `AbilityEmpBlastTests` uses the shared `ZeroFilled` check.
- The operator text for `ability-parity-starter-exile-weapon-requests`, `ability-parity-awakened-power-shot-cap` and `ability-parity-concealment-grant` now expects 0 IS.
- NativeQa mode `ability-parity-zero-filled-costs` checks two representatives at level 19 with full IS:
  - Stealth Awareness 156, cast at rest.
  - Wooden Stake Attack 207, on a landed close-combat round. Exile weapons are combat-only and are refused at rest before any cost.

  Each should show `[ABILITY-COST] … paid=0` with IS unchanged.
