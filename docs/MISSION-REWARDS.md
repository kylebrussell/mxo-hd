# Mission level rewards: explicit OURS policy

Mission XP and information now scale with the player's **completion-time level, captured before granting XP**. The same immutable payout pair feeds80a2 summary,80e6/80e5 XP and80e4 information persistence/presentation. This implements level-sensitive rewards, but the retail server formula remains unknown. The formulas and fallback reference below are explicitly **OURS**, not reverse-engineered retail math.

## What the evidence actually says

Run `python research/missions/inspect_reward_scaling.py`. The checked-in research script locates each exact Welcome1201 completion packet from [capture-missions.json](../research/missions/capture-missions.json), verifies80a2 against its indexed values, and verifies adjacent framed80e6 gain/80e5 total (gain type2). Subtracting the reward from the total gives the exact pre-reward XP. Native625d8590/625d8610 and [PlayerProgression.cs](../hds/world/Structures/PlayerProgression.cs) establish the level thresholds.

| Capture / completion line | Difficulty | Pre-reward XP / level | XP reward | Info reward |
|---|---:|---:|---:|---:|
| luizoe Recursion,42223 |2|4318 /2|5500|21000|
| luizoe Recursion_Char,50887 |2|7512 /3|11000|31500|
| luizoe Unknown,50680 |2|6597 /3|3664|21000|
| crashover2k create_char_devoted,60926 |1|892 /2|3000|21000|

Full repository-relative source paths are emitted by the script. The3,000 and5,500 samples were **both level2**, with different difficulty. They cannot establish a level-only curve. Likewise the two level3 samples differ, and accept-time level/team/split/difficulty effects are not fully recovered. The chosen policy matches the5,500/21,000 and11,000/31,500 same-difficulty examples; it does not explain3,000 or3,664. No missing team or difficulty multiplier is invented.

Bounded searches of shipped mission scripts (Mission185/Mission986, missionvalidate and rshooks), native mission/reward string references and GOB mission/reward field names did not recover a mission XP/info producer. rshooks.RunMissionRewards decodes/applies an already supplied reward, not this level formula. The client's resource/missions directory contains sponsors.xml rather than server mission definitions. Other reconstructed missions have archive or authored baseline rewards; those are not evidence of a retail reference level.

### Early Zion missions

Use `python research/missions/inspect_reward_scaling.py --mission "Exile Extermination"` or
`--mission "The Internuncio"` to check the completion, gain and total in each recorded run.
The XP total before payment gives the reference level. The server continues to use its existing scaling policy at other levels.

| Mission | Capture and line | XP before payment | Level | XP award | Info award |
|---|---|---:|---:|---:|---:|
| Exile Extermination | Recursion 54868 | 11,665 | 3 | 11,000 | 31,500 |
| Exile Extermination | Unknown 80413 | 16,466 | 3 | 11,000 | 31,500 |
| The Internuncio | Recursion 94497 | 30,274 | 4 | 33,000 | 42,000 |

## Opening progression

The table projects one solo route. It uses the two early combat gains from the
private Nightwire playtest and omits all other combat and optional jobs. The first three reference levels come from the records
above. The remaining four are playtest tuning. We have no retail payout records
for those missions. The Prima guide gives their objectives.

| Mission | Level at payout | XP | Info | Total XP | Level after |
|---|---:|---:|---:|---:|---:|
| Welcome to the Matrix, after 536 combat XP | 2 | 5,500 | 21,000 | 6,036 | 3 |
| Exile Extermination, after another 917 combat XP | 3 | 11,000 | 31,500 | 17,953 | 3 |
| The Internuncio | 3 | 22,000 | 31,500 | 39,953 | 4 |
| Network Tampering | 4 | 22,000 | 42,000 | 61,953 | 5 |
| Computer Crackdown | 5 | 44,000 | 42,000 | 105,953 | 5 |
| The Potential | 5 | 33,000 | 52,500 | 138,953 | 6 |
| Transcendence | 6 | 44,000 | 63,000 | 182,953 | 6 |

The previous level-50 fallback valued Network Tampering at just 1,346 XP
and 3,360 Info at level 4. Its two phases now carry the full authored award.
An earlier level-up can change the total. For example, the recorded level-4
completion of The Internuncio paid 33,000 XP and 42,000 Info.

The 38 reconstructed opening jobs use `capReward="1"`. For these jobs, clamp
the level to `rewardLevel` before calculating both amounts. This keeps the
authored maximum even when a high-level player revisits the opening content.

