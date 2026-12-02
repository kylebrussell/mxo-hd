# Out-of-Combat Class Upgrades (`AbilityOutOfCombat`, `0xc6002776`)

## Problem

All 46 class upgrade toggles (`Ability/TestFunction == 5`, `StackingType == 37`, e.g. `1060` Operative Upgrade, `1061` Soldier Upgrade, `1064` Kung Fu Grand Master Upgrade, `1084` Ballista Upgrade, `1087` Howitzer Upgrade) could previously be activated freely while in combat (`ST_COMBAT_EFFECT` / `PvpFlag.InCombatBit`).

## Retail & Script Evidence

- `research/client-scripts/generic_free_attacks.py:190-196` defines `AbilityOutOfCombat`:
  ```python
  def AbilityOutOfCombat(sentence):
      if sentence.subject.AbilityInv.ConditionStateFlags & constants.combat.ST_COMBAT_EFFECT:
          sentence.result = DEFLECTED
          Utility.SendAbilityOutputToCaster(StringTable.ID_ABILITY_NONCOMBAT_ABILITY, sentence.verbID, sentence.subject.locator, sentence.directObject.locator, (0, 0, 0, 0))
      else:
          sentence.result = SUCCESS
  ```
- `data/ability_catalog.json` assigns `Ability/TestFunction = 5` to **46 abilities** — exclusively the `StackingType = 37` class upgrades (`604`, `613`, `1060`–`1136`).
- **6 archived retail packets** across 5 captures prove the exact wire behavior (IS spent, 30.0 s reuse timer `80 bd` started, followed by `81 67` `0xc6002776` `flag = 1`, `type = 0x08`, `values = [0, 0, 0, 0]`, and no `80 bc` buff applied):
  - **Kung Fu Grand Master (`1064` / `0x0428`)**: `PacketsZombiesPortingEtc:7699` & `PacketsAgentsAndIntPortingSyncHardline:46159` (`80 bd 01 28 04 04 00 00 f0 41 01` + `81 67 ... 76 27 00 c6 01 28 04 00 00 ... 04 00 00*16`).
  - **Ballista (`1084` / `0x043c`)**: `proxy_026:75278`, `proxy_026:79911`, and `008_some_pvp:36431` (`80 bd 01 3c 04 04 00 00 f0 41 01` + `81 67 ... 76 27 00 c6 01 3c 04 00 00 ... 04 00 00*16`).
  - **Howitzer (`1087` / `0x043f`)**: `Vector:9496` (`80 bd 01 3f 04 04 00 00 f0 41 01` + `81 67 ... 76 27 00 c6 01 3f 04 00 00 ... 04 00 00*16`).
- Switching an already-active class upgrade **off** (`switchOff == true`) still succeeds in combat without triggering `AbilityOutOfCombat`.

## Implementation

- `AbilityMessages.NonCombatAbility = 0xc6002776` and `AbilityMessages.NonCombatDeflected(ability, caster)` (`type = 0x08`, `flag = 1`, `[0, 0, 0, 0]`).
- `AbilityBuffs.RequiresOutOfCombat(id)` (`Ability/TestFunction == 5`) and `AbilityBuffs.AffectedByCombatState(client)` (`PvpFlag.InCombatBit` or active combat/interlock).
- `AbilityHandler`: on cast completion (when `!switchOff`), if `RequiresOutOfCombat(AbilityID) && AffectedByCombatState(client)`, start reuse (`80 bd`), emit `NonCombatDeflected` (`81 67 0xc6002776`), flush, and return without applying or replacing any buff.

## Native QA (`ability-out-of-combat-buffs`)

Read-only mode (`DevCommands: false`): CSR110 at level 50 beside peaceful sparring NPC `Martial Near` (`MXO_AGGRO=0`, `MXO_MOB_WANDER=0`), loaded with Operative (`143` -> `1060`), Soldier (`154` -> `1061`), and Hyper-Speed (`12`). Hotbar: `1=Operative Upgrade (1060), 2=Soldier Upgrade (1061), 3=Hyper-Speed (12)`.

1. Out of combat, press **Operative Upgrade** (slot 1): activates normally (`80 bc` added).
2. Target `Martial Near` and initiate Close Combat (enter combat state, `ConditionStateFlags` bit `0x00100000`).
3. While in combat, press **Soldier Upgrade** (slot 2): expect 20 IS deducted, 30 s reuse (`80 bd 01 25 04 04 00 00 f0 41 01`), combat log **`"Soldier Upgrade may not be used while you are affected by the combat state."`** (`81 67 ... 76 27 00 c6 01 25 04 00 00 ... 04 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00`), **Operative Upgrade** stays active, and **Soldier Upgrade** is NOT added.
4. Still in combat, press **Operative Upgrade** (slot 1) to toggle it OFF (removes cleanly, no `0xc6002776`) and press **Hyper-Speed** (slot 3) (activates normally in combat, `0x7c0000e6`).
5. Exit combat, wait for **Soldier Upgrade** 30 s reuse, and press **Soldier Upgrade** (slot 2): activates normally out of combat.
