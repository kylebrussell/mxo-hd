using System.Diagnostics;
using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    /// <summary>A test-list gun NPC (Crow Bars Braggart, DualPistol7, ReuseTimer 4.0 s) that opens fire on its own.</summary>
    private static IReadOnlyDictionary<string, string> NpcGunPacingEnvironment => new Dictionary<string, string>
    {
        ["MXO_MOBS"] = "test", ["MXO_MOB_WANDER"] = "0", ["MXO_AGGRO"] = "1", ["MXO_AGGRO_LEVEL_GAP"] = "100",
    };

    /// <summary>
    /// research/combat/npc-gun-pacing.json: retail NPCs fired about half a second after their gun's ReuseTimer. The NPC
    /// that opens fire here must keep RangedWeapons.NpcFireIntervalMs (4.5 s for DualPistol7), not the bare 4.0 s.
    /// </summary>
    private static async Task NpcGunPacing(ScenarioContext context)
    {
        const string Npc = "Crow Bars Braggart";
        const uint Gun = 2497; // DualPistol7
        var player = await context.AddPlayerAsync(new CharacterSeed("GunTarget") { X = -35071 + 600, Y = 95, Z = -18733, Level = 30,
            Health = 60000, MaxHealth = 60000 });
        await player.EnterWorldAsync();
        await player.WaitUntilAsync(() => context.Server.DebugLog().Contains($"[AGGRO] {Npc} opens fire on {player.CharId}"),
            "the gun NPC opens fire on its own", TimeSpan.FromSeconds(30));
        var clock = Stopwatch.StartNew();
        var shots = new List<double>();
        string marker = $"[COMBAT] {Npc} fires back";
        int seen = 0;
        while (shots.Count < 6 && clock.Elapsed < TimeSpan.FromSeconds(45))
        {
            string log = context.Server.DebugLog();
            int count = 0;
            for (int at = log.IndexOf(marker, StringComparison.Ordinal); at >= 0; at = log.IndexOf(marker, at + 1, StringComparison.Ordinal)) count++;
            for (; seen < count; seen++) shots.Add(clock.Elapsed.TotalSeconds);
            await Task.Delay(25);
        }
        Check.That(shots.Count >= 5, $"the NPC keeps firing: {shots.Count} shots");
        var gaps = shots.Zip(shots.Skip(1), (a, b) => b - a).OrderBy(g => g).ToList();
        double median = gaps[gaps.Count / 2], expected = RangedWeapons.NpcFireIntervalMs(Gun) / 1000.0;
        Console.WriteLine($"NPC gun pacing: gaps {string.Join(", ", gaps.Select(g => g.ToString("0.00")))} s; expected {expected:0.0} s");
        Check.That(Math.Abs(median - expected) <= 0.3, $"median gap {median:0.00} s is the NPC interval {expected:0.0} s (ReuseTimer + 0.5 s)");
        Check.That(gaps.Skip(1).All(g => g < expected * 1.5), "no tick skips a shot: " + string.Join(", ", gaps.Select(g => g.ToString("0.00"))));
        Check.Equal(0, player.World.Problems.Count, "NPC gunfire protocol");
    }
}
