# Hostile Stat-Modifier Debuff Combat-Log Lines (`81 67`)

## Problem

Hostile stat-modifier debuffs had three combat-log (`81 67`) gaps:

1. **Missing lines on `TempMods.Retail` entries**: `TempMods.TryGet` constructed the returned `TempMods.Effect` without copying `CasterLine`/`TargetLine` from the catalog source (`AbilityHostile.Catalog`), so every non-virus debuff in `TempMods.Retail` — including **Neuro-Dart (`141`)**, **Deadly Throw (`279`)**, **Tomo Nage (`412`)**, and NPC **Crippling Shot (`450`)** / **Pistol Execution (`502`)** — emitted zero stat-modifier `81 67` lines.
2. **Hardcoded `[0, 0]` value**: `AbilityHostile.TellCaster`, `MobEffects.Applied`, and `PlayerEffects.Applied` passed `0, 0` (except a one-off `CripplingShot` check on `PlayerEffects`) instead of `[m.Value, 0]`, causing `%4i`/`%4I` lines such as **Head Butt (`197`)**, **Guard Breaker (`138`)**, **Overhand Smash (`145`)**, **Maki Otoshi (`274`)**, **Tomo Nage (`412`)**, and **Pistol Execution (`502`)** to display `by 0!` instead of the signed modifier delta.
3. **Single ability-level string & duplicate state lines**: `AbilityHostile.Catalog` collapsed all modifiers' `ActivationStringSubject`/`ActivationStringTarget` into a single `Effect`-level pair, which:
   - Dropped secondary modifier lines on multi-modifier debuffs (**Pistol Execution `502`** `StatModifier 2` `0xc6002846`/`0xc6002847`, **Tomo Nage `412`** `StatModifier 3` `0xc6002851`/`0xc6002853` & `StatModifier 4` `0xc6002855`/`0xc6002856`), and emitted the wrong line when only a secondary proc landed.
   - Copied state-component strings (e.g. Enrage, Pacify, Root, Blind) from `TargetAttribute == 0` modifiers onto `Effect.TargetLine`/`Effect.CasterLine`, causing mixed state+stat debuffs (**Freeze System/Area**, **Code Freeze 2**, **Blinding Throw**, **Crippling Throw**) to emit duplicate state lines.

## Retail Evidence

All 23 archived hostile stat-modifier `81 67` packets across `research/packet-dumps` follow one exact rule: `type = 0x08`, `ability = canonicalId`, `abilityObject = 0`, `flag = 1` (caster) / `0` (target), and `values = [signedModValue, 0]`, emitted per landed modifier in `added` order:

| Ability | String ID | Text | Retail Capture | Hex / Values |
|---|---|---|---|---|
| **Crippling Shot (`450`)** | `0x7c000198` (15x) | `"%2s's %1z has slowed your movement speed!"` | `trinity_session:3723`, `Vector26:25385`, `proxy_026:75278` | `[-112, 0]`, `[-81, 0]`, `[-75, 0]`, `[-124, 0]` (matches `80 bc` stat 115) |
| **Neuro-Dart (`141`)** / **Deadly Throw (`279`)** | `0x7a000039` (2x) | `"%2s has forced you to slow down!"` | `Vector28:33986` (`OooRoyooO` -> `AfterWhoruNeo`) | `[-57, 0]` (matches `80 bc` stat 115 `c7 ff ff ff`) |
| **Head Butt (`197`)** | `0xc6002846` (1x) | `"Your %1z modifies %3s's melee accuracy by %4i!"` | `Recursion_Char:48641` (`toystory` -> `Watchman`) | `flag = 1`, `[-11, 0]` (`f5 ff ff ff 00 00 00 00`) |
| **Pistol Execution (`502`)** | `0xc6002847` (2x) | `"%2s's %1z modifies your melee accuracy by %4i!"` | `proxy_020:140406` (`DrSmith` -> `AfterWhoruNeo`, stat 522 only) | `flag = 0`, `[-34, 0]` (`de ff ff ff 00 00 00 00`) |
| **Pistol Execution (`502`)** | `0xc6002849` (2x) | `"%2s's %1z modifies your ballistic defense by %4i!"` | `PacketsZombiesPortingEtc:9947` (`Special Agent` -> `RajkoHaxor`, stat 1010 only) | `flag = 0`, `[-44, 0]` (`d4 ff ff ff 00 00 00 00`) |
| **Tomo Nage (`412`)** | `0xc6002856` (1x) + `0xc60013d0` | `"%2s's %1z modifies your Melee Resistance by %4I!"` then `"%2s's %1z enrages you!"` | `008_some_pvp:38423` (`TheBruceter` -> `AfterWhoruNeo`) | `[-140, 0]` (`74 ff ff ff`) then Enrage `[0, 0]`, in `added` order |

