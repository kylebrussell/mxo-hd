namespace NativeQa.Modes;

/// <summary>
/// The generated "Machines" hostiles (101213 phase 2's imposter Agents among many) wore the ZeroOne robot RSI 8f080058,
/// which retail only spawned in district 15 and which the stock client did not draw or target on a Slums mission floor.
/// They now wear retail's city machine-program looks (Accelerated Machine 6801004e, 3600004e). The street row compares
/// the old and new looks side by side; ?missionphase then puts 101213 at its phase 2 and ?missionfloor rides up.
/// </summary>
public sealed class MissionMachineProgramLooksMode : NativeQaMode
{
    private const int X = 23828, Y = 495, Z = 13984;

    public override string Name => "mission-machine-program-looks";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2, 17 }, X, Z,
        Array.Empty<string>(), Array.Empty<string>(),
        new[]
        {
            "DELETE FROM char_missions WHERE charId=110 AND missionId<>986",
            "DELETE FROM inventory WHERE charId=110",
            FormattableString.Invariant($"UPDATE characters SET level=50,exp={hds.PlayerProgression.ExperienceForLevel(50)},x={X},y={Y},z={Z},rotation=126,alignment=1,healthC=5000,healthM=5000,innerStrC=2000,innerStrM=2000,pvpflag=0 WHERE charId=110")
        },
        DevCommands: true,
        testMobFixture: "mission-machine-program-looks.csv",
        environmentOverrides: new()
        {
            ["MXO_MISSION_SITE_QA_SEED"] = "101213",
            ["MXO_QA_MISSION_PHASE_COMMAND"] = "1",
            ["MXO_AGGRO"] = "0",
            ["MXO_MOB_WANDER"] = "0"
        },
        extraQaMetadata: new() { ["MachinesLooks"] = "6801004e,3600004e", ["OldMachinesLook"] = "8f080058" },
        readyMessages: new[]
        {
            "CSR110 (L50, Self Defense) on the Mara street. Three passive NPCs stand 3 m north, 2.5 m apart: 'Robot Look 8f080058' (the old Machine Program look), 'Accelerated Machine 6801004e' and 'Agent Look 3600004e' (the new looks).",
            "1. Look at and click each, and /target each by name. Expected: the two new looks render and target; record whether the robot renders or answers 'Not a valid target.'.",
            "2. Type ?missionphase 101213 2 -> 'QA READY mission 101213 area 2'. DebugLog prints '[MISSION] Phase 2 at ...' and three '[MISSION] Spawned hostile NPC Machine Program at x,y,z'; 'Spawn MobView' lines now show RSI 6801004e or 3600004e.",
            "3. Type ?missionfloor -> 'Elevator: to <floor>' and you stand on the mission floor. Walk to the Machine Programs (the DebugLog spawn x,z; ?gotopos x/100 y/100 z/100 is fine). Expected: they render, /target Machine Program works, ordinary Close Combat starts ('[COMBAT] Close combat requested'), and killing all three closes 'Kill the imposter Agents'. 0 CRC."
        });
}
