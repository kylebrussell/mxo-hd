# Ability Buff Activation & Refresh Combat-Log Lines (`81 67`)

## Retail & Script Evidence

### 1. Per-modifier activation lines (`type = 0x08`)

Across `research/packet-dumps`, buff and upgrade activations emit one `81 67` line per active `WhenEnabled == 2` modifier in `data/ability_catalog.json` that carries an activation string (`ActivationStringOnSelf` on self-casts; `ActivationStringSubject` / `ActivationStringTarget` when cast on another player). All use `type = 0x08` (`AbilityMessages.TypeAbility`), `ability = canonicalId`, `abilityObject = 0`, and two `i32` values `[appliedStatValue, 0]` (falling back to the modifier's `MinValue` when `TargetAttribute == 0`):

- **`0x7c000235`** (`flag = 1`, `"You activate %1z."`) — **41 retail packets** across `10` Hyper-Dodge, `344` Combat Hacking, `345` Range Booster, `927` Event2_0Zion2, `1099` Hyper-Block, `1100` Hyper-Deflect, `1101` Hyper-Sense, and `1102` Determination:
  - Combat Hacking `344` (`abilities_usecombathacking.log.txt:31`): `81 67 17 00 27 00 35 02 00 7c 01 58 01 00 00 00 00 00 00 37 00 00 08 0e 00 AfterWhoruNeo\0 0e 00 AfterWhoruNeo\0 02 00 16 00 00 00 00 00 00 00` (`[22, 0]`).
  - Hyper-Deflect `1100` (`mxopackets1_entilsar_enti_lastday2.log.txt:8276`): `81 67 17 00 22 00 35 02 00 7c 01 4c 04 00 00 00 00 00 00 2d 00 00 08 09 00 entilsar\0 09 00 entilsar\0 02 00 4d 00 00 00 00 00 00 00` (`[77, 0]`).
  - Range Booster `345` (`Vector28.log.txt:8567`): `81 67 ... 35 02 00 7c 01 59 01 00 00 ... 08 ... 02 00 15 00 00 00 00 00 00 00` (`[21, 0]`).
- **`0x7c0000e6`** (`flag = 1`, `"Your movement speed increases by %4I percent!"`) — **24 retail packets** across `12` Hyper-Speed and `184` Hyper-Sprint:
  - Hyper-Speed `12` (`mxopackets1_entilsar_enti_lastday2.log.txt:7643`): `81 67 17 00 22 00 e6 00 00 7c 01 0c 00 00 00 00 00 00 00 2d 00 00 08 09 00 entilsar\0 09 00 entilsar\0 02 00 2d 00 00 00 00 00 00 00` (`[45, 0]`).
  - Hyper-Sprint `184` (`mxopackets1_luizoe_old_sniffer_Unknown.log.txt`): `81 67 17 00 21 00 e6 00 00 7c 01 b8 00 00 00 00 00 00 00 2b 00 00 08 08 00 bboysex\0 08 00 bboysex\0 02 00 0f 00 00 00 00 00 00 00` (`[15, 0]`).
- **`0xc6000029`** (`flag = 1`, `"Your %1z increases your Viral Accuracy by %4I points."`) — **2 retail packets** on Upgrade Attacks `314` (`proxy_020:142912`, `vals = [146, 0]`; `proxy_003`, `vals = [108, 0]`).
- **`0xc6000075`** (`flag = 1`, `"Your %1z affects you!"`) — Force Enhancer `383` (`proxy_024:13372`, `vals = [46, 0]`).
- **`0xc60013d1` + `0xc6002233`** — Corrupt Code 2.0 `992` (`Vector_zerooneetc:70965`): emits both modifiers' activation lines in applied modifier order (`StatModifier 2` stat 144 `0xc60013d1` `[12, 0]`, then `StatModifier` stat 163 `0xc6002233` `[13, 0]`).
- **`0xc6000005`** (`flag = 1`, `"You boost your health regeneration rate by %4I percent."`) — Oracle's Anniversary Cookie `1258` (4 retail hits).
- **Silent buffs (no `ActivationStringOnSelf`):** Consistent Technique `6`, Overclock `327`, Team Patcher `1089`, Corpsman `1092`, and Resist Combat `72` (self-cast has no `ActivationStringOnSelf`, only `Subject`/`Target` for teammates) emit no activation `81 67` in retail.
- **Evade Combat (`217`):** Already emits `0x7c0001b9` conditionally from `EvasionShield.Applied` and is not duplicated.

### 2. Refresh & stacking-family replacement lines (`0x7a00014f` / `0x7a000150`, `type = 0x00`)

When a non-area buff (`CastDirectObjects != 9`) replaces an already-running buff (either refreshing itself or displacing another buff in the same stacking family), retail sends `81 67` **before** the replaced buff's `80 bc ... off=1` records:

- **`0x7a00014f`** (`flag = 1`, `"You have refreshed your already running %1z ability."`) — **9 retail packets** across 7 distinct replacements, every one using `type = 0x00` (`AbilityMessages.TypeRefresh`), `ability = newAbilityId`, `abilityObject = 0`, and **one** `i32` value holding the replaced ability's `Info/InfoID`:
  - Hyper-Deflect `1100` replacing Hyper-Block `1099` (`enti_lastday2:8276`): `81 67 17 00 22 00 4f 01 00 7a 01 4c 04 00 00 00 00 00 00 2d 00 00 00 09 00 entilsar\0 09 00 entilsar\0 01 00 96 24 00 c6` (`0xc6002496` = `"Hyper-Block"`).
  - Hyper-Block `1099` replacing Hyper-Deflect `1100` (`enti_lastday2:8340`): `vals = [0xc6002499]` (`"Hyper-Deflect"`).
  - Hyper-Sense `1101` replacing Hyper-Block `1099` (`Vector28`): `vals = [0xc6002496]` (`"Hyper-Block"`).
  - Team Patcher `1089` replacing Corpsman `1092` (`proxy_024:12748`): `vals = [0xc60024c3]` (`"Corpsman Upgrade"`).
  - Hyper-Speed `12` refreshing Hyper-Speed `12` (`Vector12:13204`): `vals = [0x0100009f]` (`"Hyper-Speed"`), followed by `80 bc off=1`, `80 bc off=0`, and `0x7c0000e6` (`[45, 0]`).
  - `927` refreshing `927` (`enti_lastday2:68096`) and `1004` refreshing `1004` (`Vector_abilityloadoutchange:76892`).
- **`0x7a000150`** (`flag = 0`, `"%2s has refreshed your already running %1z ability."`) — adjacent string in `stringtable_client.sta`, emitted to the target when another player refreshes/replaces their buff.
- **Area/group buffs (`CastDirectObjects == 9`):** Retail does **not** send `0x7a00014f` for `72` Resist Combat (`proxy_024:11975`) or friendly aura child pulses (`693` Deflect Virus, `695` Combat Aura), so `TellBuffRefresh` skips `CastDirectObjects == 9`.

### 3. Why ordinary timed-buff expirations do **not** emit `Ability/StringTerm`

Six retail timed-buff expirations were checked directly:

- Hyper-Speed `12` (`enti_lastday2:39091`, catalog `StringTerm = 0x7c0000ea`) — `80 bc off=1` only, no `81 67`.
- Range Booster `345` (`Vector28:11887`, catalog `StringTerm = 0xc4000032`) — `80 bc off=1` only, no `81 67`.
- Corrupt Code 2.0 `992` (`Vector_zerooneetc:74825`, catalog `StringTerm = 0x7c000236`) — `80 bc off=1` only, no `81 67`.
- Force Enhancer `383` (`proxy_024:14465`), Upgrade Attacks `314` (`proxy_020:145413`), and Consistent Technique `6` (`enti_lastday2:44874`) — `80 bc off=1` only, no `81 67`.

The only `0x7c000236` (`ID_CLIENT_ABILITY_TERM`) packets in the retail corpus come from scripted disguise/mask termination callbacks (`HalloweenMaskOff` in `research/client-scripts/tempmods.py:2228/2238/2241` and `RSICapKuno98Ability` `1460`), not generic `Ability/StringTerm` expiry. None of `0x7c000235`, `0x7c000236`, `0x7a00014f`, `0x7c0000e6`, `0xc6000029`, or `0xc6000075` appear in `client.dll` code.

## Verification

- **Unit tests (`AbilityBuffLineTests`):** byte-for-byte retail matches for `0x7c000235`, `0x7c0000e6`, `0xc6000029`, `0xc6000075`, `0xc60013d1`+`0xc6002233` ordering, and `0x7a00014f` (`1100` replacing `1099`, `1089` replacing `1092`, `12` refreshing `12`); other-player `Subject`/`Target` activation + `0x7a000150` refresh (`322` Bolster Health 2.0); `CastDirectObjects == 9` (`72` Resist Combat) refresh silence; silent buffs (`6`, `327`, `1089`); no `81 67` on ordinary timed-buff expiry; Evade Combat `217` not double-emitted; and read-only `ability-buff-lines` NativeQa plan.
- **Headless scenario (`ability-buff-lines`):** verifies Hyper-Speed `12` activation (`0x7c0000e6`, `[45, 0]`) + refresh (`0x7a00014f` `vals=[0x0100009f]` before `80 bc off=1`, then `0x7c0000e6`), Hyper-Block `1099` activation (`0x7c000235`, `[52, 0]`) -> Hyper-Deflect `1100` replacement (`0x7a00014f` `vals=[0xc6002496]` before `1099 off=1`, then `0x7c000235` `[77, 0]`), Upgrade Attacks `314` activation (`0xc6000029`, `[108, 0]`) + expiry silence, and Bolster Health 2.0 `322` cast on `QAFriend` (`0x7c000026` to caster, `0x7c000027` to target, and `0x7a000150` on refresh).
- **NativeQa mode (`ability-buff-lines`):** CSR110 at level 50 with hotbar slot 1 Hyper-Speed (`12`), slot 2 Hyper-Block (`1099`), slot 3 Hyper-Deflect (`1100`), slot 4 Upgrade Attacks (`314`), slot 5 Bolster Health 2.0 (`322`), beside `QAFriend` 2 m away.
