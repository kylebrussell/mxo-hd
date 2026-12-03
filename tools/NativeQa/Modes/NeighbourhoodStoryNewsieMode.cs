using HeadlessClient;
namespace NativeQa.Modes;

/// <summary>
/// A neighbourhood contact's own story mission in the stock client: The Newsie's Unhealthy Competition (1760, Downtown,
/// Park East), whose title, description, briefing, goal and target retail captured. CSR starts 3 m from The Newsie; the
/// layout seed is the headless neighbourhood-story-newsie scenario's, so the site and spawns match its DebugLog.
/// </summary>
public sealed class NeighbourhoodStoryNewsieMode : NativeQaMode
{
    private const int X = NeighbourhoodStoryFixture.X, Y = NeighbourhoodStoryFixture.Y, Z = NeighbourhoodStoryFixture.Z;

    public override string Name => "neighbourhood-story-newsie";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2, 17 }, X, Z,
        Array.Empty<string>(), Array.Empty<string>(),
        new[]
        {
            $"DELETE FROM char_missions WHERE charId=110 AND missionId<>986",
            "DELETE FROM inventory WHERE charId=110",
            FormattableString.Invariant($"UPDATE characters SET level=50,exp={hds.PlayerProgression.ExperienceForLevel(50)},x={X},y={Y},z={Z},rotation=64,district='{NeighbourhoodStoryFixture.District}',districtId={NeighbourhoodStoryFixture.DistrictId},healthC=5000,healthM=5000,innerStrC=2000,innerStrM=2000,pvpflag=0,cash=1000 WHERE charId=110")
        },
        DevCommands: true,
        environmentOverrides: new()
        {
            ["MXO_MISSION_SITE_QA_SEED"] = NeighbourhoodStoryFixture.LayoutSeed.ToString(),
            ["MXO_MOB_WANDER"] = "0"
        },
        extraQaMetadata: new() { ["NeighbourhoodStoryMission"] = NeighbourhoodStoryFixture.Mission, ["Contact"] = NeighbourhoodStoryFixture.Contact },
        readyMessages: new[]
        {
            "CSR110 (L50, Self Defense, 5000 HP, 1,000 information) in Downtown, Park East, 3 m east of The Newsie (contact 47). Headless twin: neighbourhood-story-newsie.",
            "1. Right-click The Newsie and choose Use (or double-click her). The client sends 80 c7 <view> <spawn> 02 00; DebugLog '[MISSION] The Newsie used (02)' and 'The Newsie listed 4 missions'. The first use this login introduces her (80 a9 2f 00, as retail): chat may also show 'New Map Point Of Interest Found! - The Newsie (...)'; the Mission window's header reads 'Contact: The Newsie' at once, not 'Contact: Error'. The window lists 'Unhealthy Competition' first, then Assassination, Retrieval and Rescue (80 95 header with preview 1, org 0, contact 2f000000; four 80 96; 80 97).",
            "2. Select Unhealthy Competition: the info shows 'Kill one of the Newsie's rivals.' (80 99).",
            "3. Accept: 80 9c (org 0), the briefing 'I'm glad to see you're back, CSR_Tester. I'm really taking a shine to you. There's a fella who's been messing with my regular sales...' with your name in place of {player}, the waypoint (80 9e) and the goal 'Kill Avarice'. DebugLog '[MISSION] Phase 1 at a Office floor in (-75500,4146,15775), elevator ... lobby car ... at -74800,1345,15300' and 'Spawned hostile NPC Avarice at ...'.",
            "4. Follow the waypoint to the lobby (?gotopos -748 13 153 is fine; it is about 240 m), use the elevator door or ?missionfloor ('Elevator: to 4145'). Avarice and two Exile Soldiers are on the Office floor and attack on sight.",
            "5. Close Combat Avarice (?weaken 1 optional): the kill closes 'Kill Avarice' (80 a0 01 06 00 01) and the Operator asks you to leave (80 a1 ... 'Goals for this mission phase are complete' / leave). DebugLog 'Phase 1 goals done; waiting for the player to leave'.",
            "6. Ride back down (elevator door or ?missionfloor): the Mission Completed summary (80 a2 00) with XP and information; chat lines for the experience and 'You gained ... information from completing a mission.'. Using The Newsie again still lists missions (a finished story chain is offered again; that re-offer is the server's existing choice, not retail-proven). Record PASS/FAIL and any line or window that differs. 0 CRC."
        });
}
