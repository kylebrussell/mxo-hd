using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const uint BoothLifecycleParityBit = 7333u;

    public static async Task ProveBoothLifecycleParityAsync(HeadlessPlayer owner, HeadlessPlayer partner,
        ThrowawayDatabase db)
    {
        bool IsFixtureBooth(ViewCreation view) => view.Attributes.TryGetValue("Position", out var position) &&
            Math.Abs(BitConverter.ToDouble(position) - 17000) < 10 &&
            Math.Abs(BitConverter.ToDouble(position, 16) - 2300) < 300;
        await owner.WaitUntilAsync(() => owner.ViewsOfGoid(HardlineBooths.PhoneBoothType).Any(IsFixtureBooth),
            "Mara Central booth", TimeSpan.FromSeconds(10));
        var booth = owner.ViewsOfGoid(HardlineBooths.PhoneBoothType).Last(IsFixtureBooth);

        // 1. Partner opens a live trade window with owner -> owner receives 81 84.
        owner.SkipReceived();
        await HelperOpenTradeAsync(partner, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        // 2. While trading, booth Upload (04) is refused with chat + 81 18 InvalidTransaction and zero bag/archive mutation.
        owner.SkipReceived();
        int cursor = owner.World.RpcSnapshot().Count;
        owner.SendRpc($"80 c7 {MissionNpcId(booth)} 04 00");
        await owner.WaitForTextAsync("You cannot upload code while trading.");
        await owner.WaitForRpcAsync("81 18 00 00 9c 02 00 0c");
        var refused = owner.World.RpcSnapshot().Skip(cursor).ToArray();
        Check.That(!refused.Any(rpc => rpc.Bytes[0] is 0x5e or 0x5f or 0x69),
            "Refused booth upload emits no bag or archive updates");
        Check.Equal(2L, await db.LongAsync(
            $"SELECT COALESCE(SUM(GREATEST(count,1)),0) FROM inventory WHERE charId={owner.CharId} AND slot=3 AND goid={BoothLifecycleParityBit}"),
            "Code Bit stack remains in bag slot 3 while trading blocks upload");

        // 3. Cancel trade -> booth Upload (04) succeeds cleanly, clearing bag slot 3 into archive.
        owner.SkipReceived();
        await HelperCancelTradeAsync(partner);
        await owner.WaitForRpcAsync(TradeStatusCancelledPattern);

        owner.SkipReceived();
        owner.SendRpc($"80 c7 {MissionNpcId(booth)} 04 00");
        await owner.WaitForRpcAsync("5f 03 00 01");
        await owner.WaitForRpcAsync("81 18 00 ?? 00 00 00 00");
        Check.Equal(0L, await db.LongAsync(
            $"SELECT COUNT(*) FROM inventory WHERE charId={owner.CharId} AND slot=3 AND goid={BoothLifecycleParityBit}"),
            "Code Bit bag slot 3 uploaded after trade ended");

        // 4. Reopen trade -> owner exits to Loading Area at booth -> partner immediately gets trade cancellation (81 87)
        //    and is not left stuck in an orphaned trade session.
        ushort initialOwnerViewId = partner.World.CreationSnapshot().Last(v => v.Name == owner.Handle).ViewId;
        owner.SkipReceived();
        await HelperOpenTradeAsync(partner, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        owner.SkipReceived();
        partner.SkipReceived();
        owner.SendRpc($"80 c7 {MissionNpcId(booth)} 05 00");
        await owner.WaitForRpcAsync("80 fb");
        owner.SendRpc("80 fc 01");
        await owner.WaitForRpcAsync("80 fd 00 00 00 00 01 00");
        owner.SendRpc("80 fe 01");
        await partner.WaitForTextAsync("Trade cancelled: your partner left the district.");
        await partner.WaitForRpcAsync(TradeStatusAbortedPattern);
        await owner.WaitForRpcAsync("81 07");

        // 5. Complete Loading Area entry and return to Mara Central (hardline 152, district 1), then verify trade reopens cleanly.
        owner.SendRpc("81 08 00 00 00 00");
        await owner.WaitForLoadingAreaAsync();
        owner.World.SendRpcs(WireFormat.FromHex($"6c {Le(1u)} {Le(0u)}"), WireFormat.FromHex("05"));
        await owner.WaitForRpcAsync($"6d {Le(1u)}");

        long laLife = owner.World.CurrentOwnViewLife().Life;
        owner.SkipReceived();
        owner.SendRpc($"80 ff {Le(1u)} {Le(152u)}");
        await owner.WaitForRpcAsync("81 07");
        owner.SendRpc("81 08 00 00 00 00");
        await owner.WaitForRpcAsync($"06 0e 00 {Le(1u)}");
        owner.SendRpc("05");
        await owner.WaitUntilAsync(() =>
        {
            var life = owner.World.CurrentOwnViewLife();
            return life.Life != laLife && life.OwnViewReady;
        }, "fresh own view after LA return to Mara Central", TimeSpan.FromSeconds(20));
        owner.SendRpc("0c 01");

        // Partner sees owner's fresh returned view and can start a fresh trade (no stale session left behind).
        await partner.WaitUntilAsync(() =>
            partner.World.CreationSnapshot().Any(v => v.Name == owner.Handle && v.ViewId != initialOwnerViewId),
            "fresh returned owner view on partner", TimeSpan.FromSeconds(10));
        var returnedTarget = partner.World.CreationSnapshot().Last(v => v.Name == owner.Handle);
        owner.SkipReceived();
        partner.SkipReceived();
        partner.SendRpc($"81 82 {Le(returnedTarget.ViewId)} {returnedTarget.SpawnId:x2} 00 01 {Le(25u)} 6b 00");
        await partner.WaitForRpcAsync("81 83 0f 00 00 00 00 00");
        await owner.WaitForRpcAsync("81 84");
        owner.SkipReceived();
        await HelperCancelTradeAsync(partner);
        await owner.WaitForRpcAsync(TradeStatusCancelledPattern);

        Check.Equal(0, owner.World.Problems.Count, "Owner booth lifecycle framing clean");
        Check.Equal(0, partner.World.Problems.Count, "Partner booth lifecycle framing clean");
    }

    private static async Task BoothLifecycleParity(ScenarioContext context)
    {
        var partner = await context.AddPlayerAsync(new CharacterSeed("QAFriend") { X = 17120, Y = 495, Z = 2300, Info = 500 });
        var owner = await context.AddPlayerAsync(new CharacterSeed("BoothOwner")
        {
            X = 17000,
            Y = 495,
            Z = 2300,
            Rotation = 0,
            Info = 1000,
            Items = new[] { (3, BoothLifecycleParityBit, 2) }
        });
        await partner.EnterWorldAsync();
        await owner.EnterWorldAsync();
        await ProveBoothLifecycleParityAsync(owner, partner, context.Database);
    }
}
