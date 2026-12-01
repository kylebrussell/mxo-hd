# Sniper Shot 505: what the sources settle

## Executed and tested

The executed behaviour, all covered by tests:

- 60 IS, a 6 s cast and 45 s reuse.
- A selected hostile within 30 m, with Rifles required. Rifles is switched to when loaded; otherwise the cast is refused.
- A stored fixed Ballistic base of 47, with caster influence and typed resistance applied.
- An independent 50% landed marker lasting 0.01 s, then a 4 s Stun and a separate 4 s immunity.

| Behaviour | Test |
|---|---|
| Base, cost, reuse, range, cast | `SniperParityTests.SniperAndDeadlyShotsUseTheirFixedBallisticBasesAndStoredCastTerms` |
| Stun chance, delay and immunity | `SniperParityTests.ConcealedAndSniperShotsUseTheirOwnDelayedStunProbabilities`, `TimedEffectsTests` stun-stack order |
| Rifles auto-switch or refusal | `CombatStyleTests.SniperShotSwitchesToLoadedRiflesAndRefusesWithoutThem` |
| Stock measurements: 52 neutral, 47 under +20 Ballistic, 57/57/54 at rank 50 | `AbilityRefusalFeedbackTests` (52/47) and the native runs credited in the audit evidence |
| The archived hit's absorbed share | `SniperParityTests.ArchivedSniperAndImmobilizingHitsAbsorbOnTheShippedCurve` |

## The archived retail hit

The July 2009 retail capture `mxopackets1_crashover2k_afterwhoruneo_proxy_003_login_session.log.txt` (packet near line 20163, 07/29/09) records a player hitting AfterWhoruNeo with 505 in PvP: 1660 landed, 182 absorbed. Four seconds later, Immobilizing Shot 254 lands 428 with 46 absorbed. Both absorbed shares, 182 of 1842 and 46 of 474, match the shipped `GetDamageReductionValue` at level 50 against level 50 with toughness 123. Both round down.

The magnitude before mitigation is not recoverable. Stock 7.6005 shows our stored-base hit of about 55. Retail's 1842 is around thirty times larger, and the 2005 guide lists 600. The shipped `combat_calculations.GetFullAbilityDamage` adds a damage bonus and an influence-scaled weapon damage, then applies the tactic factor. That helper is reached only through `client.dll`'s marshalling wrapper (`6258d910`), which nothing in the client calls, so the unshipped server supplied its inputs.

The two archived hits do not fit a shared base-plus-weapon model with a non-negative common term under any of the nine tactic pairs. One sample does not identify the caster's weapon, bonus, influence and tactic. The server's absolute scale therefore stays a server choice, and the audit's `source-parity` item names this server-only gap.
