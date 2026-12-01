using HeadlessClient;

namespace NativeQa.Modes;

/// <summary>
/// A clean end of session releases the character at once (docs/SESSION-RELEASE.md): jack out, then select the same
/// character again with no wait. Only a session that goes silent keeps the 30 s reap.
/// </summary>
public sealed class SessionReleaseRelogMode : NativeQaMode
{
    private const int X = Scenarios.JackoutLifecycleOwnerX, Y = Scenarios.JackoutLifecycleY, Z = Scenarios.JackoutLifecycleZ;

    public override string Name => "session-release-relog";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 }, X, Z, Array.Empty<string>(),
        new[] { $"UPDATE characters SET district='sl',districtId=1,x={X},y={Y},z={Z},rotation=64 WHERE charId=110;" },
        Array.Empty<string>(),
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"CSR_Tester stands at Mara ({X},{Y},{Z}).",
            "1. Press Esc > Exit Game (80 fc 02) and let the 30 s jack-out finish. The client confirms with 80 fe 00 and returns to character select. ServerLog: '[SESSION] 80 fe 00 quit: releasing character 110 now', then 'Removed inactive Client' within about 0.5 s.",
            "2. At character select, pick CSR_Tester and Play at once, with no wait. Expect the world to load with no 'character already in use' refusal and CSR back at the same spot. Note the time from character select to the loading screen.",
            "3. Record PASS/FAIL with the ServerLog lines for the quit, the reap, the new 'Margin client Connected' and 'Establish UDP Session Reply for CharID:110', and the full head."
        });
}
