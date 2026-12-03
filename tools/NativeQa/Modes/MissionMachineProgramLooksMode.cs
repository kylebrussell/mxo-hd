namespace NativeQa.Modes;

/// <summary>
/// The generated "Machines" hostiles (101213 phase 2's imposter Agents among many) wore the ZeroOne robot RSI 8f080058,
/// which retail only spawned in district 15 and which the stock client did not draw or target on a Slums mission floor.
/// They now wear retail's city machine-program looks (Accelerated Machine 6801004e, 3600004e). ?missionphase puts 101213
/// at its phase 2, ?missionfloor rides up, and ?npclook spawns any look beside the player there.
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
            "CSR110 (L50, Self Defense) on the Mara street, no NPCs near (the street robot check is done: 8f080058 renders on the street).",
            "1. Type ?missionphase 101213 2 -> 'QA READY mission 101213 area 2'; then ?missionfloor -> 'Elevator: to <floor>'. The three Machine Programs (6801004e / 3600004e) are on this floor.",
            "2. On the mission floor, away from walls, step a few metres sideways between each: ?npclook 8f080058 Robot Bare; ?npclook 8f080058 weapon=2568 Robot Rifle (the AutomaticRifle1a the pre-1653 Machine Programs and many authored robots held); ?npclook 8f080058 weapon=39523 Robot Meson (retail's own Zero One Soldier weapon, MesonRifle2B). Each answers 'Spawned ...' and logs '[DEV] ?npclook 8f080058 weapon=<goid>'. Record for each: drawn or not, and what /target <name> answers.",
            "3. Optional: ride down (?missionfloor again or the elevator) and repeat ?npclook 8f080058 in the lobby and on the street, so the result separates floor, building and district."
        });
}
