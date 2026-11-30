using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class InventoryRecycleParityMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, Y = 495, Z = 2300;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "inventory-recycle-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={Y},rotation=64,cash=1000 WHERE charId={Owner};",
            $"DELETE FROM inventory WHERE charId={Owner} AND slot IN (11,12,13);",
            $"INSERT INTO inventory (charId,goid,slot,count,purity) VALUES ({Owner},11666,11,1,0),({Owner},7332,12,8,0);"
        },
        new[]
        {
            $"UPDATE characters SET x={FriendX},y={Y},z={Z},rotation=192,cash=500 WHERE handle='{Friend}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{Z}, 1,000 Info, shirt in bag slot 11, 8 Code Bits in bag slot 12) facing {Friend} ({FriendX},{Y},{Z}).",
            $"Step 1 (active trade blocks recycle & move): Submit {{\"actor\":\"{Friend}\",\"action\":\"inventory-recycle\",\"step\":\"open-trade\"}} -> CSR's Trade window opens (81 84). Open Inventory (I), select the shirt in slot 11 and click Recycle -> confirm (5d 0b 00 01 01) -> expect 'You cannot recycle items while trading.' immediately; shirt stays in slot 11 and Info stays 1,000. Drag the shirt to an empty bag slot -> snaps back with 'You cannot move inventory items while trading.'",
            $"Step 2 (cancel trade & stationary recycle flush): Click Cancel on the Trade window (or submit {{\"actor\":\"{Friend}\",\"action\":\"inventory-recycle\",\"step\":\"cancel-trade\"}}). Standing still, select the shirt in slot 11 and click Recycle -> confirm -> immediately removes shirt (5f 0b 00 01) and updates Info 1,000 -> 1,340 (80 e7 + 80 e4).",
            "Step 3 (recycle Code Bits stack): Standing still, select the 8 Code Bits in slot 12 and click Recycle -> confirm -> immediately removes stack (5f 0c 00 01) and updates Info 1,340 -> 1,380, 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (int x in new[] { CsrX, FriendX })
            Check.That(NavMesh.Locate(1, x, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{Z}");

        Check.Equal(1000L, await db.LongAsync($"SELECT cash FROM characters WHERE charId={Owner}"), "CSR starts with 1,000 Info");
        Check.Equal(2L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={Owner} AND ((slot=11 AND goid=11666 AND count=1) OR (slot=12 AND goid=7332 AND count=8))"),
            "Shirt (slot 11) and 8 Code Bits (slot 12) seeded");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveInventoryRecycleParityAsync(probe, friend, db);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for inventory-recycle actions.");
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "open-trade" => Scenarios.HelperOpenTradeAsync(actor, "CSR_Tester", 50u),
            "cancel-trade" => Scenarios.HelperCancelTradeAsync(actor),
            _ => throw new ArgumentException("Use step open-trade or cancel-trade.")
        };
    }
}
