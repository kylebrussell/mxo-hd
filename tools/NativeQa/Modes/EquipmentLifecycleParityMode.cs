using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class EquipmentLifecycleParityMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, Y = 495, Z = 2300;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "equipment-lifecycle-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={Y},rotation=64,cash=500 WHERE charId={Owner};",
            $"DELETE FROM inventory WHERE charId={Owner} AND slot IN (11,105);",
            $"INSERT INTO inventory (charId,goid,slot,count,purity) VALUES ({Owner},{Scenarios.EquipmentRevolverGoid},11,1,0);"
        },
        new[]
        {
            $"UPDATE characters SET x={FriendX},y={Y},z={Z},rotation=192,cash=500 WHERE handle='{Friend}';"
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{Z}, Revolver {Scenarios.EquipmentRevolverGoid} in bag slot 11, weapon slot empty) facing {Friend} ({FriendX},{Y},{Z}).",
            $"Step 1 (active trade blocks equip): Submit {{\"actor\":\"{Friend}\",\"action\":\"equipment-lifecycle\",\"step\":\"open-trade\"}} -> CSR's Trade window opens (81 84). Open Inventory (I) and try to equip the Revolver from slot 11 (right-click -> Equip or drag to weapon slot) -> expect 'You cannot move inventory items while trading.' immediately and snap-back (65 0b 00 0b 00); Revolver stays in slot 11.",
            $"Step 2 (cancel trade & equip): Click Cancel on the Trade window (or submit {{\"actor\":\"{Friend}\",\"action\":\"equipment-lifecycle\",\"step\":\"cancel-trade\"}}). Equip the Revolver from slot 11 -> weapon equips cleanly (65 0b 00 69 00) and appears in CSR's hand.",
            $"Step 3 (active trade blocks unequip, then cancel & unequip): Submit step \"open-trade\" again -> try to unequip the Revolver from the weapon slot -> refused with 'You cannot move inventory items while trading.' and snap-back (65 69 00 69 00). Click Cancel (or submit \"cancel-trade\"), then unequip the Revolver back to bag -> clean return (65 69 00 0b 00), 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (int x in new[] { CsrX, FriendX })
            Check.That(NavMesh.Locate(1, x, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{Z}");

        Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={Owner} AND slot=11 AND goid={Scenarios.EquipmentRevolverGoid}"),
            "Revolver seeded in bag slot 11");
        Check.Equal(0L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={Owner} AND slot=105"),
            "Weapon slot starts empty");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveEquipmentLifecycleParityAsync(probe, friend, db);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for equipment-lifecycle actions.");
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "open-trade" => Scenarios.HelperOpenTradeAsync(actor, "CSR_Tester", 50u),
            "cancel-trade" => Scenarios.HelperCancelTradeAsync(actor),
            _ => throw new ArgumentException("Use step open-trade or cancel-trade.")
        };
    }
}
