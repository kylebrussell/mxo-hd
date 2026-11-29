Use mode `gameplay-breadth`, CSR_Tester110 only; keep the same fixture throughout.
Setup starts at level2/XP4900 with Awakened, seeded wander, and a 25HP mission target for the team check.
Watch a nearby Chopper walk without endpoint jumps, then stand still for 8–15 seconds between legs.
Select a walking Chopper and open its radial. Verify it stands still while selected and resumes wandering after you clear selection.
Kill one level1 Chopper normally: expect +335XP, level3/5235XP, MaxHP250 and MaxIS106.
Quit/relog without reseeding; the earned level and XP must persist, with no repeated gain.
Use the printed chase coordinates; watch a hostile approach over the floor before interlock, then withdraw normally.
For the team retest, use `?tp 23828 495 13984 0 0 0`, verify QAEnemy is alive, and invite it to your mission team.
Call Flood and accept Team Progress Fixture; keep your own attacks off Team Security.
Tell QAEnemy `assist`; it accepts your invite and attacks through ordinary combat.
Goal1 must complete on your mission panel; talk to Team Contact for exactly one completion.
The teammate's own mission HUD and Get have their own `team-helper` fixture below.
Claude owns native QA, lock, reset and merge; reset110 to Mara, full health, PvP0 and mission986 only on release.

### NPC chase around the Mara corner

1. Start `npc-corner-chase`. CSR starts at the far-side Mara marker `20218,95,-9510`.
2. Stay at spawn and watch the Blackwood Goof come around the corner from `18924,95,-8852`.
   Check that ordinary interlock starts without any movement input.

This fixture widens the ordinary aggro radius to 15 m. The bootstrap checks the live Goof,
the blocked shortcut, the grounded route, and CSR's seeded position. Its higher-level
observer leaves the Goof at its post for CSR. The `world-npc-corner-stationary` scenario
checks the automatic approach without a client movement packet. The moving-player scenario
and the railing-gap regression remain separate checks.

The server plans portal waypoints for a blocked pursuit and checks the final approach
before starting melee. The 7.6005 `NPC_BASE` template stores `CharMvt/Walk Speed`
as a raw 1.0 with no known world-unit conversion. It has no stored `CharMvt/Run Speed`.
The shipped `NPCMovementSpeedAbility` 809 targets the movement stat without a stored
magnitude. Speeds come from retail's own NPC movement records instead: across the checked-in
packet dumps, run-mode (3) legs have a median of 436.7 units/s (4.37 m/s, 257 legs in 14 logs) and
walk-mode (1) legs 169.4 units/s (4986 legs). Pursuit now runs at that speed with the run mode, and
wandering walks at the walk median ([measurement](../research/combat/npc-movement-speeds.json),
`python research/combat/measure_npc_movement.py research/packet-dumps research/combat/npc-movement-speeds.json`).
In the native retest, the chasing Goof should show running legs, not a walk.

## Team HUD and shared mission loot

Use `team-breadth` and wait for READY. QAFriend starts near CSR at Mara
Northwest. Submit helper requests as JSON in the fixture's `requests` directory.

1. Invite QAFriend to the mission team and send
   `{"actor":"QAFriend","action":"team-breadth","step":"accept"}`.
   Verify QAFriend's name and health in the team HUD.
2. Call Flood and accept **Team Breadth Fixture**. Send
   `{"actor":"QAFriend","action":"team-breadth","step":"assist"}`.
   Watch the helper's health during ordinary combat. Keep CSR's attacks off
   Team Guard so the helper earns the kill.
3. Check that the kill ticks CSR's goal and opens the Loot window with a Dossier.
   Take All, then Give the Dossier to Team Receiver. Verify the item leaves
   the bag and the mission completes once.

## Teammate mission HUD and Get

Use `team-helper` and wait for READY. QAFriend leads the team and has already accepted
**Team Helper Fixture**. CSR is the teammate. Team Courier and Team Receiver stand about
1 m east of CSR's Mara Northwest start. Submit helper requests as JSON in the fixture's
`requests` directory.

1. Send `{"actor":"QAFriend","action":"team-helper","step":"invite"}` and accept the
   invitation. Expect the System line "Team mission: Team Helper Fixture (held by QAFriend)."
   The Mission HUD shows "Get the dossier from Team Courier". "Give the dossier to Team
   Receiver" stays hidden.
2. Right-click Team Courier and choose **Get**. Expect goal 1 to complete on CSR's HUD and
   "Give the dossier to Team Receiver" to appear. Chat shows "The mission item went to
   QAFriend's backpack." CSR's bag is unchanged.
3. Send `{"actor":"QAFriend","action":"team-helper","step":"give"}`. CSR's Mission window
   shows the completed mission with 0 info and 0 XP. QAFriend gets the receipt and the payment.
4. Send `{"actor":"QAFriend","action":"team-helper","step":"accept"}`. The mission returns to
   CSR's HUD. Open Mission > Mission Status > Abort. Expect the Leave Team prompt, because CSR
   isn't the leader. Choose Yes. Expect `71 03`, CSR off the team, and the HUD cleared by
   `80 a2 08`. QAFriend keeps the mission.

The bootstrap runs the same requests on QAOther (leader) and QAEnemy (teammate) before READY.
The `team-helper-mission-hud` headless scenario covers both join orders, an outsider's
refused Get, the receipt and item counts, and leaving the team.

### What the server does

The client scripts tie a mission to the team, not to one member. `clientrules.py` and
`followvalidate.py` read `subject.MissionTeam.MissionKey`. `HardlineExit` reports through
`MissionTeamObjectLocator`, and `MissionTeamCheck` compares each player's `missionID`. The
native Mission window also asks a non-leader to leave the team from Abort
([relog evidence](MISSION-TEAM-RELOG.md)). Which teammate sees which mission is our policy:

- The team leader's active mission is shown to every other member who is online in the
  mission's district and has no mission of their own (`MissionTeamHud`).
- The teammate gets the leader's own records: the own-view MissionKey (`02 00 02 80 40 00
  <instance> 02`), `80 9c`, the phase's `80 a3` and `80 9e`, and `80 a0` rows. No new
  layout is involved. A goal's completion goes out at least 0.5 s after its row, in a later
  batch, as `MissionObjectiveReplay` requires. A goal finished before the teammate saw it
  stays hidden.
- The view refreshes after every committed mutation of the leader's mission, including the
  500 ms mission tick, and after each team join, leave, boot, disband and promotion.
- When the leader completes the mission, the teammate gets the MissionKey clear and `80 a2 00`
  with no info or XP. Only the holder is paid. Abort, leaving the team, losing the leader,
  or a different district sends the abort record `80 a2 08`. A teammate's own mission
  replaces the mirror without an abort.
- A teammate's Get (`80 c7 <view> <spawn> 0d 00`) on the leader's mission NPC runs the
  leader's Get. The leader's progress owns mission items, their bag slot and checkpoint, so
  the item goes to the leader's backpack. That is ours; no capture shows team item routing.
  Both players get a System line.

### Still open

- **Teammate Give.** The client offers Give only when the player carries an item whose key
  matches the NPC's (GenericKeyTest, [object states](OBJECT-STATES.md)). The item is in the
  leader's bag, so a teammate's client never offers it. Giving the teammate the item would
  need per-member mission item ownership in the leader's checkpoint. No evidence shows how
  retail split it.
- A teammate's Talk, mission loot, computer and container uses still act only on their own
  mission.
- Team payment: no retail team reward formula is known ([rewards](MISSION-REWARDS.md)).
- After the first projection, the teammate does not get the leader's street-guidance
  waypoint updates.
