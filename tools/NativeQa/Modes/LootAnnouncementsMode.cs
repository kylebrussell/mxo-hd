using hds;
using HeadlessClient;

namespace NativeQa.Modes;

/// <summary>
/// Take All's loot lines (docs/LOOT-ANNOUNCEMENTS.md): 81 89 "You received X." per taken row and 81 8a per row left
/// behind, which the stock client words itself ("...did not have room" or "...have one and it is a singleton").
/// Reuses the three passive level-50, 300 HP Loot Gear Targets beside CSR (loot-gear-roll.csv).
/// </summary>
public sealed class LootAnnouncementsMode : NativeQaMode
{
    private const int Level = 50, X = 17000, Y = 495, Z = 2300;
    internal const uint Filler = 2568, Ticket = 45877, Revolver = 2565;
    internal const string LoadCommand = "?lootitems 7332 2504 45877 2565 2565 2565";
    internal const string CorpseSeconds = "300";
    /// <summary>Longer than the default 30 s corpse lifetime, as the stock tester's typing was (native PR1509 run).</summary>
    internal static readonly TimeSpan HumanPause = TimeSpan.FromSeconds(35);

    public override string Name => "loot-announcements";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2, 17 }, X, Z, Array.Empty<string>(), Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET level={Level},exp={PlayerProgression.ExperienceForLevel(Level)},x={X},y={Y},z={Z},rotation=64,healthC=5000,healthM=5000 WHERE charId=110",
            $"""
            DELETE FROM inventory WHERE charId=110 AND (slot BETWEEN 1 AND 96 OR goid={Ticket});
            INSERT INTO inventory(charId,goid,slot,count,purity)
            WITH RECURSIVE slots(slot) AS (SELECT 1 UNION ALL SELECT slot+1 FROM slots WHERE slot<92)
            SELECT 110,{Filler},slot,1,0 FROM slots;
            INSERT INTO inventory(charId,goid,slot,count,purity) VALUES (110,{Ticket},93,1,0);
            """
        }, DevCommands: true, testMobFixture: "loot-gear-roll.csv",
        // A corpse normally unspawns 30 s after death (MobLifecycle), and Take All on a gone corpse takes nothing. Typing the
        // ?lootitems line and reading the window takes longer than that, so this fixture keeps corpses for five minutes.
        environmentOverrides: new()
        {
            ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0", [CombatFixtureWeapons.DisengageMode] = "1",
            ["MXO_MOB_CORPSE_SECONDS"] = CorpseSeconds, ["MXO_MOB_RESPAWN_SECONDS"] = "600"
        },
        readyMessages: new[]
        {
            $"Level {Level}. Corpses stay for {CorpseSeconds} s (default 30), so there is time to type. Bag: Automatic Rifles in slots 1-92, a Training Mission Ticket (a Singleton) in slot 93, slots 94-96 empty. CSR ({X},{Y},{Z}) faces three passive level-50 Loot Gear Targets at x 17200, z 2150/2300/2450. The loot lines print in the chat window's loot/system channel.",
            $"1. Kill a Loot Gear Target with ordinary close combat; its corpse window opens. With the window open type {LoadCommand}. The window closes and reopens with six rows: Code Bit 1, Wooden Stake, Training Mission Ticket and three Revolvers.",
            "2. Click Take All. Expect exactly these six chat lines: 'You would have received <ticket> but you have one and it is a singleton.', then 'You would have received <Revolver> but you did not have room in your inventory.' twice, then 'You received <Code Bit 1>.', 'You received <Wooden Stake>.' and 'You received <Revolver>.' (item names as the client spells them). No 'inventory is full' or 'Singleton item' system line. The window keeps the ticket and two Revolvers; the bag has Code Bit 1, the stake and a Revolver in slots 94-96, and still one ticket.",
            "3. Click Take All again (if the client closed the window after step 2, reopen the corpse with its ordinary loot action first). Expect only the three 'You would have received ...' lines (singleton, then two no-room), nothing received, and the same three rows in the window. Close the window.",
            "4. Natural loot: in the bag, Recycle two Automatic Rifles (the Inventory Recycle action) to free two slots. Kill a second Loot Gear Target and click Take All on its own roll (if it only holds Info, kill the third). Expect one 'You received <item>.' per item that fit and one '...did not have room...' per item that did not. Record PASS/FAIL with the chat lines, the PacketLog (81 89 / 81 8a after each 81 20) and the full head."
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

    /// <summary>Bootstrap proof with the seeded CSR: plain close combat (no ?weaken) kills a target, ?lootitems loads the
    /// six rows, and Take All answers with three 81 8a lines and three 81 89 lines naming CSR.</summary>
    private static async Task<byte[]> ProveAsync(HeadlessPlayer probe)
    {
        await probe.EnterWorldAsync();
        var target = await probe.WaitForViewNamedAsync("Loot Gear Target");
        string handle = WireFormat.ToHex(BitConverter.GetBytes(DuelPackets.Handle(target.ViewId, target.SpawnId)));
        probe.SkipReceived();
        probe.SendRpc($"40 {handle} 01 6b");
        await probe.WaitForRpcAsync("81 19", TimeSpan.FromSeconds(120));
        probe.SendChat(LoadCommand);
        // The ordinary re-presentation: 81 1a, the stock client's own 81 1a echo, then the six-row 81 19.
        await probe.WaitForRpcAsync("81 1a", TimeSpan.FromSeconds(10));
        probe.SendRpc("81 1a");
        var window = await probe.WaitForRpcAsync("81 19", TimeSpan.FromSeconds(10));
        Check.Equal((ushort)6, BitConverter.ToUInt16(window.Bytes, 16), "?lootitems put six rows into the corpse window");
        // The stock client's sequence from the native run: the 81 1a echo, a target clear (81 51 00 00 00 00), then a
        // human pause past the default corpse lifetime, then Take All.
        probe.SendRpc("81 51 00 00 00 00");
        await Task.Delay(HumanPause);
        probe.SendRpc("81 1f");
        await probe.WaitForRpcAsync("81 20");
        string id = WireFormat.ToHex(BitConverter.GetBytes(probe.CharId));
        await probe.WaitForRpcAsync("81 8a " + WireFormat.ToHex(BitConverter.GetBytes(Ticket)) + " 00");
        await probe.WaitForRpcAsync("81 8a " + WireFormat.ToHex(BitConverter.GetBytes(Revolver)) + " 00");
        await probe.WaitForRpcAsync("81 8a " + WireFormat.ToHex(BitConverter.GetBytes(Revolver)) + " 00");
        await probe.WaitForRpcAsync("81 89 " + id + WireFormat.ToHex(BitConverter.GetBytes(7332u)));
        await probe.WaitForRpcAsync("81 89 " + id + WireFormat.ToHex(BitConverter.GetBytes(2504u)));
        await probe.WaitForRpcAsync("81 89 " + id + WireFormat.ToHex(BitConverter.GetBytes(Revolver)));
        Console.WriteLine("  LOOT ANNOUNCEMENTS: close combat killed a Loot Gear Target; Take All answered three 81 8a and three 81 89");
        return Array.Empty<byte>();
    }
}
