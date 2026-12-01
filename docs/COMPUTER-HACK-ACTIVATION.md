# Computer Hack activation bar

A mission computer's Hack now runs a cast bar first, and the hack result is applied only when that bar has run its full time. The packets come from the client. The duration formula and the cancel rules are our own server choices: **server choice, no retail measurement**.

## Settled by the client

- **The client has no timer of its own.** Its use path (`client.dll` `0x625d73e4`) sends `80 c7 <handle> <use>` as soon as Hack is picked. Any bar therefore has to come from the server.
- **The bar starts with `80 ac`.** The handler at `0x6217591f` reads these fields:

  | Offset | Size | Field |
  |---|---|---|
  | +2 | u32 | Ability |
  | +6 | u32 | GameObjectId |
  | +10 | u32 | UsableIndex |
  | +14 | f32 | CastingTime |

  The handler first sets the bar text to the ability's name. If `GameObjectId` resolves, it replaces that with the label of the usable at `UsableIndex`. It then starts the player window's casting view (`0x6205eb10`) for `CastingTime` seconds. The bar ends by itself when the time runs out.
- **The object id.** `GameObjectId` resolves only static world objects, the map the client builds from district data. A mission computer is spawned as a view, so the server sends `GameObjectId` 0 and `Ability` 52, and the bar reads "Hacker". `UsableIndex` is 4, which is Hack's position in the Computer's component list.
- **Cancelling.** `80 ad <ability u32> <reason u8>` cancels the bar (`AbilityCastInterrupts.CancelPacket`). The client shows reason 1 as movement, 3 as combat and 4 as interaction.

## Server choice, no retail measurement

The Computer's `HackUsable` (GOB 3) stores these values:

| Field | Value |
|---|---|
| `ActivationTime_BaseDuration` | 10 s |
| `ActivationTime_MinDuration` | 2 s |
| `ActivationTime_MaxDuration` | 20 s |
| `ActivationTime_ModAttribute` | 643 (Computer Hacking) |
| `ActivationTime_ModMult` | 0.75 |
| `ActivationTime_Complexity` | not stored |

No client code reads these fields, and no shipped script does either. None of the 192 retail `80 ac` packets in the tracked captures names an object; all of them are ordinary ability casts. The 2005 guide says nothing about hack timing. Nothing in the client, scripts or server scales a duration with the same base/min/max/skill/multiplier shape. We therefore use:

**duration = clamp(10 − Computer Hacking × 0.75 ÷ 10, 2, 20) seconds**

Computer Hacking 643 is 4 × Hacker's rank:

| Hacker rank | 643 | Duration |
|---|---|---|
| 2 | 8 | 10 − 0.6 = 9.4 s |
| 19 | 76 | 10 − 5.7 = 4.3 s |
| 27 or higher | 108 or higher | 10 − 8.1 or less, clamped to 2 s |

The constants live in one place, `ComputerHackActivation`: `BaseSeconds`, `MinSeconds`, `MaxSeconds`, `ModMult` and `SkillDivisor`. A later capture can correct them there.

**Cancel rules.** A cancel sends `80 ad` with the reason below and gives no result:

| Event | Reason |
|---|---|
| The player moves more than 0.5 m from where the Hack started | 1 |
| The player enters a fight, interlock or duel | 3 |
| The computer, the open goal or the mission phase goes away, or the player leaves the world, changes district or dies | 4 |

The server checks these every 0.25 s and again when the bar ends. A second Hack while the bar runs starts nothing.

**Completion.** When the bar ends, `ComputerHack`'s result is applied exactly as before. The server re-checks that Hacker is loaded, completes the goal, sends "Computer hacked successfully!", credits the XP line "from hacking a computer", and breaks stealth and Find Data Node.

## Tests

- **Unit tests.** `ComputerHackActivationTests` covers the formula, the `80 ac` bytes and the `80 ad` reasons. `MissionComputerHackTests` checks that the bar comes before the goal, that a second Hack is ignored, that moving cancels with reason 1 and no result, and that losing the object cancels with reason 4.
- **Headless.** `mission-computer-hacker` (Hacker rank 2) checks the 9.4 s `80 ac`, then cancels it by stepping 2 m away (`80 ad 34 00 00 00 01`) with no goal and no XP. It then returns, Hacks again, and requires the goal to close no earlier than 9.4 s later.
- **Native.** NativeQa mode `mission-computer-hacker` includes the cancel step and the full-bar step.
