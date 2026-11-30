using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const int CollectorAzunaX = -146195;
    public const int CollectorFriendX = -146100;
    public const int CollectorAzunaY = -54;
    public const int CollectorAzunaZ = 50682;
    public const uint CollectorFunctionDataGoid = 48150u;
    public const uint CollectorSurveillanceGoid = 48149u;

    public static async Task ProveCollectorLifecycleParityAsync(HeadlessPlayer owner, HeadlessPlayer partner,
        ThrowawayDatabase db)
    {
        Check.Equal(10L, await db.LongAsync(
            $"SELECT COALESCE(SUM(count),0) FROM inventory WHERE charId={owner.CharId} AND goid={CollectorFunctionDataGoid} AND slot<97"),
            "Owner starts with 10 Function Data");

        // 1. Partner opens a live trade window with owner -> owner receives 81 84.
        owner.SkipReceived();
        await HelperOpenTradeAsync(partner, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        // 2. While trading, clicking Azuna (80 c8 3d 03 90 28 01 00) is refused without opening collector UI.
        owner.SkipReceived();
        int cursor = owner.World.RpcSnapshot().Count;
        owner.SendRpc("80 c8 3d 03 90 28 01 00");
        await owner.WaitForTextAsync("You cannot use a collector while trading.");
        var openRefused = owner.World.RpcSnapshot().Skip(cursor).ToArray();
        Check.That(!openRefused.Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x81 && r.Bytes[1] is 0x15 or 0x13 or 0x14),
            "Refused collector open emits no 81 15/13/14 dialog records");

        // 3. Cancel trade -> Azuna collector dialog opens cleanly.
        owner.SkipReceived();
        await HelperCancelTradeAsync(partner);
        await owner.WaitForRpcAsync(TradeStatusCancelledPattern);

        owner.SkipReceived();
        owner.SendRpc("80 c8 3d 03 90 28 01 00");
        await owner.WaitForRpcAsync("81 15");
        await owner.WaitForRpcAsync("81 13");

        // 4. Partner opens trade while collector dialog is open -> Exchange (81 16) is refused and closes dialog (81 17 00).
        owner.SkipReceived();
        await HelperOpenTradeAsync(partner, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        owner.SkipReceived();
        owner.SendRpc("81 16 00 00 00");
        await owner.WaitForTextAsync("You cannot use a collector while trading.");
        await owner.WaitForRpcAsync("81 17 00 00 00 00 00");
        Check.Equal(10L, await db.LongAsync(
            $"SELECT COALESCE(SUM(count),0) FROM inventory WHERE charId={owner.CharId} AND goid={CollectorFunctionDataGoid} AND slot<97"),
            "Function Data untouched when exchange refused during trade");
        Check.Equal(0L, await db.LongAsync(
            $"SELECT COUNT(*) FROM inventory WHERE charId={owner.CharId} AND goid={CollectorSurveillanceGoid}"),
            "No Surveillance granted while trading");

        // 5. Cancel trade -> reopen Azuna and complete exchange cleanly.
        owner.SkipReceived();
        await HelperCancelTradeAsync(partner);
        await owner.WaitForRpcAsync(TradeStatusCancelledPattern);

        owner.SkipReceived();
        owner.SendRpc("80 c8 3d 03 90 28 01 00");
        await owner.WaitForRpcAsync("81 13");
        owner.SendRpc("81 16 00 00 00");
        await owner.WaitForRpcAsync("5f 01 00 01");
        await owner.WaitForRpcAsync("5e 01 00 15 bc 00 00");
        await owner.WaitForRpcAsync("81 17 00 00 00 00 01");

        Check.Equal(0L, await db.LongAsync(
            $"SELECT COUNT(*) FROM inventory WHERE charId={owner.CharId} AND goid={CollectorFunctionDataGoid} AND slot<97"),
            "Function Data consumed cleanly after trade ended");
        Check.Equal(1L, await db.LongAsync(
            $"SELECT COUNT(*) FROM inventory WHERE charId={owner.CharId} AND goid={CollectorSurveillanceGoid}"),
            "Surveillance granted after trade ended");
        Check.Equal(0, owner.World.Problems.Count, "Owner collector lifecycle framing clean");
        Check.Equal(0, partner.World.Problems.Count, "Partner collector lifecycle framing clean");
    }

    private static async Task CollectorLifecycleParity(ScenarioContext context)
    {
        var partner = await context.AddPlayerAsync(new CharacterSeed("QAFriend")
        {
            District = "dt", DistrictId = 2,
            X = CollectorFriendX, Y = CollectorAzunaY, Z = CollectorAzunaZ,
            Info = 500
        });
        var owner = await context.AddPlayerAsync(new CharacterSeed("CollectorOwner")
        {
            District = "dt", DistrictId = 2,
            X = CollectorAzunaX, Y = CollectorAzunaY, Z = CollectorAzunaZ,
            Info = 1000,
            Items = new[] { (1, CollectorFunctionDataGoid, 10) }
        });
        await partner.EnterWorldAsync();
        await owner.EnterWorldAsync();
        await ProveCollectorLifecycleParityAsync(owner, partner, context.Database);
    }
}
