using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class TradeLifecycleParityMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, FarX = 21120, Y = 495, Z = 2300;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "trade-lifecycle-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={Y},rotation=64,cash=500 WHERE charId={Owner};"
        },
        new[]
        {
            $"UPDATE characters SET x={FriendX},y={Y},z={Z},rotation=192,cash=500 WHERE handle='{Friend}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{Z}) facing {Friend} ({FriendX},{Y},{Z}).",
            $"Submit {{\"actor\":\"{Friend}\",\"action\":\"trade-lifecycle\",\"step\":\"open\"}} -> confirm CSR's stock Trade window pops open with {Friend} offering 50 Info (81 84).",
            $"Submit {{\"actor\":\"{Friend}\",\"action\":\"trade-lifecycle\",\"step\":\"walk-away\"}} -> {Friend} moves 40 m away (beyond 30 m limit); confirm CSR's Trade window closes automatically (81 87 23 00 00 0e) and chat prints 'Trade cancelled: you are too far apart.'",
            $"Submit {{\"actor\":\"{Friend}\",\"action\":\"trade-lifecycle\",\"step\":\"return-and-open\"}} -> confirm CSR's Trade window opens cleanly again (proving aborted session was cleaned up). Click Cancel in CSR's Trade window, then submit step \"verify-cancelled\" to confirm {Friend} receives 81 87 1b 00 00 8e."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (int x in new[] { CsrX, FriendX })
            Check.That(NavMesh.Locate(1, x, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{Z}");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveTradeLifecycleParityAsync(probe, friend);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for trade-lifecycle actions.");
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "open" => Scenarios.HelperOpenTradeAsync(actor, "CSR_Tester", 50u),
            "walk-away" => Scenarios.HelperWalkAwayAbortTradeAsync(actor, FarX, Y, Z),
            "return-and-open" => Scenarios.HelperReturnAndReopenTradeAsync(actor, "CSR_Tester", FriendX, Y, Z, 50u),
            "verify-cancelled" => Scenarios.HelperVerifyTradeCancelledAsync(actor),
            _ => throw new ArgumentException("Use step open, walk-away, return-and-open, or verify-cancelled.")
        };
    }
}
