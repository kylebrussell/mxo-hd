using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class LootLifecycleParityMode : NativeQaMode
{
    private const int CsrX = 17000, DummyX = 17200, FriendX = 16900, Y = 495, Z = 2300;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "loot-lifecycle-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2, 17 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={Y},rotation=64,cash=1000 WHERE charId={Owner};",
            $"DELETE FROM inventory WHERE charId={Owner} AND slot BETWEEN 1 AND 96;"
        },
        new[]
        {
            $"UPDATE characters SET x={FriendX},y={Y},z={Z},rotation=64,cash=500 WHERE handle='{Friend}';"
        },
        testMobFixture: "atomic-corpse-take-all.csv",
        environmentOverrides: new()
        {
            ["MXO_AGGRO"] = "0",
            ["MXO_MOB_WANDER"] = "0",
            ["MXO_CORPSE_TAKE_ALL_QA"] = "1",
            ["MXO_MOB_CORPSE_SECONDS"] = "180"
        },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{Z}, 1,000 Info, empty bag) facing 1 HP Loot Test Dummy ({DummyX},{Y},{Z}), with {Friend} at ({FriendX},{Y},{Z}).",
            "Step 1 (kill dummy -> loot window opens): Right-click Loot Test Dummy -> Close Combat. Wait for its loot window (25 Info, Code Bit 1, Health Pill).",
            $"Step 2 (active trade blocks Take All): Submit {{\"actor\":\"{Friend}\",\"action\":\"loot-lifecycle\",\"step\":\"open-trade\"}} -> CSR's Trade window opens (81 84). Click Take All on the Loot window -> refused immediately ('You cannot loot while trading.'); loot window reopens with 25 Info & both items, personal Info stays 1,000, bag stays empty.",
            $"Step 3 (cancel trade -> Take All succeeds): Click Cancel on Trade window (or submit {{\"actor\":\"{Friend}\",\"action\":\"loot-lifecycle\",\"step\":\"cancel-trade\"}}). Click Take All on the Loot window -> succeeds (Info 1,000 -> 1,025, Code Bit 1 & Health Pill added to bag, 81 20 accepted), 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        string data = Path.Combine(context.RepositoryRoot!, "data");
        NavMesh.UseDirectory(Path.Combine(data, "navmesh"));
        foreach (int x in new[] { CsrX, DummyX, FriendX })
            Check.That(NavMesh.Locate(1, x, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at ({x},{Y},{Z})");
        Check.That(NavMesh.HasSightPath(1, CsrX, Y, Z, DummyX, Y, Z), "CSR has sight to Loot Test Dummy");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveLootLifecycleParityAsync(probe, friend, db, "Loot Test Dummy", directCloseCombat: true);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for loot-lifecycle actions.");
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "open-trade" => Scenarios.HelperOpenTradeAsync(actor, "CSR_Tester", 50u),
            "cancel-trade" => Scenarios.HelperCancelTradeAsync(actor),
            _ => throw new ArgumentException("Use step open-trade or cancel-trade.")
        };
    }
}
