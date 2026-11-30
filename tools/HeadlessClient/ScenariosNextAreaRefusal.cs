using System.Text;
using System.Text.RegularExpressions;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const string NextAreaRefusalNotice = "The next mission area cannot be placed safely";

    // Test-only fixture missions whose area 2 no site can hold; leave="0" on area 1 asks for area 2 at once.
    public sealed record NextAreaRefusalFixture(string File, int Mission, string Title, string Kind);
    public static readonly NextAreaRefusalFixture NoNpcSite = new("next-area-no-site.xml", 399911, "Unplaceable Area Fixture", "NPC");
    public static readonly NextAreaRefusalFixture NoStreetSite = new("next-area-no-furniture-site.xml", 399912, "Unfurnished Area Fixture", "street");

    internal static readonly IReadOnlyDictionary<string, string> NextAreaRefusalEnvironment =
        new Dictionary<string, string>(StillNpcs) { ["MXO_DEV_COMMANDS"] = "1", ["MXO_MISSION_SITE_QA_SEED"] = "399911" };

    private static async Task NextAreaRefusal(ScenarioContext context, NextAreaRefusalFixture fixture)
    {
        HeadlessPlayer player = await context.AddPlayerAsync(PrimaActorSeed("NoSite" + fixture.Mission % 100, 3, 17000, 2300, 50) with
            { Y = 495, DistrictId = 1, District = "slums" });
        await player.EnterWorldAsync();
        Console.WriteLine(await CheckNextAreaRefusalAsync(context, player, fixture));
    }

    /// <summary>
    /// Accepts the fixture from Flood, finishes area 1 and checks the refusal of area 2: the player hears of it once,
    /// the server logs it once, the mission stays on its finished area and an ordinary abort clears it. Returns the log line.
    /// </summary>
    public static async Task<string> CheckNextAreaRefusalAsync(ScenarioContext context, HeadlessPlayer player, NextAreaRefusalFixture fixture)
    {
        LoadSweepWorldData(context.RepositoryRoot);
        player.SendRpc("80 94 05 00 03");
        await player.WaitForTextAsync(fixture.Title);
        await player.WaitForRpcAsync("80 97 05 00");
        player.SendRpc("80 98 06 00 00 00 01 02 00");
        await player.WaitForRpcAsync("80 99");
        player.SendRpc("80 9b 07 00 01");
        await player.WaitForRpcAsync("80 9c");
        Check.Equal(fixture.Mission, (await MervFollowupCheckpoint(context, player)).Mission, "Fixture mission accepted");

        int log = context.Server.DebugLog().Length;
        var guide = await SweepNpc(context, player, 1);
        player.SendRpc($"80 c7 {MissionNpcId(guide)} 09 00");
        await player.WaitForRpcAsync("80 a0 01 06 00 01");

        // The player hears of it first: before, these paths waited without any notice or log line.
        await player.WaitForTextAsync(NextAreaRefusalNotice, TimeSpan.FromSeconds(20));
        string expected = $"[MISSION] Next area 2 refused ({fixture.Kind}):";
        await player.WaitUntilAsync(() => context.Server.DebugLog()[log..].Contains(expected), "logged next-area refusal",
            TimeSpan.FromSeconds(10));
        string line = context.Server.DebugLog()[log..].Split('\n').First(l => l.Contains(expected)).Trim();

        // Several more ticks: one log line and one notice, no advance and no staged area 2.
        int Notices() => player.Received("2e").Count(r => Encoding.ASCII.GetString(r.Bytes).Contains(NextAreaRefusalNotice));
        int notices = Notices();
        await Task.Delay(TimeSpan.FromSeconds(3));
        Check.Equal(1, Regex.Matches(context.Server.DebugLog()[log..], Regex.Escape(expected)).Count,
            "The refusal is logged once while it stays the same");
        Check.Equal(notices, Notices(), "The player is told once");
        var waiting = await MervFollowupCheckpoint(context, player);
        Check.Equal(0, waiting.Phase, "The mission stays on its finished area");
        Check.That(waiting.Done.Contains(1), "The finished area keeps its done goal");
        Check.That(!context.Server.DebugLog()[log..].Contains("Left the area: phase 1"), "No half-staged next area");

        player.SkipReceived();
        player.SendRpc("80 a6");
        await player.WaitForRpcAsync("80 a2 08");
        Check.That(await MervFollowupCurrent(context, player) == null, "An ordinary abort clears the waiting mission");
        return line;
    }
}
