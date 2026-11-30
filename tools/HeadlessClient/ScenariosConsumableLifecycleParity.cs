using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const int ConsumableOwnerX = 17000;
    public const int ConsumableFriendX = 17120;
    public const int ConsumableY = 495;
    public const int ConsumableZ = 2300;
    public const uint ConsumableHealthPillGoid = 2399u;
    public const ushort ConsumableHealthPillAbility = 190;
    public const byte ConsumableHealthPillSlot = 1;

    public static async Task ProveConsumableLifecycleParityAsync(HeadlessPlayer owner, HeadlessPlayer partner,
        ThrowawayDatabase db)
    {
        Check.Equal(1L, await db.LongAsync(
            $"SELECT COALESCE(SUM(count),0) FROM inventory WHERE charId={owner.CharId} AND slot={ConsumableHealthPillSlot} AND goid={ConsumableHealthPillGoid}"),
            "Owner starts with Health Pill 1.0 in bag slot 1");

        // 1. Partner opens a live trade window with owner -> owner receives 81 84.
        owner.SkipReceived();
        await HelperOpenTradeAsync(partner, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        // 2. While trading, right-click Use (80 c6) is refused without cast bar, cooldown, or item consumption.
        owner.SkipReceived();
        int cursor = owner.World.RpcSnapshot().Count;
        owner.SendRpc($"80 c6 {ConsumableHealthPillSlot:x2} 00");
        await owner.WaitForRpcAsync("80 ba be 00 00 00 6b 0a");
        await owner.WaitForTextAsync("You cannot use consumable items while trading.");
        var rightClickRefused = owner.World.RpcSnapshot().Skip(cursor).ToArray();
        Check.That(!rightClickRefused.Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xac),
            "Refused 80 c6 pill emits no cast bar");
        Check.That(!rightClickRefused.Any(r => r.Bytes.Length >= 1 && r.Bytes[0] is 0x5f or 0x69),
            "Refused 80 c6 pill does not remove or decrement bag item");

        // 3. Double-click / hotbar item path (80 b9 with bag slot) is equally refused while trading.
        owner.SkipReceived();
        cursor = owner.World.RpcSnapshot().Count;
        CastSweepItem(owner, ConsumableHealthPillAbility, ConsumableHealthPillSlot);
        await owner.WaitForRpcAsync("80 ba be 00 00 00 6b 0a");
        await owner.WaitForTextAsync("You cannot use consumable items while trading.");
        var doubleClickRefused = owner.World.RpcSnapshot().Skip(cursor).ToArray();
        Check.That(!doubleClickRefused.Any(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xac),
            "Refused 80 b9 pill emits no cast bar");
        Check.Equal(1L, await db.LongAsync(
            $"SELECT COALESCE(SUM(count),0) FROM inventory WHERE charId={owner.CharId} AND slot={ConsumableHealthPillSlot} AND goid={ConsumableHealthPillGoid}"),
            "Health Pill stays in bag slot 1 while trading");

        // 4. Cancel trade -> Health Pill 1.0 immediately casts and consumes cleanly (proving no 10 s cooldown wasted).
        owner.SkipReceived();
        await HelperCancelTradeAsync(partner);
        await owner.WaitForRpcAsync(TradeStatusCancelledPattern);

        owner.SkipReceived();
        owner.SendRpc($"80 c6 {ConsumableHealthPillSlot:x2} 00");
        await owner.WaitForRpcAsync("80 ac be 00");
        await owner.WaitForRpcAsync($"5f {ConsumableHealthPillSlot:x2} 00 01");
        Check.Equal(0L, await db.LongAsync(
            $"SELECT COUNT(*) FROM inventory WHERE charId={owner.CharId} AND slot={ConsumableHealthPillSlot} AND goid={ConsumableHealthPillGoid}"),
            "Health Pill consumed cleanly after trade ended");
        Check.Equal(0, owner.World.Problems.Count, "Owner consumable lifecycle framing clean");
        Check.Equal(0, partner.World.Problems.Count, "Partner consumable lifecycle framing clean");
    }

    private static async Task ConsumableLifecycleParity(ScenarioContext context)
    {
        var partner = await context.AddPlayerAsync(new CharacterSeed("QAFriend")
        {
            District = "sl", DistrictId = 1,
            X = ConsumableFriendX, Y = ConsumableY, Z = ConsumableZ,
            Info = 500
        });
        var owner = await context.AddPlayerAsync(new CharacterSeed("ConsumableOwner")
        {
            District = "sl", DistrictId = 1,
            X = ConsumableOwnerX, Y = ConsumableY, Z = ConsumableZ,
            Health = 250,
            Info = 1000,
            Items = new[] { ((int)ConsumableHealthPillSlot, ConsumableHealthPillGoid, 1) }
        });
        await partner.EnterWorldAsync();
        await owner.EnterWorldAsync();
        await ProveConsumableLifecycleParityAsync(owner, partner, context.Database);
    }
}
