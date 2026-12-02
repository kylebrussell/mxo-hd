# Impart Invisibility Team Check & Spy Stealth Script Lines

## Why

1. **Bug fix (PR #1610 native QA):** `ImpartInvisibilityAbility` (`366`) carries `Ability/CastValidTarget = 4` (group/team member) in `data/ability_catalog.json` — the same team-only selector as `RecallTeamMemberAbility` (`382`, `UtilityAbilities.cs:390-391`). Because `Stealth.Refusal` did not verify team membership, casting `366` with a hostile player (`QAEnemy`) or non-teammate selected applied `InvisibilityImpartedAbility` (`629`) to them instead of refusing with stock `80 ba` `NotGroupTarget` (`32`).
2. **Stock `81 67` script lines (`research/client-scripts/tempmods.py:1147-1181`):**
   - `ImpartInvisibilityInit` (`tempmods.py:1169-1181`) emits four stock `81 67` lines (all naming ability `629` `InvisibilityImpartedAbility`, whose `Info/InfoID` is `0xc6000061` `"Impart Invisibility"`):
     - Target in combat / interlock: `0xc6001e1a` (`ID_CLIENT_ABILITY_FAIL_TARGET_IN_INTERLOCK`: `"%1z can not be used on %3s while they are in interlock."`, `flag=1`, `[0]`) + silent `80 ba` (`10`), replacing synthetic `BROADCAST` `"Your target is in combat."`.
     - Target already invisible (`1116`/`629`): `0xc60020c1` (`ID_CLIENT_ABILITY_IMPART_INVISIBILITY_STACK_CASTER`: `"%3s is already invisible."`, `flag=1`, `[0]`) + silent `80 ba` (`10`), replacing synthetic `BROADCAST` `"Your target is already invisible."`.
     - Success: `0xc60001a8` (`ID_CLIENT_ABILITY_IMPART_INVISIBILITY_CASTER`: `"You turn %3s invisible!"`, `flag=1`, `[0]`) to the caster and `0xc60002bd` (`ID_CLIENT_ABILITY_IMPART_INVISIBILITY_TARGET`: `"%2s's %1z turns you invisible!"`, `flag=0`, `[0]`) to the recipient.
   - `SmokeBombInit` (`tempmods.py:1150`) and `VanishInit` (`tempmods.py:1162`) emit `0xc60027fc` (`ID_CLIENT_ABILITY_SMOKE_BOMB_MISSING_ITEM`: `"You need an Invisibility Belt for %1z to trigger your invisibility."`, `flag=1`, ability `364` / `368`, `[0]`) when the caster does not carry an Invisibility Belt (`GOID 460`), replacing the synthetic `BROADCAST` strings in `Stealth.ScheduleVanish` and `SpyGroundBombs.ScheduleSmokeBombVanish`.

## Behavior

| Case | Wire response | Stock client text |
|---|---|---|
| `366` on self (`viewId=2`) | `81 67 0xc6001e19` (`ability=0`, `[0]`) + `80 ba` `10` (`NoClientMessage`) | `You may not use Impart Invisibility on yourself.` |
| `366` on hostile / non-teammate player | `80 ba` `32` (`NotGroupTarget`), no `BROADCAST` | `Target is not a group member.` |
| `366` on NPC / null / dead teammate | `80 ba` `24` (`InvalidTarget`), no `BROADCAST` | `Invalid Target.` |
| `366` out of range (`> 8 m`) / no sight | `80 ba` `34` / `35`, no `BROADCAST` | Stock range / line-of-sight refusal |
| `366` on teammate in combat | `81 67 0xc6001e1a` (`ability=629`, `[0]`) + `80 ba` `10`, no `BROADCAST` | `Impart Invisibility can not be used on <target> while they are in interlock.` |
| `366` on already-invisible teammate | `81 67 0xc60020c1` (`ability=629`, `[0]`) + `80 ba` `10`, no `BROADCAST` | `<target> is already invisible.` |
| `366` lands on teamed ally | Caster `81 67 0xc60001a8` (`ability=629`, `flag=1`, `[0]`); target `81 67 0xc60002bd` (`ability=629`, `flag=0`, `[0]`) | `You turn <target> invisible!` / `<caster>'s Impart Invisibility turns you invisible!` |
| `364` Smoke Bomb / `368` Vanish without Belt (`GOID 460`) | `81 67 0xc60027fc` (`ability=364`/`368`, `flag=1`, `[0]`), no `BROADCAST` | `You need an Invisibility Belt for Smoke Bomb/Vanish to trigger your invisibility.` |
