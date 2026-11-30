using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class CollectorLifecycleParityMode : NativeQaMode
{
    private const int CsrX = Scenarios.CollectorAzunaX;
    private const int FriendX = Scenarios.CollectorFriendX;
    private const int Y = Scenarios.CollectorAzunaY;
    private const int Z = Scenarios.CollectorAzunaZ;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "collector-lifecycle-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET district='dt',districtId=2,x={CsrX},y={Y},z={Z},rotation=64,cash=1000 WHERE charId={Owner};",
            $"DELETE FROM inventory WHERE charId={Owner} AND slot BETWEEN 1 AND 96;",
            $"INSERT INTO inventory(charId,goid,slot,count,purity) VALUES ({Owner},{Scenarios.CollectorFunctionDataGoid},1,10,0);"
        },
        new[]
        {
            $"UPDATE characters SET district='dt',districtId=2,x={FriendX},y={Y},z={Z},rotation=192,cash=500 WHERE handle='{Friend}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Downtown Creston Heights museum beside Azuna: CSR ({CsrX},{Y},{Z}, 10 Function Data in bag slot 1) with {Friend} at ({FriendX},{Y},{Z}).",
            $"Step 1 (active trade blocks opening Azuna collector): Submit {{\"actor\":\"{Friend}\",\"action\":\"collector-lifecycle\",\"step\":\"open-trade\"}} -> CSR's Trade window opens (81 84). Click/use Azuna -> refused immediately ('You cannot use a collector while trading.'); Collector dialog does NOT open and 10 Function Data stay in bag slot 1.",
            $"Step 2 (cancel trade -> Azuna collector exchange succeeds): Click Cancel on Trade window (or submit {{\"actor\":\"{Friend}\",\"action\":\"collector-lifecycle\",\"step\":\"cancel-trade\"}}). Click/use Azuna -> Collector dialog opens (81 15/13/14); complete exchange -> succeeds (5f removes 10 Function Data, 5e adds Surveillance 48149, 81 17 00 00 00 00 01), 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        Check.Equal(10L, await db.LongAsync(
            $"SELECT COALESCE(SUM(count),0) FROM inventory WHERE charId={Owner} AND goid={Scenarios.CollectorFunctionDataGoid} AND slot<97"),
            "CSR starts with 10 Function Data in bag slot 1");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveCollectorLifecycleParityAsync(probe, friend, db);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for collector-lifecycle actions.");
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "open-trade" => Scenarios.HelperOpenTradeAsync(actor, "CSR_Tester", 50u),
            "cancel-trade" => Scenarios.HelperCancelTradeAsync(actor),
            _ => throw new ArgumentException("Use step open-trade or cancel-trade.")
        };
    }
}
