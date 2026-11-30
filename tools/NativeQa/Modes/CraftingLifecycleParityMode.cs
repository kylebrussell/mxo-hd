using System.Text.Json;
using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class CraftingLifecycleParityMode : NativeQaMode
{
    private const int CsrX = 17000, FriendX = 17120, Y = 495, Z = 2300;
    private const uint Owner = 110;
    private const string Friend = "QAFriend";

    public override string Name => "crafting-lifecycle-parity";

    public override NativeQaModePlan Plan { get; } = new(
        StockAbilityProfile.Profile(2, 17, 37, Scenarios.CraftingLifecycleDecompileAbility, 277).Order().ToArray(),
        CsrX,
        Z,
        Array.Empty<string>(),
        new[]
        {
            $"UPDATE characters SET y={Y},rotation=64,cash=1000 WHERE charId={Owner};",
            $"DELETE FROM inventory WHERE charId={Owner} AND slot BETWEEN 1 AND 96;",
            $"INSERT INTO inventory(charId,goid,slot,count,purity) VALUES " +
                $"({Owner},{Crafting.DecompilerTool},3,1,0)," +
                $"({Owner},{CraftingSession.Tool},4,1,0)," +
                $"({Owner},{Scenarios.CraftingLifecycleShotgun},5,1,0);",
            "CREATE TABLE IF NOT EXISTS char_recipes (charId INT UNSIGNED NOT NULL, goid BIGINT UNSIGNED NOT NULL, PRIMARY KEY(charId,goid));",
            $"DELETE FROM char_recipes WHERE charId={Owner} AND goid={Scenarios.CraftingLifecycleShotgun};"
        },
        new[]
        {
            $"UPDATE char_abilities SET level={Scenarios.CraftingLifecycleDecompileRank} WHERE char_id={Owner} AND ability_id={AbilityMessages.AbilityGameObject(Scenarios.CraftingLifecycleDecompileAbility)};",
            $"UPDATE characters SET x={FriendX},y={Y},z={Z},rotation=192,cash=500 WHERE handle='{Friend}';"
        },
        hotbarAbilities: new[] { Scenarios.CraftingLifecycleDecompileAbility },
        hotbarInventory: new AbilitySweepHotbar.InventoryShortcut[]
        {
            new(3, Crafting.DecompilerTool, "Item Decompiler"),
            new(4, CraftingSession.Tool, "Code Compiler Tool")
        },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV: CSR ({CsrX},{Y},{Z}, Item Decompiler in bag 3, Code Compiler Tool in bag 4, Shotgun in bag 5, Decompile Items rank {Scenarios.CraftingLifecycleDecompileRank} on hotbar page 2) facing {Friend} ({FriendX},{Y},{Z}).",
            $"Step 1 (active trade blocks Decompile & Compiler): Submit {{\"actor\":\"{Friend}\",\"action\":\"crafting-lifecycle\",\"step\":\"open-trade\"}} -> CSR's Trade window opens (81 84). Open Inventory (I) & hotbar page 2: use Decompile Items (or Item Decompiler shortcut) on Shotgun in bag slot 5 -> refused immediately ('You cannot decompile items while trading.', 81 2f 00); Shotgun stays in bag 5 and NO Decompile cooldown starts. Click Code Compiler Tool shortcut -> refused immediately ('You cannot craft while trading.').",
            $"Step 2 (cancel trade -> Decompile succeeds immediately): Click Cancel on Trade window (or submit {{\"actor\":\"{Friend}\",\"action\":\"crafting-lifecycle\",\"step\":\"cancel-trade\"}}). Use Decompile Items on Shotgun in bag slot 5 -> succeeds immediately (5f 05 removes Shotgun, 81 30 learns Shotgun recipe, 81 2f 01), 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (int x in new[] { CsrX, FriendX })
            Check.That(NavMesh.Locate(1, x, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{Z}");

        Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={Owner} AND slot=5 AND goid={Scenarios.CraftingLifecycleShotgun}"),
            "CSR starts with Shotgun in bag slot 5");

        var friend = await HeadlessPlayer.LoginAsync(context.Address, Friend, Friend);
        context.Helpers.Add(Friend, friend);
        await friend.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, friend);

        if (context.StockProbe is { } probe)
        {
            await probe.EnterWorldAsync();
            await Scenarios.ProveCraftingLifecycleParityAsync(probe, friend, db);
        }
        return Array.Empty<byte>();
    }

    public static Task<object> SendActionAsync(HeadlessPlayer actor, JsonElement request)
    {
        if (actor.Handle != Friend) throw new ArgumentException($"Use {Friend} for crafting-lifecycle actions.");
        string? step = request.GetProperty("step").GetString();
        return step switch
        {
            "open-trade" => Scenarios.HelperOpenTradeAsync(actor, "CSR_Tester", 50u),
            "cancel-trade" => Scenarios.HelperCancelTradeAsync(actor),
            _ => throw new ArgumentException("Use step open-trade or cancel-trade.")
        };
    }
}
