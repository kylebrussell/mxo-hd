using hds;
using HeadlessClient;

namespace NativeQa.Modes;

/// <summary>
/// Loot gear with purity and stability (docs/NPC-LOOT.md): kill a Loot Gear Target, then ?lootroll prints the tally of 20
/// rolled corpses and loads sample gear into the open corpse window, to check quality in the window and the bag.
/// </summary>
public sealed class LootGearRollMode : NativeQaMode
{
    private const int Level = 50, X = 17000, Y = 495, Z = 2300, TargetX = 17200;
    // Three passive level-50, 300 HP ordinary NPCs (the 30,000 HP Melee Dummy outheals close combat).
    internal static readonly int[] TargetZ = { 2300, 2450, 2150 };

    public override string Name => "loot-gear-roll";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2, 17 }, X, Z, Array.Empty<string>(), Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET level={Level},exp={PlayerProgression.ExperienceForLevel(Level)},x={X},y={Y},z={Z},rotation=64,healthC=5000,healthM=5000 WHERE charId=110",
            "DELETE FROM inventory WHERE charId=110 AND slot BETWEEN 1 AND 96"
        }, DevCommands: true, testMobFixture: "loot-gear-roll.csv",
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0", [CombatFixtureWeapons.DisengageMode] = "1" },
        readyMessages: new[]
        {
            $"Level {Level}, empty bag. CSR ({X},{Y},{Z}) faces three passive level-50 Loot Gear Targets (300 HP, ordinary loot) at x {TargetX}, z 2150/2300/2450.",
            "1. Kill a Loot Gear Target with ordinary close combat (a few rounds). Its corpse window opens with the live level-50 roll; note what it holds (gear rows show Purity/Stability on hover).",
            "2. With that window open, type ?lootroll 20 (or ?lootroll 20 <level>). Chat prints the tally for 20 rolled corpses: corpses holding each family (expect roughly code bit 9, weapon 3, clothing 3, health pill 2, exile weapon 1-2, tool 1, fragment 0-1, about 5 with none), Code Bit tiers, and gear purity P1/P2 and stability S1-S4, then up to six gear lines with their quality.",
            "3. The window closes and reopens (81 1a, your client's 81 1a echo, then 81 19) with up to four sample gear items, one per family. The client's loot tooltips do not show purity or stability, so check quality from the server: Take All (ServerLog: [LOOT] Take All committed with the item count), then type ?iteminfo. Each bag line shows the item, its descriptor byte and its purity (1-2) and stability (1-4), matching the gear lines ?lootroll printed. ?iteminfo <bag slot> shows one slot.",
            "4. Optional: relog and type ?iteminfo again; the bag keeps every item's descriptor. Record PASS/FAIL with the tally, the ?iteminfo lines and the full head."
        });

    public override Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        Check.That(NavMesh.Locate(1, X, Y, Z, out var csr) && !csr.indoors, $"Outdoor CSR stand ({X},{Y},{Z})");
        foreach (int z in TargetZ)
            Check.That(NavMesh.Locate(1, TargetX, Y, z, out var stand) && !stand.indoors && Math.Abs(stand.floorY + 95 - Y) < 1,
                $"Outdoor Loot Gear Target stand ({TargetX},{Y},{z})");
        return context.StockProbe is { } probe ? ProveKillableAsync(probe) : Task.FromResult(Array.Empty<byte>());
    }

    /// <summary>Bootstrap proof: ordinary close combat (no ?weaken) kills a target, its corpse window opens with the
    /// live roll, and ?lootroll answers with the tally and its sample gear.</summary>
    private static async Task<byte[]> ProveKillableAsync(HeadlessPlayer probe)
    {
        await probe.EnterWorldAsync();
        var target = await probe.WaitForViewNamedAsync("Loot Gear Target");
        string handle = WireFormat.ToHex(BitConverter.GetBytes(DuelPackets.Handle(target.ViewId, target.SpawnId)));
        probe.SkipReceived();
        probe.SendRpc($"40 {handle} 01 6b");
        await probe.WaitForRpcAsync("81 19", TimeSpan.FromSeconds(120));
        probe.SendChat("?lootroll 20");
        await probe.WaitForTextAsync("Loot roll: 20 corpses at level 50");
        await probe.WaitForTextAsync("into your open corpse window", TimeSpan.FromSeconds(10));
        Console.WriteLine("  LOOT GEAR ROLL: a Loot Gear Target died to ordinary close combat; ?lootroll filled its window");
        return Array.Empty<byte>();
    }
}
