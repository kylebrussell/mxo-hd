using System.Text.Json;
using HeadlessClient;

namespace NativeQa.Modes;

/// <summary>
/// A test-only Flood mission whose area 2 no site can hold. MXO_QA_NEXT_AREA=npc (default) asks for 60 generated
/// hostiles, more than any building's NPC spawners; street asks for 100 searchable furniture rows. Finishing area 1
/// (leave="0") asks for area 2 at once: the stock client must show the notice, and the mission must stay on area 1.
/// </summary>
public sealed class MissionNextAreaRefusalMode : NativeQaMode
{
    private const int X = 23828, Y = 495, Z = 13984;

    public override string Name => "mission-next-area-refusal";

    internal static Scenarios.NextAreaRefusalFixture Fixture => (Environment.GetEnvironmentVariable("MXO_QA_NEXT_AREA") ?? "npc") switch
    {
        "npc" => Scenarios.NoNpcSite,
        "street" => Scenarios.NoStreetSite,
        var other => throw new ArgumentException("MXO_QA_NEXT_AREA must be npc or street, not " + other)
    };

    private static readonly System.Collections.Concurrent.ConcurrentDictionary<int, NativeQaModePlan> plans = new();
    public override NativeQaModePlan Plan => plans.GetOrAdd(Fixture.Mission, _ => Build());

    private static NativeQaModePlan Build() => new(
        new ushort[] { 2, 17, 45, 1006, 77 }, X, Z, Array.Empty<string>(), Array.Empty<string>(),
        new[]
        {
            "DELETE FROM char_missions WHERE charId=110 AND missionId<>986",
            "DELETE FROM inventory WHERE charId=110",
            FormattableString.Invariant($"UPDATE characters SET level=50,exp={hds.PlayerProgression.ExperienceForLevel(50)},x={X},y={Y},z={Z},rotation=126,alignment=3 WHERE charId=110")
        },
        DevCommands: true, missionFixture: Fixture.File,
        environmentOverrides: new() { ["MXO_MISSION_SITE_QA_SEED"] = Fixture.Mission.ToString(), ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        extraQaMetadata: new() { ["NextAreaFixture"] = Fixture.Mission },
        readyMessages: new[]
        {
            $"Bootstrap accepted {Fixture.Title}, finished area 1, saw the notice and the refusal log line once, then aborted it.",
            $"Open Contacts, pick Flood and accept {Fixture.Title}. Follow the waypoint into the building and Talk to the Guide.",
            "Expect 'Goals for this mission phase are complete!', then one system line: 'The next mission area cannot be placed safely. Retry the exit or abort the mission.'",
            "No area 2 briefing or waypoint follows. Mission Status still shows the mission. Abort it there; the mission ends normally."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        string root = context.RepositoryRoot ?? throw new InvalidOperationException("Next-area fixture needs the repository.");
        hds.SectorProperties.Load(Path.Combine(root, "data", "sector_properties.csv"));
        hds.NavMesh.UseDirectory(Path.Combine(root, "data", "navmesh"));
        var server = context.ActualServer ?? throw new InvalidOperationException("Missing next-area fixture server.");
        var database = context.OwnedDatabase ?? throw new InvalidOperationException("Missing next-area fixture database.");
        string line;
        await using (var scenario = ScenarioContext.UseOwnedServer(root, database, server))
        using (var player = await HeadlessPlayer.LoginAsync(context.Address, "CSR_AbilityQA", "CSR_Tester"))
        {
            Check.Equal(110u, player.CharId, "Disposable native character");
            await player.EnterWorldAsync();
            line = await Scenarios.CheckNextAreaRefusalAsync(scenario, player, Fixture);
            Console.WriteLine("READY bootstrap " + line);
            player.SkipReceived();
            player.SendRpc("80 fe 00");
            await player.WaitForRpcAsync("80 fd");
            Check.Equal(0, player.World.Problems.Count, "Next-area probe and quit have no wire errors");
        }
        // The same character is reserved for native login after the server reaps the probe endpoint.
        await Task.Delay(TimeSpan.FromSeconds(33));
        Check.Equal(0L, await database.LongAsync("SELECT is_online FROM characters WHERE charId=110"),
            "Disposable native character has logged out");
        await File.WriteAllTextAsync(Path.Combine(context.OutputDirectory, "next-area-bootstrap.json"),
            JsonSerializer.Serialize(new { Fixture.Mission, Fixture.Kind, Refusal = line }, new JsonSerializerOptions { WriteIndented = true }));
        return Array.Empty<byte>();
    }
}
