using hds;
using HeadlessClient;

namespace NativeQa.Modes;

/// <summary>
/// Corpse Info "from searching a body" (docs/LOOT-INFO.md): Take All answers 80 e7 +Info then 80 e4 total, source
/// 0x17, and the stock client prints "You gained N information from searching a body." Reuses the three passive
/// level-50 Loot Gear Targets of loot-gear-roll.csv; no dev commands.
/// </summary>
public sealed class LootInfoSourceMode : NativeQaMode
{
    private const int Level = 50, X = 17000, Y = 495, Z = 2300;
    internal const uint StartInfo = 100000;

    public override string Name => "loot-info-source";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2, 17 }, X, Z, Array.Empty<string>(), Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET level={Level},exp={PlayerProgression.ExperienceForLevel(Level)},x={X},y={Y},z={Z},rotation=64,healthC=5000,healthM=5000,cash={StartInfo} WHERE charId=110",
            "DELETE FROM inventory WHERE charId=110 AND slot BETWEEN 1 AND 96"
        }, testMobFixture: "loot-gear-roll.csv",
        // Corpses stay five minutes (default 30 s) so reading the window and the chat never races the corpse unspawning.
        environmentOverrides: new()
        {
            ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0", [CombatFixtureWeapons.DisengageMode] = "1",
            ["MXO_MOB_CORPSE_SECONDS"] = "300", ["MXO_MOB_RESPAWN_SECONDS"] = "600"
        },
        readyMessages: new[]
        {
            $"Level {Level}, {StartInfo:N0} information, empty bag. CSR ({X},{Y},{Z}) faces three passive level-50 Loot Gear Targets at x 17200, z 2150/2300/2450. Corpses stay for 300 s.",
            "1. Kill a Loot Gear Target with ordinary close combat; its corpse window opens. Note the Info amount the window shows (N).",
            "2. Click Take All. Expect the chat line 'You gained N information from searching a body.' with the same N, the wallet rising by N (100,000 + N), and the usual 'You received <item>.' line for each item. Before this change no information line was printed.",
            "3. Click Take All again (reopen the corpse if the window closed). Expect no new information line and no wallet change.",
            "4. Kill a second target and Take All. Expect a second 'You gained M information from searching a body.' with its own window amount M, and the wallet at 100,000 + N + M. Record PASS/FAIL with the chat lines, the window amounts, the PacketLog (80 e7 ... 17 00 00 00 then 80 e4 ... 17 00 00 00 after each first Take All) and the full head."
        });

    public override Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        Check.That(NavMesh.Locate(1, X, Y, Z, out var csr) && !csr.indoors, $"Outdoor CSR stand ({X},{Y},{Z})");
        foreach (int z in LootGearRollMode.TargetZ)
            Check.That(NavMesh.Locate(1, 17200, Y, z, out var stand) && !stand.indoors && Math.Abs(stand.floorY + 95 - Y) < 1,
                $"Outdoor Loot Gear Target stand (17200,{Y},{z})");
        return context.StockProbe is { } probe ? ProveAsync(probe) : Task.FromResult(Array.Empty<byte>());
    }

    /// <summary>Bootstrap proof with the seeded CSR: plain close combat (no ?weaken) kills a target, and Take All answers
    /// 80 e7 with the window's Info and source 0x17, then 80 e4 with the new total.</summary>
    private static async Task<byte[]> ProveAsync(HeadlessPlayer probe)
    {
        await probe.EnterWorldAsync();
        var target = await probe.WaitForViewNamedAsync("Loot Gear Target");
        string handle = WireFormat.ToHex(BitConverter.GetBytes(DuelPackets.Handle(target.ViewId, target.SpawnId)));
        probe.SkipReceived();
        probe.SendRpc($"40 {handle} 01 6b");
        var window = await probe.WaitForRpcAsync("81 19", TimeSpan.FromSeconds(120));
        uint info = BitConverter.ToUInt32(window.Bytes, 8);
        Check.That(info > 0, "The level-50 corpse window shows Info");
        probe.SendRpc("81 51 00 00 00 00");
        probe.SendRpc("81 1f");
        await probe.WaitForRpcAsync("80 e7 " + WireFormat.ToHex(BitConverter.GetBytes((long)info)) + " 17 00 00 00");
        await probe.WaitForRpcAsync("80 e4 " + WireFormat.ToHex(BitConverter.GetBytes(StartInfo + info)) + " 17 00 00 00");
        await probe.WaitForRpcAsync("81 20");
        Console.WriteLine($"  LOOT INFO SOURCE: Take All answered 80 e7 +{info} and 80 e4 {StartInfo + info}, source 0x17");
        return Array.Empty<byte>();
    }
}
