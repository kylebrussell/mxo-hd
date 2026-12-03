# Awakened combat actives

## Energized Attacks and Precise Blow

GOB 9 and 15 have a while-enabled modifier with a one-second UpdateFuncInterval. The shipped callbacks select Energized or Precise tactics at initialization and reset the mode on termination. Their update scripts call PlayFX only in combat, with 0x2800070c for Energized Attacks and 0x280006ff for Precise Blow. The existing combat consumers apply complementary damage and attack-roll changes.

The toggles reject concurrent use before charging the cast, as the shipped `PreciseBlow_Test` / `EnergizedAttacks_Test` (`ability/general.py:165-186`) do. Each test failure sends the caster one `81 67`: `0xc6001a9b` `ID_CLIENT_ABILITY_PRECISE_BLOW_FAIL` "You may not use this ability when Energized Attacks is running." for a refused Precise Blow, and `0xc6001a9f` `ID_CLIENT_ABILITY_ENERGIZED_ATTACKS_FAIL` "You may not use this ability when Precise Blow is running." for a refused Energized Attacks. Both name `EnergizedAttacksAbility` (9), as the script does, with `[0]`. The action refusal that follows uses the silent reason 10 (`80 ba <ability> 6b 0a 00 ...`), so the script's line is the only visible one; the earlier reason 0x066b made the stock client print its own "You cannot activate ... while using this tactic." instead. Recurring effects use the active toggle's exact identity and world, life and transport generations. They stop on removal or lifecycle changes.

Run NativeQa mode `ability-parity-awakened-tactical-toggles`. Enter Self Defense interlock against Melee Dummy, enable one tactic from Actions, and retain the on record and recurring effect. Try the other tactic, capture client refusal or outgoing request and reply, then disable the first and verify the pulse stops. Repeat in reverse order. The self and observer effect records are verified in the disposable replay. Stock confirmed both on/off sequences, continued FX after a refusal and one tactic line per cross-toggle attempt (with reason 6; the script-line version needs a new native pass). Stock button availability at rest remains unmeasured.

## Power Shot

GOB 14 has two instant ValueFunction 4 modifiers, each with a range of 10–100 and scale 1. The caster's Current Inner Strength modifier has WhenEnabled 1 and STA 0xc40001af says it boosts the caster's Inner Strength. The target health modifier has WhenEnabled 2 and DamageType 0. The catalog also supplies a 16 m selection range, a 60-second recast and a success interlock move flag.

In retail client 7.6005, modifier evaluator 62517ff0 dispatches function 4 to 625180c5. The branch calculates a level-dependent center and calls the Gaussian sampler 6279f470 with bounds derived from the stored range. The constructor at 62818ff0 registers ability_max_avg_value_skew at binary32 0.8, and 62819050 registers ability_stddevs_per_range at 6. The modifier path at 62521419 uses the same globals. Exact server input levels and distinct landed damage, capped IS restoration and admission still need executable proof.

## Stock retest of the tactical conflict

The shipped conflict callbacks name the active tactic using 0xc6001a9f for a refused Energized Attacks and 0xc6001a9b for a refused Precise Blow. Stock QA on 1580f0d7 observed two yellow lines per attempt. Capture b8a419336ce8 at lines 4280 and 7267 shows an 80 ba with reason 0x066b followed by the corresponding 81 67. The first visible line was “You cannot activate [ability] while using this tactic.” The second came from the directional STA. A single 80 ba keeps the action refusal and the first line.

The November 19, 2026 18:10 ET stock QA handoff records a PASS on [PR387 at 3d2fe3fd](https://github.com/kylebrussell/mxo-hd/pull/387). The operator saw one yellow line per attempt, naming the tactic they tried to activate. The packet capture b92deabd9797 independently records two denials per direction at lines 2755, 3522, 4960 and 5683. Each caster reply contains one 80 ba with reason 066b. The capture has zero directional 81 67 refusals and the denial packets carry zero supplemental 2e c7 chat records. The active tactic's FX continues after each denial and ceases after each off record at lines 3129, 3883, 5286 and 5824.

The earlier PR383 capture 58353c2f063b measured the recurring own-view FX during each enabled window.

| Toggle | On | First FX | Last FX | Off | Unique own-view pulses |
|---|---|---|---|---|---|
| Energized Attacks | 15:43:15 | 15:43:16 | 15:43:28 | 15:43:29 | 13 |
| Precise Blow | 15:43:38 | 15:43:39 | 15:43:52 | 15:43:52 | 13 |

These are packet-header times with one-second precision. Energized gaps are all one logged second. Precise has one two-second logged gap from 15:43:49 to 15:43:51 and all other gaps are one. The last Precise pulse precedes the off packet in file order. The repeated effect bytes also appear on observer views and do not represent extra pulses.

## Hyper-Strength access

The shipped definition for Hyper-Strength 13 requires character level 99 for a selected load, above the level-50 cap. The prerequisite graph has no ability that lists 13 as a parent, and the catalog has no ability grant to its GOID. This differs from Energized Attacks 9, which Power Shot can include as an owned prerequisite. The server's ordinary load qualification applies the selected-root character level check. [Shipped catalog](../data/ability_catalog.json), [prerequisite graph](../research/abilities/ability-load-prerequisites.json), [load qualification](../hds/world/Structures/AbilityLoadQualification.cs).

The PR384 disposable explicitly seeded 13 for its callback proof. It verified the three-second effect, five-second drain and switch-off. The ordinary level-50 path cannot use that fixture seed. The audit records this as an access limit and retains the implemented behavior evidence. [PR384](https://github.com/kylebrussell/mxo-hd/pull/384).