| Jobs | Full payout starts at level | Reason |
|---|---:|---|
| Intro 4 through 7 | 4, 5, 5, 6 respectively | Projected level before each award |
| First ten missions in each organisation | 6 for jobs 1–3, 7 for 4–8, 8 for 9–10 | Keep the first offer comparable to the end of the introduction and scale later jobs with progression |
| Paging, Off White, Unhealthy Competition | 6 | One-off neighbourhood jobs |
| Courier | 9 | Repeatable delivery with no required enemies. At level 3 it pays half of Exile Extermination's XP and one third of its Info |

The `mission-courier-intro` scenario starts at 17,953 XP, reconnects mid-delivery,
checks the 5,500 XP and 10,500 Info payment, then repeats at level 4 for 8,250 XP
and 14,000 Info. Duplicate interactions must leave each balance unchanged.
The level-50 Courier scenario still expects 22,000 XP and 31,500 Info each time.

## Policy and metadata

For a completion level L and a reference level R, both bounded to 1–50, the calculation is

```text
XP = floor(max(0,baseXP) * max(1,L-1) / max(1,R-1))
info = floor(max(0,baseInfo) * L / R)
```

All multiplication uses 64-bit intermediates. The server floors each amount,
with a minimum of zero and a maximum of 2,147,483,647. A missing or invalid
`rewardLevel` uses the level-50 fallback, which preserves the authored base at
the level cap. Keep this fallback for archive jobs without evidence or an
explicit playtest baseline.

The ticket missions use their entry levels of 30, 40 and 50. Only Hothouse
has independent support for the corresponding player level. Machines missions
201201 and 201202 use the observed post-completion level 17 in the archive
HUD. See [the archive notes](MISSION-CAPTURED-REFERENCES.md) for limitations.

## Completion ownership and validation

`MissionRuntime.Finish` computes the pair before applying a level change.
`CompleteActiveMission` locks the saved checkpoint and commits the item
exchange, balances, level, completion count and receipt in one transaction.
Totals stop at the signed 32-bit maximum. The summary shows what was credited.
A duplicate completion for the same receipt cannot pay a second time.

Run the headless client with `--filter opening-reward-` for intro missions
4 through 7. Each scenario starts at its reference level, completes the
objectives, verifies one receipt and checks the summary and XP message.
The fixtures assist travel and combat and isolate the payout from street
encounters. Use the browser route for the street check.

Units cover capture anchors, integer flooring, nonnegative values, saturation, clamped levels, default50 preserving baseline/monotonic bounded scaling, XML opt-in and real mission reference metadata. Fresh scenarios complete actual Welcome at2/3 and Hothouse at30/31, checking phase objectives, summary, mission XP/info records, database deltas, repeated completion-trigger movement/actions and post-completion relog after the ordinary UDP inactivity cleanup. The actual80fe00/80fd quit handshake clears the database online flag, but the current server retains its margin character reservation until WorldClient.Alive times out after30s and ViewVisibleThread removes it; the fixture waits33s rather than bypassing that lifecycle. They use existing ordinary mission actions and dev `?weaken 1` only to shorten combat; no reward/combat RNG is overridden. Verification results belong to the exact PR head, not a retail parity claim.

## Claude-only one-pass native checklist

Use discovered `mission-rewards` profile (actual server/client level2, XP500) then `mission-rewards-higher` (level3, XP5000), each a fresh disposable native fixture. Read-only plan/state metadata lists expected mission1201 reward. Both have dev commands only for existing teleport/weaken preparation, no GM or forced callback rolls; rewards are deterministic.

Open Tyndall in the mission contacts window, select Critical Mission **Welcome to the Matrix**, and accept. Near the mission NPCs use right-click/radial **Talk** on Abalakin, Rigel and Crow, finishing all three objectives. On Watchman use right-click **Close Combat**; optional `?weaken 1` before fighting reduces the existing target HP without completing an objective. Finish it through ordinary combat, confirm the kill objective closes, then leave through the mission elevator/waypoint. Verify the actual summary and chat: level2 gives5,500XP +21,000info; level3 gives11,000XP +31,500info. The level2 XP award can level the character up, but its information award must stay21,000. Repeated radial actions/exit movement and relog must not grant a second reward. Use actual radial paths; do not rely on a fabricated force-complete command. Native UI verification and merge are Claude-only; Codex never starts NativeQa setup or a real client.
