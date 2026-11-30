using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class BoothLifecycleParityMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, Y = 495, Z = 2300;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "booth-lifecycle-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={Y},rotation=0,cash=1000 WHERE charId={Owner};",
            $"DELETE FROM inventory WHERE charId={Owner} AND slot=3;",
            $"INSERT INTO inventory(charId,goid,slot,purity,count,created) VALUES({Owner},{Scenarios.BoothLifecycleParityBit},3,0,2,NOW());"
        },
        new[]
        {
            $"UPDATE characters SET x={FriendX},y={Y},z={Z},rotation=192,cash=500 WHERE handle='{Friend}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{Z}, 2 Code Bits in bag slot 3) facing north toward Mara Central hardline booth 152, with {Friend} at ({FriendX},{Y},{Z}).",
            $"Step 1 (active trade blocks booth Upload): Submit {{\"actor\":\"{Friend}\",\"action\":\"booth-lifecycle\",\"step\":\"open-trade\"}} -> CSR's Trade window opens (81 84). Right-click the Mara Central hardline booth -> Upload -> refused immediately ('You cannot upload code while trading.', 81 18 InvalidTransaction); Code Bits stay in bag slot 3.",
            $"Step 2 (cancel trade -> booth Upload succeeds): Click Cancel on Trade window (or submit {{\"actor\":\"{Friend}\",\"action\":\"booth-lifecycle\",\"step\":\"cancel-trade\"}}). Right-click the Mara Central hardline booth -> Upload -> succeeds (5f removes bag slot 3, 81 18 status 00 00 00 00).",
            $"Step 3 (Exit to Loading Area cleanly cancels active trade for both sides): Submit {{\"actor\":\"{Friend}\",\"action\":\"booth-lifecycle\",\"step\":\"open-trade\"}} -> Trade opens (81 84). Right-click booth -> Loading Area -> Confirm -> CSR immediately receives 'Trade cancelled: you left the district.' + 81 87 StatusCancelled (closing CSR's Secure Trade window before LA transition) AND {Friend} receives 'Trade cancelled: your partner left the district.' + 81 87 StatusAborted. Return to Mara Central -> Secure Trade window is GONE (not stuck open), 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (int x in new[] { CsrX, FriendX })
            Check.That(NavMesh.Locate(1, x, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{Z}");

        Check.Equal(2L, await db.LongAsync(
            $"SELECT COALESCE(SUM(GREATEST(count,1)),0) FROM inventory WHERE charId={Owner} AND slot=3 AND goid={Scenarios.BoothLifecycleParityBit}"),
            "CSR starts with 2 Code Bits in bag slot 3");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveBoothLifecycleParityAsync(probe, friend, db);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for booth-lifecycle actions.");
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "open-trade" => Scenarios.HelperOpenTradeAsync(actor, "CSR_Tester", 50u),
            "cancel-trade" => Scenarios.HelperCancelTradeAsync(actor),
            _ => throw new ArgumentException("Use step open-trade or cancel-trade.")
        };
    }
}