## Implementation

- `TempMods.Mod` and `TimedEffects.Active` carry per-modifier `CasterLine` and `TargetLine`.
- `AbilityHostile.ModOf` reads each modifier's `ActivationStringSubject` / `ActivationStringTarget` (filtering blank placeholder `0x01000003`); `AbilityHostile.Catalog` zeroes them when `effect.Virus` is true so virus abilities keep their single ability-level `InfectsCaster`/`InfectsTarget` line.
- `TempMods.TryGet` copies `CasterLine`/`TargetLine` from the matching catalog modifier onto each merged `TempMods.Retail` modifier (and onto the effect).
- `TimedEffects.Instantiate` copies `CasterLine`/`TargetLine` to `TimedEffects.Active`.
- `PlayerEffects.Applied`, `MobEffects.Applied`, and `AbilityHostile.TellCaster` emit each landed non-virus modifier's own `TargetLine`/`CasterLine` with `[m.Value, 0]` in `added` order (while control states use `TargetStateLine`/`CasterStateLine`/`RootWithBreakChance` once, and non-control `Proc.State` records such as `BufferOverflow1/2` fall back to `m.TargetLine`/`m.CasterLine`).

## Native QA (`ability-hostile-lines`)

CSR110 (L50, dual handguns `2496` equipped, `80/100` memory) facing `QAEnemy` (L50, opposing org) 2 m apart at `(21550, 1095, 16150)`. Hotbar: `1=Spy Style (1112), 2=Neuro-Dart (141), 3=Handguns (129), 4=Dual Pistol Execution (502)`.

1. Submit `{"actor":"QAEnemy","action":"cast","target":"CSR_Tester","ability":86}` (Slow 1.0): expect **`"QAEnemy's Slow 1.0 has slowed your movement speed!"`** (`81 67 ... 98 01 00 7c 00 56 00 00 00 ... ce ff ff ff 00 00 00 00`, `[-50, 0]`).
2. Select **Spy Style** (slot 1), `/target QAEnemy`, cast **Neuro-Dart** (slot 2): expect **`"You have forced QAEnemy to slow down!"`** (`81 67 ... 3a 00 00 7a 01 8d 00 00 00 ... c7 ff ff ff 00 00 00 00`, `[-57, 0]`). Then submit `{"actor":"QAEnemy","action":"cast","target":"CSR_Tester","ability":141}`: expect **`"QAEnemy has forced you to slow down!"`** (`81 67 ... 39 00 00 7a 00 8d 00 00 00 ... c7 ff ff ff 00 00 00 00`).
3. Select **Handguns** (slot 3), type `?pistolproc both`, cast **Dual Pistol Execution** (slot 4) on `QAEnemy`: expect **both** lines with real negative values — **`"Your Dual Pistol Execution modifies QAEnemy's ballistic defense by -31!"`** (`0xc600284a`, `[-31, 0]`) and **`"Your Dual Pistol Execution modifies QAEnemy's melee accuracy by -27!"`** (`0xc6002846`, `[-27, 0]`).
4. Wait 10 s reuse, type `?pistolproc 522`, cast **Dual Pistol Execution** (slot 4) on `QAEnemy`: expect **only** **`"Your Dual Pistol Execution modifies QAEnemy's melee accuracy by -27!"`** (`0xc6002846`, `[-27, 0]`) and no ballistic-defense line (`0xc600284a`).
