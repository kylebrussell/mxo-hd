namespace NativeQa.Modes;

/// <summary>
/// Disposable Flood mission fixture (encounter-presentation.xml, mission 399905) for checking stock 80 a5
/// ("Time Left: %i:%0.2i") countdown notices during Phase 1's 20s Survive hold-out and Phase 2's 20s deadline,
/// plus 80 a2 status=2 ("Time is up!...") on deadline expiry.
/// </summary>
public sealed class MissionTimerCountdownMode : NativeQaMode
{
    private const int X = 23828, Y = 495, Z = 13984;

    public override string Name => "mission-timer-countdown";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2, 17, 45, 1006, 77 }, X, Z,
        Array.Empty<string>(), Array.Empty<string>(),
        new[]
        {
            "DELETE FROM char_missions WHERE charId=110 AND missionId<>986",
            "DELETE FROM inventory WHERE charId=110",
            FormattableString.Invariant($"UPDATE characters SET level=50,exp={hds.PlayerProgression.ExperienceForLevel(50)},x={X},y={Y},z={Z},rotation=126,alignment=3 WHERE charId=110")
        },
        DevCommands: true,
        missionFixture: "encounter-presentation.xml",
        environmentOverrides: new()
        {
            ["MXO_MISSION_SITE_QA_SEED"] = "399905",
            ["MXO_AGGRO"] = "0",
            ["MXO_MOB_WANDER"] = "0"
        },
        extraQaMetadata: new() { ["MissionTimerFixture"] = 399905 },
        readyMessages: new[]
        {
            "Open Contacts, pick Flood, and accept 'Native Sides and Timers QA' (399905).",
            "Follow the waypoint into Phase 1 and Talk to Controller -> Defector -> Turncoat.",
            "Expect Operator countdown notices 'Time Left: 0:20', 'Time Left: 0:15', 'Time Left: 0:10', 'Time Left: 0:05', then 'Native QA hold-out completed.' and Phase 2 briefing.",
            "Wait 5s outside Phase 2 (no timer notice), then enter Phase 2: expect 'Time Left: 0:20' -> '0:15' -> '0:10' -> '0:05', then Mission Failed summary with 'Time is up! Sorry, you've exceeded the mission's time limit and failed the mission.'"
        });
}
