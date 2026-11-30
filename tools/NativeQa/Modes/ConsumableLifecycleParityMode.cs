using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class ConsumableLifecycleParityMode : NativeQaMode
{
    private const int CsrX = Scenarios.ConsumableOwnerX;
    private const int FriendX = Scenarios.ConsumableFriendX;
    private const int Y = Scenarios.ConsumableY;
    private const int Z = Scenarios.ConsumableZ;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "consumable-lifecycle-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 1 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET district='sl',districtId=1,x={CsrX},y={Y},z={Z},rotation=64,healthC=250,healthM=500,cash=1000 WHERE charId={Owner};",
            $"DELETE FROM inventory WHERE charId={Owner} AND slot BETWEEN 1 AND 96;",
            $"INSERT INTO inventory(charId,goid,slot,count,purity) VALUES ({Owner},{Scenarios.ConsumableHealthPillGoid},{Scenarios.ConsumableHealthPillSlot},1,0);"
        },
        new[]
        {
            $"UPDATE characters SET district='sl',districtId=1,x={FriendX},y={Y},z={Z},rotation=192,cash=500 WHERE handle='{Friend}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Mara Central ({CsrX},{Y},{Z}): CSR starts at 250/500 HP with Health Pill 1.0 (2399) in bag slot 1; {Friend} is beside CSR at ({FriendX},{Y},{Z}).",
            $"Step 1 (active trade blocks consumable use): Submit {{\"actor\":\"{Friend}\",\"action\":\"consumable-lifecycle\",\"step\":\"open-trade\"}} -> CSR's Trade window opens (81 84). Open Inventory (I) and right-click Health Pill 1.0 -> Use (or double-click it) -> refused immediately ('You cannot use consumable items while trading.', 80 ba be 00 00 00 6b 0a); no cast bar (80 ac), Health Pill stays in bag slot 1.",
            $"Step 2 (cancel trade -> consumable succeeds immediately): Click Cancel on Trade window (or submit {{\"actor\":\"{Friend}\",\"action\":\"consumable-lifecycle\",\"step\":\"cancel-trade\"}}). Immediately right-click Health Pill 1.0 -> Use (or double-click it) -> casts cleanly (80 ac be 00), removes pill from bag slot 1 (5f 01 00 01), and heals HP (no cooldown was wasted during refusal); 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        Check.Equal(1L, await db.LongAsync(
            $"SELECT COALESCE(SUM(count),0) FROM inventory WHERE charId={Owner} AND slot={Scenarios.ConsumableHealthPillSlot} AND goid={Scenarios.ConsumableHealthPillGoid}"),
            "CSR starts with Health Pill 1.0 in bag slot 1");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveConsumableLifecycleParityAsync(probe, friend, db);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for consumable-lifecycle actions.");
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "open-trade" => Scenarios.HelperOpenTradeAsync(actor, "CSR_Tester", 50u),
            "cancel-trade" => Scenarios.HelperCancelTradeAsync(actor),
            _ => throw new ArgumentException("Use step open-trade or cancel-trade.")
        };
    }
}
