# Spy Stealth & Disguise `81 67` Combat-Log Lines

`hds/world/Structures/Stealth.cs` previously applied Disguise (`1114`), Invisibility (`1116`), Sneak (`1111`), and Master Shadow (`1118`) without emitting their stock `81 67` activation lines, emitted synthetic `"BROADCAST"` server text for near-enemy Disguise/Invisibility and self-targeted Impart Invisibility (`366`) refusals, and ended Sneak on detection silently.

## Evidence (Retail Captures & Shipped 7.6005 Scripts)

| Case | String ID | Stock Text (`stringtable_client.sta`) | Wire Shape (`81 67`, `type = 0x08`) | Source Proof |
| --- | --- | --- | --- | --- |
| Disguise (`1114`) activate | `0x7c000016` | `You assume a disguise!` | `flag=1`, `ability=1114`, `caster=self`, `target=self`, `[0]` | **7 retail captures** (`actions_combat_marketplace_abilitychangecoder:19320`, `Vector_abilityloadoutchange:71752/76701/76901/82189`, `ProxyM2_m2_packets:449317/533083`); `ability/spy/misc.py:268` (`DisguiseGrant_DirectObject`) |
| Invisibility (`1116`) activate | `0xc6000056` | `You become invisible!` | `flag=1`, `ability=1116`, `caster=self`, `target=self`, `[0]` | `ability/spy/misc.py:319` (`InvisibilityGrant_DirectObject`) |
| Sneak (`1111`) activate | `0x7c00000a` | `You begin to sneak.` | `flag=1`, `ability=1111`, `caster=self`, `target=self`, `[stealthLevel, 0]` | `data/ability_catalog.json` `1111` `StatModifier/ActivationStringOnSelf` (`WhenEnabled == 2`) |
| Master Shadow (`1118`) activate | `0x7c000020` | `Your form fades into a shadow...` | `flag=1`, `ability=1118`, `caster=self`, `target=self`, `[25, 0]` | `data/ability_catalog.json` `1118` `StatModifier/ActivationStringOnSelf` (`WhenEnabled == 2`) |
| Disguise (`1114`) near enemy | `0x7a00014a` | `You cannot assume a disguise while enemies are watching you.` | `flag=1`, `ability=0`, `caster=self`, `target=watcher`, `[0]` + silent `80 ba` (`10`) | `ability/spy/misc.py:294` (`DisguiseGrant_Test`) |
| Invisibility (`1116`) near enemy | `0x5e0000b0` | `You can not become Invisible near enemies.` | `flag=1`, `ability=0`, `caster=self`, `target=watcher`, `[0]` + silent `80 ba` (`10`) | `ability/spy/misc.py:356` (`InvisibilityGrant_Test`) |
| Impart Invisibility (`366`) on self | `0xc6001e19` | `You may not use Impart Invisibility on yourself.` | `flag=1`, `ability=0`, `caster=self`, `target=""`, `[0]` + silent `80 ba` (`10`) | `ability/spy/misc.py:367-369` (`ImpartInvisibility_Test`) |
| Sneak caught (to detector) | `0x7a00012e` | `You have caught %3s sneaking!` | `flag=1`, `ability=0`, `caster=detector`, `target=sneaker`, `[0]` | `ability/utility.py:436` (`SneakTest`) |
| Sneak caught (to sneaker) | `0x5e00005f` | `You have been detected by %2s!` | `flag=0`, `ability=0`, `caster=detector`, `target=sneaker`, `[0]` | `ability/utility.py:437` (`SneakTest`) |

### Retail Wire Example (`0x7c000016`)

`ProxyM2_m2_packets.log.txt:533083` (`Warboy`, `flag = 1`, `type = 0x08`, `values = [0]`):

```text
81 67 17 00 20 00 16 00 00 7c 01 ec 03 00 00 00 00 00 00 29 00 00 08
07 00 57 61 72 62 6f 79 00
07 00 57 61 72 62 6f 79 00
01 00 00 00 00 00
```

## Boundaries Preserved

- **Client-local `Ability/StringInit` / `Ability/StringTerm`:** Escape and Evasion (`507`) and Concealment (`1137`) use `Ability/StringInit = 0x7c00000a` rather than a `WhenEnabled == 2` modifier activation string, and `InvisibilityImparted_DirectObject` (`629`) sends no `81 67` activation line (`misc.py:378-387`), so none are added for them.
- **No synthetic `"BROADCAST"` duplicates:** Script-supplied refusal lines (`0x7a00014a`, `0x5e0000b0`, `0xc6001e19`) pair with silent `80 ba` (`AbilityRefusals.NoClientMessage = 10`) and omit the old synthetic server broadcast text.
- **Existing `Stealth.Refusal` return values preserved** for unit-test compatibility; the new overload returns `out byte[] abilityMessage` for `AbilityHandler` and late-landing `Stealth.Land` checks.

## Native fixture: which disguise tool

The PR1610 native pass never saw a Disguise request: the stock client sent no `80 b9` for the seeded `Disguise_Tool` (GO 615) from the hotbar or Actions > Tools. That is a fixture choice, not a server omission. Each tool's `AbilityPrerequisite/ReqAbilityID` (`data/ability_tools.json`) names the ability it activates: GO 615 names `DisguiseAbility` (120, the loadable parent), while `Disguise_Tool_SWAT` (GO 1268, "Disguise Mask", level 20) and GO 7925-7939 name `DisguiseGrantAbility` (1114). The client only offers a tool for the ability it names, as PR435 found ("Disguise needs Error in order to be performed." with 615; PASS with 1268). `ability-stealth-lines` now seeds GO 1268, and QAEnemy re-casts Stealth Countermeasures (293: 30 s, 15 s reuse) every 20 s for the whole session so the detection step stays live.
