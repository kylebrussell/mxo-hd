using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const string MaraCentralBenchStaticHex = "eb 01 30 39";
    public const uint ObjectInteractionParityBit = 7333;

    private static bool ContainsDebugModalText(byte[] rpc)
    {
        if (rpc == null || rpc.Length < 2 || rpc[0] != 0x2e) return false;
        string text = System.Text.Encoding.Latin1.GetString(rpc);
        return text.Contains("Enviroment Type ID", StringComparison.OrdinalIgnoreCase) ||
               text.Contains("Exit to LA Dialog", StringComparison.OrdinalIgnoreCase) ||
               text.Contains("Hardline Interaction", StringComparison.OrdinalIgnoreCase) ||
               text.Contains("Collector Interaction", StringComparison.OrdinalIgnoreCase) ||
               text.Contains("[OI HELPER]", StringComparison.OrdinalIgnoreCase) ||
               text.Contains("Unknown Object Interaction", StringComparison.OrdinalIgnoreCase);
    }

    public static async Task<object> HelperProbeNonBoothInteractionsAsync(HeadlessPlayer actor, string otherHandle)
    {
        var otherView = await actor.WaitForViewNamedAsync(otherHandle);

        int cursor = actor.World.RpcSnapshot().Count;
        // 1. Real Mara Central park bench (GoID 6581, static eb 01 30 39): action 00 previously fell through into SendElevatorPanel + modal!
        actor.SendRpc($"80 c8 {MaraCentralBenchStaticHex} 00 00");
        // 2. Non-existent static environment object: previously crashed with NullReferenceException!
        actor.SendRpc("80 c8 ff ff 30 39 00 00");
        // 3. Non-booth static hardline upload (04), LA exit (05), sync (08), collector (01), unknown (7f)
        actor.SendRpc($"80 c8 {MaraCentralBenchStaticHex} 04 00");
        actor.SendRpc($"80 c8 {MaraCentralBenchStaticHex} 05 00");
        actor.SendRpc($"80 c8 {MaraCentralBenchStaticHex} 08 00");
        actor.SendRpc($"80 c8 {MaraCentralBenchStaticHex} 01 00");
        actor.SendRpc($"80 c8 {MaraCentralBenchStaticHex} 7f 00");
        // 4. Non-booth dynamic upload (04) and unknown action (7f) on another player's view
        actor.SendRpc($"80 c7 {MissionNpcId(otherView)} 04 00");
        actor.SendRpc($"80 c7 {MissionNpcId(otherView)} 7f 00");
        // 5. Truncated packets (previously threw IndexOutOfRangeException)
        actor.SendRpc("80 c8 01 02");
        actor.SendRpc("80 c7 01 02");

        // Flush a round-trip marker (/whereami -> 81 54) to prove all above packets were processed without crashing.
        actor.SendRpc("81 54");
        await actor.WaitForRpcAsync("81 54");

        var after = actor.World.RpcSnapshot().Skip(cursor).ToArray();
        Check.That(!after.Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x3f),
            "Park bench 6581 must not open an Elevator Panel (81 3f)");
        Check.That(!after.Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xfd),
            "Non-booth static action 05 must not trigger LA exit prompt (80 fd)");
        Check.That(!after.Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x81 && r.Bytes[1] == 0x18),
            "Non-booth static/dynamic action 04 must not trigger hardline upload (81 18)");
        Check.That(!after.Any(r => ContainsDebugModalText(r.Bytes)),
            "Non-booth / bench / unknown interactions must not emit legacy debug modal popups");
        Check.Equal(0, actor.World.Problems.Count, $"{actor.Handle} framing clean");

        return new { actor = actor.Handle, probedNonBooth = true, strayRpcs = 0 };
    }

    public static async Task ProveObjectInteractionParityAsync(HeadlessPlayer player, HeadlessPlayer friend, ThrowawayDatabase db)
    {
        // Confirm bag slot 3 Code Bit is present before non-booth probes.
        Check.Equal(2L, await db.LongAsync(
            $"SELECT count FROM inventory WHERE charId={player.CharId} AND slot=3 AND goid={ObjectInteractionParityBit}"),
            "Seeded Code Bit in bag slot 3 before probes");

        // Run all non-booth & bench probes on player (same checks run on helper in NativeQa).
        await HelperProbeNonBoothInteractionsAsync(player, friend.Handle);

        // Bag slot 3 Code Bit must STILL be untouched after non-booth static/dynamic upload attempts!
        Check.Equal(2L, await db.LongAsync(
            $"SELECT count FROM inventory WHERE charId={player.CharId} AND slot=3 AND goid={ObjectInteractionParityBit}"),
            "Non-booth static/dynamic upload attempts left bag slot 3 Code Bit untouched");

        // Now use the genuine Mara Central hardline booth (GoID 592) -> upload must succeed cleanly with zero debug modals.
        bool IsMaraCentralBooth(ViewCreation view) => view.Attributes.TryGetValue("Position", out var pos) &&
            Math.Abs(BitConverter.ToDouble(pos) - 17000) < 10 &&
            Math.Abs(BitConverter.ToDouble(pos, 16) - 2200) < 200;
        await player.WaitUntilAsync(() => player.ViewsOfGoid(592).Any(IsMaraCentralBooth),
            "Mara Central hardline booth view", TimeSpan.FromSeconds(10));
        var booth = player.ViewsOfGoid(592).Last(IsMaraCentralBooth);

        int uploadCursor = player.World.RpcSnapshot().Count;
        player.SkipReceived();
        player.SendRpc($"80 c7 {MissionNpcId(booth)} 04 00");
        await player.WaitForRpcAsync("81 18 00 ?? 00 00 00 00");
        var uploadRpcs = player.World.RpcSnapshot().Skip(uploadCursor).ToArray();
        Check.That(uploadRpcs.Any(r => r.Bytes.SequenceEqual(WireFormat.FromHex("5f 03 00 01"))),
            "Genuine Mara Central booth upload removed bag slot 3");
        Check.That(!uploadRpcs.Any(r => ContainsDebugModalText(r.Bytes)),
            "Genuine booth upload emits zero debug modals");
        Check.Equal(0L, await db.LongAsync(
            $"SELECT COUNT(*) FROM inventory WHERE charId={player.CharId} AND slot=3"),
            "Bag slot 3 cleared after genuine booth upload");
    }

    private static async Task ObjectInteractionParity(ScenarioContext context)
    {
        var player = await context.AddPlayerAsync(new CharacterSeed("ObjInteractQA")
        {
            X = 17000, Y = 495, Z = 2300,
            Items = new[] { (3, ObjectInteractionParityBit, 2) },
            OwnedLoadedAbilities = new[] { ((ushort)2, (ushort)1) }
        });
        var friend = await context.AddPlayerAsync(new CharacterSeed("QAFriend")
        {
            X = 17120, Y = 495, Z = 2300,
            OwnedLoadedAbilities = new[] { ((ushort)2, (ushort)1) }
        });
        await player.EnterWorldAsync();
        await friend.EnterWorldAsync();
        await ProveObjectInteractionParityAsync(player, friend, context.Database);
    }
}
