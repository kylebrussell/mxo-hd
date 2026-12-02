# Stock `80 ba` Single-Cause Ability Refusals & Master Shadow Drain Line

Several single-cause ability refusal branches in `AbilityHandler` still emitted `AbilityRefusals.LegacyAmbiguous` (`6`, `"You cannot activate %o while using this tactic."`) paired with synthetic `"BROADCAST"` server chat instead of the stock `client.dll` (`0x621e5280`) `80 ba` ErrorID, and `Stealth.Drain` dropped Master Shadow (`1118`) on Inner Strength shortfall without the stock `0xc60020b4` deactivation line.

## Evidence (`client.dll` `0x621e5280`, Retail Captures & Shipped Scripts)

| Case | Wire Packet | Stock Text (`stringtable_client.sta`) | Source Proof |
| --- | --- | --- | --- |
| Powerless ability attempt (`AbilityHandler`) | `80 ba <u32 ability> 6b 04 00 00 00 ...` (`ErrorID = 4`) | `ID_ABILITY_DISABLED` — `This ability has been disabled due to virus.` | `client.dll` `0x621e5329`; retail `ProxyM2_m2_packets.log.txt:77137` (`80 ba 05 01 00 00 6b 04 00 00 00 00 00 00 00 00 00 00 00`) |
| Friendly heal/buff on hostile player (`AbilitySupport`) | `80 ba <u32 ability> 6b 1c 00 00 00 ...` (`ErrorID = 28`) | `ID_ABILITY_NOT_FRIENDLY_TARGET` — `Target is not a friend.` | `client.dll` `0x621e55fc` |
| Resurrection on living / non-friendly / non-player (`AbilityResurrection`) | `80 ba <u32 ability> 6b 1d 00 00 00 ...` (`ErrorID = 29`) | `ID_ABILITY_NOT_DEAD_FRIENDLY_TARGET` — `Target is not a dead friend.` | `client.dll` `0x621e5607` |
| Friendly heal/buff or resurrection out of range | `80 ba <u32 ability> 6b 22 00 00 00 ...` (`ErrorID = 34`) | `ID_TARGET_NOT_IN_RANGE` — `Target is not in range of this ability.` | `client.dll` `0x621e5649` |
| Friendly heal/buff on NPC / dead / missing target | `80 ba <u32 ability> 6b 18 00 00 00 ...` (`ErrorID = 24`) | `ID_TARGET_NOT_VALID` — `Target is not valid.` | `client.dll` `0x621e563e` |
| Master Shadow (`1118`) upkeep IS shortfall (`Stealth.Drain`) | `81 67 ... b4 20 00 c6 01 5e 04 00 00 ... 08 ... [shortfall]` | `Your %1z has been deactivated.  You needed %4I more Inner Strength to maintain it.` | `tempmods.py:995` (`ISDrainWithAbilityDeactivation`); 3 retail `0xc60020b4` captures (matches `AbilityAuras.DrainDeactivated`) |

## Boundaries Preserved

- **No admission-rule changes:** `ControlActions.CanUseAbilities`, `AbilitySupport.Targets`, and `AbilityResurrection.CanTarget` predicates are untouched; only the `80 ba` `ErrorID` and removal of synthetic `"BROADCAST"` text change.
- **No generic busy/control/unloaded guesses:** Per `docs/ABILITY-REFUSAL-FEEDBACK.md`, aggregate busy/stun/confused/unloaded-style callers keep their existing codes untouched; `guardianSupport` (`46`/`68`/`173`/`319`) keeps `InvalidTarget` (`24`) unchanged.
- **Powerless isolation:** Dead, stunned, and pacified states return earlier in `AbilityHandler.ProcessAbility`, so the `!ControlActions.CanUseAbilities` branch uniquely proves `PowerlessAbility`.
