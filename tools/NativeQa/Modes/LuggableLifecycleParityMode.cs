using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class LuggableLifecycleParityMode : NativeQaMode
{
    private const int CsrX = Scenarios.LuggableOwnerX;
    private const int FriendX = Scenarios.LuggableFriendX;
    private const int Y = Scenarios.LuggableY;
    private const int Z = Scenarios.LuggableZ;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "luggable-lifecycle-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 1 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET district='sl',districtId=1,level=50,x={CsrX},y={Y},z={Z},rotation=64,cash=1000 WHERE charId={Owner};",
            $"DELETE FROM inventory WHERE charId={Owner} AND slot BETWEEN 1 AND 96;",
            $"INSERT INTO inventory(charId,goid,slot,count,purity) VALUES ({Owner},{Scenarios.LuggableTapGoid},{Scenarios.LuggableBagSlot},1,0);"
        },
        new[]
        {
            $"UPDATE characters SET district='sl',districtId=1,x={FriendX},y={Y},z={Z},rotation=192,cash=500 WHERE handle='{Friend}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Mara street NAV ({CsrX},{Y},{Z}): CSR starts with Datamine Tap 1 (47276) in bag slot 1; {Friend} is beside CSR at ({FriendX},{Y},{Z}).",
            $"Step 1 (active trade blocks luggable drop): Submit {{\"actor\":\"{Friend}\",\"action\":\"luggable-lifecycle\",\"step\":\"open-trade\"}} -> CSR's Trade window opens (81 84). Open Inventory (I) and drag Datamine Tap 1 from bag slot 1 onto the street -> refused immediately ('You cannot drop luggables while trading.', 65 01 00 01 00 00); cursor clears, Tap stays in bag slot 1, no ground object appears.",
            $"Step 2 (cancel trade -> drop succeeds): Click Cancel on Trade window (or submit {{\"actor\":\"{Friend}\",\"action\":\"luggable-lifecycle\",\"step\":\"cancel-trade\"}}). Drag Datamine Tap 1 from bag slot 1 onto the street -> succeeds (5f 01 00 01) and spawns the ground Tap (step aside/turn slightly if it lands under CSR, staying within 1 m).",
            $"Step 3 (active trade blocks luggable pickup): Submit {{\"actor\":\"{Friend}\",\"action\":\"luggable-lifecycle\",\"step\":\"open-trade\"}} -> Trade window opens (81 84). Click/select Take radial on the ground Tap -> refused immediately ('You cannot pick up luggables while trading.'); Tap stays on the street and bag stays empty.",
            $"Step 4 (cancel trade -> pickup succeeds): Click Cancel on Trade window (or submit step 'cancel-trade'). Select Take radial on the ground Tap -> succeeds cleanly (5e 01 00 ac b8 00 00), ground object disappears, Tap returns to bag slot 1; 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        Check.Equal(1L, await db.LongAsync(
            $"SELECT COALESCE(SUM(count),0) FROM inventory WHERE charId={Owner} AND slot={Scenarios.LuggableBagSlot} AND goid={Scenarios.LuggableTapGoid}"),
            "CSR starts with Datamine Tap 1 in bag slot 1");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveLuggableLifecycleParityAsync(probe, friend, db);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for luggable-lifecycle actions.");
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "open-trade" => Scenarios.HelperOpenTradeAsync(actor, "CSR_Tester", 50u),
            "cancel-trade" => Scenarios.HelperCancelTradeAsync(actor),
            _ => throw new ArgumentException("Use step open-trade or cancel-trade.")
        };
    }
}
