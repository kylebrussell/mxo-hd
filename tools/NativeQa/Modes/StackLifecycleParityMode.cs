using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class StackLifecycleParityMode : NativeQaMode
{
    private const int CsrX = Scenarios.StackOwnerX;
    private const int FriendX = Scenarios.StackFriendX;
    private const int Y = Scenarios.StackY;
    private const int Z = Scenarios.StackZ;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "stack-lifecycle-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 1 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET district='sl',districtId=1,x={CsrX},y={Y},z={Z},rotation=64,cash=1000 WHERE charId={Owner};",
            $"DELETE FROM inventory WHERE charId={Owner} AND slot BETWEEN 1 AND 96;",
            $"INSERT INTO inventory(charId,goid,slot,count,purity) VALUES ({Owner},{Scenarios.StackCodeBitGoid},1,10,0);"
        },
        new[]
        {
            $"UPDATE characters SET district='sl',districtId=1,x={FriendX},y={Y},z={Z},rotation=192,cash=500 WHERE handle='{Friend}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Mara street NAV ({CsrX},{Y},{Z}): CSR starts with Code Bit 1 x10 in bag slot 1 and empty bag slot 2; {Friend} is beside CSR at ({FriendX},{Y},{Z}).",
            $"Step 1 (active trade blocks stack split): Submit {{\"actor\":\"{Friend}\",\"action\":\"stack-lifecycle\",\"step\":\"open-trade\"}} -> CSR's Trade window opens (81 84). Open Inventory (I), right-click bag slot 1 -> Split Quantity... -> 4 -> OK -> click empty bag slot 2 -> refused immediately ('You cannot split stacks while trading.', 65 01 00 01 00 00); cursor clears, bag slot 1 stays x10, bag slot 2 stays empty.",
            $"Step 2 (cancel trade -> stack split succeeds): Click Cancel on Trade window (or submit {{\"actor\":\"{Friend}\",\"action\":\"stack-lifecycle\",\"step\":\"cancel-trade\"}}). Repeat Split Quantity 4 from bag slot 1 into bag slot 2 -> succeeds cleanly (slot 1 becomes x6 via 69 01, slot 2 becomes x4 via 5e).",
            $"Step 3 (active trade blocks stack merge): Submit {{\"actor\":\"{Friend}\",\"action\":\"stack-lifecycle\",\"step\":\"open-trade\"}} -> Trade window opens (81 84). Left-drag bag slot 2 (x4) onto bag slot 1 (x6) -> refused immediately ('You cannot merge stacks while trading.', 65 02 00 02 00 00); cursor clears, slot 1 stays x6 and slot 2 stays x4.",
            $"Step 4 (cancel trade -> stack merge succeeds): Click Cancel on Trade window (or submit step 'cancel-trade'). Left-drag bag slot 2 onto bag slot 1 -> merges cleanly (slot 1 becomes x10 via 69 01, slot 2 clears via 5f 02 00 01); 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        Check.Equal(10L, await db.LongAsync(
            $"SELECT COALESCE(SUM(GREATEST(count,1)),0) FROM inventory WHERE charId={Owner} AND slot=1 AND goid={Scenarios.StackCodeBitGoid}"),
            "CSR starts with Code Bit 1 x10 in bag slot 1");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveStackLifecycleParityAsync(probe, friend, db);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for stack-lifecycle actions.");
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "open-trade" => Scenarios.HelperOpenTradeAsync(actor, "CSR_Tester", 50u),
            "cancel-trade" => Scenarios.HelperCancelTradeAsync(actor),
            _ => throw new ArgumentException("Use step open-trade or cancel-trade.")
        };
    }
}
