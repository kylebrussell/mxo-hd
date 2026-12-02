# Heal combat-log lines (`81 67`)

Direct player heals and heal-over-time ticks were silent in chat: `AbilitySupport.Land` and `TimedEffects` updated Health without sending the stock `81 67` combat-log record.

## Retail and script evidence

`research/packet-dumps` holds 29 retail `81 67` heal lines across 11 capture files. All 29 use the same type-`07` game-object layout as `AbilityMessages.Damage`: `ability = 0x1000`, `abilityObject = 0x80000000 | (canonicalId << 10)` (or an item GOID for item procs), `type = 0x07`, and two `i32` values `[amount, 0]`.

| Who | String ID (`stringtable_client.sta`) | Flag | Text | Retail captures |
|---|---|---|---|---|
| Self-heal | `0x7c00000c` | `0x01` | `Your %1z has restored %4I health to yourself.` | 23 (Repair RSI 1.0 `77`, Patcher `55`, Group Repairs 3.0 `371`, Group Repairs 4.0 `372`, Mobius Code `967`, plus 15 item-proc `42901` lines) |
| Target healed by another | `0x7c00001d` | `0x00` | `%2s restores you for %4I health!` | 6 (SteveB Restore Group 1.0 `56` and Group Repairs 1.0 `50` on `entilsar`; Warboy Group Repairs 1.0 `50` and 3.0 `371` on `RajkoHaxor`) |
| Caster healing another | `0x7c00001c` | `0x01` | `You restore %4I health to %3s!` | Paired immediately before `0x7c00001d` in `stringtable_client.sta` (no archived capture shows the capturing player directly healing a second player; same type-`07` `[amount, 0]` layout) |

Examples from the captures:

- **Repair RSI 1.0 (`77`) on self at full health** (`abilities_cast_repairRSI1.0_tomyself.log.txt`):
  `81 67 17 00 27 00 0c 00 00 7c 01 00 10 00 00 00 34 01 80 37 00 00 07 0e 00 AfterWhoruNeo\0 0e 00 AfterWhoruNeo\0 02 00 4a 00 00 00 00 00 00 00`
  The own-view health attribute did not change in this capture, confirming `%4I` carries the computed heal amount (74) even at full health.
- **Mobius Code (`967`) on self** (`mxopackets1_crashover2k_afterwhoruneo_old_world_packets_second_pc_abilities_mobiuscode.log.txt`):
  `81 67 17 00 27 00 0c 00 00 7c 01 00 10 00 00 00 1c 0f 80 37 00 00 07 0e 00 AfterWhoruNeo\0 0e 00 AfterWhoruNeo\0 02 00 04 01 00 00 00 00 00 00`
- **Restore Group 1.0 (`56`) from another player** (`mxopackets1_entilsar_enti_lastday2.log.txt`):
  `81 67 17 00 20 00 1d 00 00 7c 00 00 10 00 00 00 e0 00 80 2b 00 00 07 07 00 SteveB\0 09 00 entilsar\0 02 00 fc 00 00 00 00 00 00 00`
- **Group Repairs 3.0 (`371`) from another player** (`mxopackets2_RajkoPacketsNearTheEnd_PacketsAgentsAndIntPortingSyncHardline.log.txt`):
  `81 67 17 00 20 00 1d 00 00 7c 00 00 10 00 00 00 cc 05 80 2d 00 00 07 07 00 Warboy\0 0b 00 RajkoHaxor\0 02 00 24 01 00 00 00 00 00 00`

For heal-over-time ticks, `research/client-scripts/tempmods.py` (`HOT`, lines 983–991) calls `subject.AbilityInv.dealAbilityDamage(tempMod.Source, boost, tempMod.ParentAbility, NeutralHeal, tempMod.IsAbility)`—the same `NeutralHeal` path used by Mobius Code (`tempmods.py`, line 1999)—and only when `health < max_health`.

