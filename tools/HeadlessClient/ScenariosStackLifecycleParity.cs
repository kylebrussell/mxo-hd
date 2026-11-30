using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const int StackOwnerX = 17000;
    public const int StackFriendX = 17120;
    public const int StackY = 495;
    public const int StackZ = 6400;
    public const uint StackCodeBitGoid = 7332u;

    public static async Task ProveStackLifecycleParityAsync(HeadlessPlayer owner, HeadlessPlayer partner,
        ThrowawayDatabase db)
    {
        const string slotOneSix = "69 01 01 00 00 00 14 00 00 00";
        const string slotOneTen = "69 01 01 00 00 00 24 00 00 00";
        const string slotTwoFour = "5e 02 00 a4 1c 00 00 00 00 0c 0c 01";
        const string slotTwoRemoved = "5f 02 00 01";

        Check.Equal(10L, await StackCountAsync(db, owner.CharId, 1), "Owner starts with Code Bit 1 x10 in bag slot 1");
        Check.Equal(0L, await StackCountAsync(db, owner.CharId, 2), "Bag slot 2 starts empty");

        // 1. Partner opens trade -> Split Quantity (68 01 02 04 00 00 00 00) is refused with 65 01 00 01 00 00 slot reset.
        owner.SkipReceived();
        await HelperOpenTradeAsync(partner, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        owner.SkipReceived();
        int cursor = owner.World.RpcSnapshot().Count;
        owner.SendRpc("68 01 02 04 00 00 00 00");
        await owner.WaitForRpcAsync("65 01 00 01 00 00");
        await owner.WaitForTextAsync("You cannot split stacks while trading.");
        var splitRefused = owner.World.RpcSnapshot().Skip(cursor).ToArray();
        Check.That(!splitRefused.Any(r => r.Bytes.Length >= 1 && r.Bytes[0] is 0x5e or 0x5f or 0x69),
            "Refused split emits no stack add/remove/count records");
        Check.Equal(10L, await StackCountAsync(db, owner.CharId, 1), "Slot 1 stays x10 during active trade");
        Check.Equal(0L, await StackCountAsync(db, owner.CharId, 2), "Slot 2 stays empty during active trade");

        // 2. Cancel trade -> Split Quantity succeeds cleanly (slot 1 x6, slot 2 x4).
        owner.SkipReceived();
        await HelperCancelTradeAsync(partner);
        await owner.WaitForRpcAsync(TradeStatusCancelledPattern);

        owner.SkipReceived();
        owner.SendRpc("68 01 02 04 00 00 00 00");
        await owner.WaitForRpcAsync(slotOneSix);
        await owner.WaitForRpcAsync(slotTwoFour);
        Check.Equal(6L, await StackCountAsync(db, owner.CharId, 1), "Slot 1 updated to x6 after split");
        Check.Equal(4L, await StackCountAsync(db, owner.CharId, 2), "Slot 2 created with x4 after split");

        // 3. Reopen trade -> Merge Stacks (67 02 00 01 00 00) is refused with 65 02 00 02 00 00 slot reset.
        owner.SkipReceived();
        await HelperOpenTradeAsync(partner, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        owner.SkipReceived();
        cursor = owner.World.RpcSnapshot().Count;
        owner.SendRpc("67 02 00 01 00 00");
        await owner.WaitForRpcAsync("65 02 00 02 00 00");
        await owner.WaitForTextAsync("You cannot merge stacks while trading.");
        var mergeRefused = owner.World.RpcSnapshot().Skip(cursor).ToArray();
        Check.That(!mergeRefused.Any(r => r.Bytes.Length >= 1 && r.Bytes[0] is 0x5e or 0x5f or 0x69),
            "Refused merge emits no stack add/remove/count records");
        Check.Equal(6L, await StackCountAsync(db, owner.CharId, 1), "Slot 1 stays x6 during active trade");
        Check.Equal(4L, await StackCountAsync(db, owner.CharId, 2), "Slot 2 stays x4 during active trade");

        // 4. Cancel trade -> Merge Stacks succeeds cleanly (slot 1 x10, slot 2 removed).
        owner.SkipReceived();
        await HelperCancelTradeAsync(partner);
        await owner.WaitForRpcAsync(TradeStatusCancelledPattern);

        owner.SkipReceived();
        owner.SendRpc("67 02 00 01 00 00");
        await owner.WaitForRpcAsync(slotOneTen);
        await owner.WaitForRpcAsync(slotTwoRemoved);
        Check.Equal(10L, await StackCountAsync(db, owner.CharId, 1), "Slot 1 restored to x10 after merge");
        Check.Equal(0L, await StackCountAsync(db, owner.CharId, 2), "Slot 2 cleared after merge");
        Check.Equal(0, owner.World.Problems.Count, "Owner stack lifecycle framing clean");
        Check.Equal(0, partner.World.Problems.Count, "Partner stack lifecycle framing clean");
    }

    private static Task<long> StackCountAsync(ThrowawayDatabase db, uint charId, int slot) =>
        db.LongAsync($"SELECT COALESCE(SUM(GREATEST(count,1)),0) FROM inventory WHERE charId={charId} AND slot={slot} AND goid={StackCodeBitGoid}");

    private static async Task StackLifecycleParity(ScenarioContext context)
    {
        var partner = await context.AddPlayerAsync(new CharacterSeed("QAFriend")
        {
            District = "sl", DistrictId = 1,
            X = StackFriendX, Y = StackY, Z = StackZ,
            Info = 500
        });
        var owner = await context.AddPlayerAsync(new CharacterSeed("StackOwner")
        {
            District = "sl", DistrictId = 1,
            X = StackOwnerX, Y = StackY, Z = StackZ,
            Info = 1000,
            Items = new[] { (1, StackCodeBitGoid, 10) }
        });
        await partner.EnterWorldAsync();
        await owner.EnterWorldAsync();
        await ProveStackLifecycleParityAsync(owner, partner, context.Database);
    }
}
