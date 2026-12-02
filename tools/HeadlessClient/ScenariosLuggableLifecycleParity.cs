using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const int LuggableOwnerX = 17000;
    public const int LuggableFriendX = 17120;
    public const int LuggableY = 495;
    public const int LuggableZ = 6400;
    public const uint LuggableTapGoid = 47276u;
    public const byte LuggableBagSlot = 1;

    public static async Task ProveLuggableLifecycleParityAsync(HeadlessPlayer owner, HeadlessPlayer partner,
        ThrowawayDatabase db)
    {
        // Wait for the first visibility pass so DataMining.Check creates world_luggables before querying it.
        await owner.WaitForViewNamedAsync(partner.Handle);
        Check.Equal(1L, await db.LongAsync(
            $"SELECT COALESCE(SUM(count),0) FROM inventory WHERE charId={owner.CharId} AND slot={LuggableBagSlot} AND goid={LuggableTapGoid}"),
            "Owner starts with Datamine Tap 1 in bag slot 1");
        Check.Equal(0L, await db.LongAsync(
            $"SELECT COUNT(*) FROM world_luggables WHERE district=1 AND goid={LuggableTapGoid}"),
            "No ground Datamine Tap before drop");

        // 1. Partner opens a live trade window with owner -> owner receives 81 84.
        owner.SkipReceived();
        await HelperOpenTradeAsync(partner, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        // 2. While trading, dropping the luggable (5c 01 00 01) is refused with 65 01 00 01 00 00 slot reset.
        owner.SkipReceived();
        owner.SendRpc($"5c {LuggableBagSlot:x2} 00 01");
        await owner.WaitForRpcAsync($"65 {LuggableBagSlot:x2} 00 {LuggableBagSlot:x2} 00 00");
        await owner.WaitForTextAsync("You cannot drop luggables while trading.");
        Check.Equal(1L, await db.LongAsync(
            $"SELECT COALESCE(SUM(count),0) FROM inventory WHERE charId={owner.CharId} AND slot={LuggableBagSlot} AND goid={LuggableTapGoid}"),
            "Refused drop keeps luggable in bag slot 1");
        Check.Equal(0L, await db.LongAsync(
            $"SELECT COUNT(*) FROM world_luggables WHERE district=1 AND goid={LuggableTapGoid}"),
            "Refused drop writes no ground luggable");
        Check.Equal(0, owner.ViewsOfGoid((int)LuggableTapGoid).Count, "Refused drop spawns no ground view");

        // 3. Cancel trade -> drop succeeds cleanly and spawns ground luggable.
        owner.SkipReceived();
        await HelperCancelTradeAsync(partner);
        await owner.WaitForRpcAsync(TradeStatusCancelledPattern);

        owner.SkipReceived();
        owner.SendRpc($"5c {LuggableBagSlot:x2} 00 01");
        await owner.WaitForRpcAsync($"5f {LuggableBagSlot:x2} 00 01");
        await owner.WaitUntilAsync(() => owner.ViewsOfGoid((int)LuggableTapGoid).Count == 1,
            "Ground luggable view spawns after drop", HeadlessPlayer.DefaultTimeout);
        var dropped = owner.ViewsOfGoid((int)LuggableTapGoid).Single();
        Check.Equal(1L, await db.LongAsync(
            $"SELECT COUNT(*) FROM world_luggables WHERE district=1 AND goid={LuggableTapGoid}"),
            "Dropped luggable persisted on street");

        // 4. Reopen trade -> Take radial (80 c7 <handle> 04 00) is refused without moving luggable to bag.
        owner.SkipReceived();
        await HelperOpenTradeAsync(partner, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        owner.SkipReceived();
        string take = $"80 c7 {MissionNpcId(dropped)} 04 00";
        owner.SendRpc(take);
        await owner.WaitForTextAsync("You cannot pick up luggables while trading.");
        Check.Equal(1L, await db.LongAsync(
            $"SELECT COUNT(*) FROM world_luggables WHERE district=1 AND goid={LuggableTapGoid}"),
            "Refused pickup keeps luggable on street");
        Check.Equal(0L, await db.LongAsync(
            $"SELECT COUNT(*) FROM inventory WHERE charId={owner.CharId} AND goid={LuggableTapGoid}"),
            "Refused pickup adds nothing to bag");

        // 5. Cancel trade -> Take radial succeeds cleanly and returns luggable to bag slot 1.
        owner.SkipReceived();
        await HelperCancelTradeAsync(partner);
        await owner.WaitForRpcAsync(TradeStatusCancelledPattern);

        owner.SkipReceived();
        owner.SendRpc(take);
        await owner.WaitForRpcAsync($"5e {LuggableBagSlot:x2} 00 ac b8 00 00");
        await owner.WaitForViewUpdateAsync(1, $"01 01 00 {Le(dropped.ViewId)}");
        Check.Equal(0L, await db.LongAsync(
            $"SELECT COUNT(*) FROM world_luggables WHERE district=1 AND goid={LuggableTapGoid}"),
            "Picked-up luggable removed from street");
        Check.Equal(1L, await db.LongAsync(
            $"SELECT COALESCE(SUM(count),0) FROM inventory WHERE charId={owner.CharId} AND slot={LuggableBagSlot} AND goid={LuggableTapGoid}"),
            "Picked-up luggable returned to bag slot 1");
        Check.Equal(0, owner.World.Problems.Count, "Owner luggable lifecycle framing clean");
        Check.Equal(0, partner.World.Problems.Count, "Partner luggable lifecycle framing clean");
    }

    private static async Task LuggableLifecycleParity(ScenarioContext context)
    {
        var partner = await context.AddPlayerAsync(new CharacterSeed("QAFriend")
        {
            District = "sl", DistrictId = 1,
            X = LuggableFriendX, Y = LuggableY, Z = LuggableZ,
            Info = 500
        });
        var owner = await context.AddPlayerAsync(new CharacterSeed("LuggableOwner")
        {
            District = "sl", DistrictId = 1,
            X = LuggableOwnerX, Y = LuggableY, Z = LuggableZ,
            Level = 50,
            Info = 1000,
            Items = new[] { ((int)LuggableBagSlot, LuggableTapGoid, 1) }
        });
        await partner.EnterWorldAsync();
        await owner.EnterWorldAsync();
        await ProveLuggableLifecycleParityAsync(owner, partner, context.Database);
    }
}