None of `0x7c00000c`, `0x7c00001c`, or `0x7c00001d` appears in `client.dll` code, so the native server sent all three.

## Server behavior

- `AbilityMessages.Heal(stringId, toCaster, ability, caster, target, amount)` builds the type-`07` `81 67` record using `AbilityCatalog.Canonical(ability)` and values `[amount, 0]`.
- `AbilityMessages.TellHeal(caster, target, ability, amount, casterName)` sends:
  - `0x7c00000c` (`flag = 1`) to the target on self-heals;
  - `0x7c00001c` (`flag = 1`) to the caster (flushing the caster) and `0x7c00001d` (`flag = 0`) to the target when healing another player.
- `AbilitySupport.Land` calls `TellHeal` for every direct player heal with `amount > 0` (including full-health self/group heals).
- `TimedEffects` (`TempMods.Proc.Hot`) calls `TellHeal` and flushes the target whenever a HOT tick actually restores health (`heal > 0`, matching `tempmods.py:983`).

Not changed (no retail/script evidence for `dealAbilityDamage(..., NeutralHeal)`):

- `GenericConstHealthRegenEvent` term heals (`Personal Firewall`), whose shipped script calls `Interlock.giveHealth` instead of `dealAbilityDamage`;
- consumable Health Pills (`InventoryHandler`), which have no retail capture confirming whether `abilityObject` carries the item GOID or the triggered ability GOID.

## QA

- **Unit tests (`AbilityHealLineTests`):** byte-for-byte matches against the four retail captures above (`77`, `967`, `56`, `371`), `0x7c00001c` layout, self-heal at full HP, other-player direct heal, group heal (`371`), HOT wounded/full-HP ticks, and the read-only `ability-heal-lines` NativeQa plan.
- **Headless scenario (`ability-heal-lines`):** verifies `0x7c00000c` on a full-HP Repair RSI 1.0 self-cast, `0x7c00001c`/`0x7c00001d` on a Repair RSI 1.0 cast on a wounded ally, `0x7c00001c`/`0x7c00001d` on Emergency Repairs 1.0 HOT ticks on the wounded ally, and silence on a full-HP Emergency Repairs 1.0 HOT.
- **NativeQa mode (`ability-heal-lines`):** CSR110 at level 50 (500/500 HP, hotbar slot 1 Repair RSI 1.0, slot 2 Emergency Repairs 1.0) beside wounded `QAFriend` (100/1000 HP, natural regen held via `MXO_DESPERATION_QA_HOLD_HEALTH=1` and `?health 100` after helper login).
  1. Use Repair RSI 1.0 (slot 1) on yourself: combat log reads `"Your Repair RSI 1.0 has restored 9 health to yourself."` and PacketLog shows `81 67 ... 0c 00 00 7c 01 00 10 00 00 00 34 01 80 ... 07 ... 09 00 00 00 00 00 00 00`.
  2. Target `QAFriend` and use Repair RSI 1.0 (slot 1): combat log reads `"You restore 9 health to QAFriend!"` and PacketLog shows `81 67 ... 1c 00 00 7c 01 00 10 00 00 00 34 01 80 ... 07 ... 09 00 00 00 00 00 00 00`.
  3. Keep `QAFriend` targeted and use Emergency Repairs 1.0 (slot 2): every 2.5 s tick (5 ticks) reads `"You restore 2 health to QAFriend!"` and PacketLog shows `81 67 ... 1c 00 00 7c 01 00 10 00 00 00 a4 02 80 ... 07 ... 02 00 00 00 00 00 00 00`.
  4. Send helper request `{"actor":"QAFriend","action":"cast","target":"CSR_Tester","ability":77}`: combat log reads `"QAFriend restores you for 9 health!"` and PacketLog shows `81 67 ... 1d 00 00 7c 00 00 10 00 00 00 34 01 80 ... 07 ... 09 00 00 00 00 00 00 00`.
