using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const ushort CraftingLifecycleDecompileAbility = 276;
    public const uint CraftingLifecycleShotgun = 696;
    public const int CraftingLifecycleDecompileRank = 18;

    public static async Task ProveCraftingLifecycleParityAsync(HeadlessPlayer owner, HeadlessPlayer partner,
        ThrowawayDatabase db)
    {
        Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={owner.CharId} AND slot=5 AND goid={CraftingLifecycleShotgun}"),
            "Owner starts with Shotgun in bag slot 5");
        Check.Equal(0L, await db.LongAsync($"SELECT COUNT(*) FROM char_recipes WHERE charId={owner.CharId} AND goid={CraftingLifecycleShotgun}"),
            "Shotgun recipe starts unknown");

        // 1. Partner opens a live trade window with owner -> owner receives 81 84.
        owner.SkipReceived();
        await HelperOpenTradeAsync(partner, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        // 2. While trading, Decompile Items (81 31) on Shotgun slot 5 is refused immediately without consuming item,
        //    learning recipe, or starting the 10 s Decompile cooldown.
        owner.SkipReceived();
        owner.SendRpc("81 31 14 01 00 00 05 03 00");
        await owner.WaitForRpcAsync("81 2f 00 05 00 00 00 00");
        await owner.WaitForTextAsync("You cannot decompile items while trading.");

        Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={owner.CharId} AND slot=5 AND goid={CraftingLifecycleShotgun}"),
            "Shotgun remains in bag slot 5 while trading blocks decompile");
        Check.Equal(0L, await db.LongAsync($"SELECT COUNT(*) FROM char_recipes WHERE charId={owner.CharId} AND goid={CraftingLifecycleShotgun}"),
            "Shotgun recipe remains unlearned while trading blocks decompile");

        // 3. While trading, activating Code Compiler Tool (ability 969 on slot 4) is also refused.
        owner.SkipReceived();
        CompilerTool(owner, 4, true);
        await owner.WaitForTextAsync("You cannot craft while trading.");

        // 4. Cancel trade -> both receive 81 87 StatusCancelled.
        owner.SkipReceived();
        await HelperCancelTradeAsync(partner);
        await owner.WaitForRpcAsync(TradeStatusCancelledPattern);

        // 5. Immediately retry Decompile Items (no cooldown was wasted) -> succeeds, consumes slot 5, learns recipe!
        owner.SkipReceived();
        owner.SendRpc("81 31 14 01 00 00 05 03 00");
        await owner.WaitForRpcAsync("5f 05 00 01");
        await owner.WaitForRpcAsync("81 30 b8 02 00 00 02");
        await owner.WaitForRpcAsync("81 2f 01 05 b8 02 00 00");

        Check.Equal(0L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={owner.CharId} AND slot=5 AND goid={CraftingLifecycleShotgun}"),
            "Shotgun consumed after trade ended");
        Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM char_recipes WHERE charId={owner.CharId} AND goid={CraftingLifecycleShotgun}"),
            "Shotgun recipe learned after trade ended");
        Check.Equal(0, owner.World.Problems.Count, "Owner crafting lifecycle framing clean");
        Check.Equal(0, partner.World.Problems.Count, "Partner crafting lifecycle framing clean");
    }

    private static async Task CraftingLifecycleParity(ScenarioContext context)
    {
        var partner = await context.AddPlayerAsync(new CharacterSeed("QAFriend") { X = 17120, Y = 495, Z = 2300, Info = 500 });
        var owner = await context.AddPlayerAsync(new CharacterSeed("CraftOwner")
        {
            X = 17000,
            Y = 495,
            Z = 2300,
            Info = 1000,
            Items = new[]
            {
                (3, Crafting.DecompilerTool, 1),
                (4, (uint)CraftingSession.Tool, 1),
                (5, CraftingLifecycleShotgun, 1)
            },
            OwnedLoadedAbilities = new[]
            {
                ((ushort)2, (ushort)1),
                ((ushort)17, (ushort)1),
                ((ushort)37, (ushort)1),
                (CraftingLifecycleDecompileAbility, (ushort)CraftingLifecycleDecompileRank),
                ((ushort)277, (ushort)1)
            }
        });
        await context.Database.ExecuteAsync(
            "CREATE TABLE IF NOT EXISTS char_recipes (charId INT UNSIGNED NOT NULL, goid BIGINT UNSIGNED NOT NULL, PRIMARY KEY(charId,goid));" +
            $"DELETE FROM char_recipes WHERE charId={owner.CharId} AND goid={CraftingLifecycleShotgun};");
        await partner.EnterWorldAsync();
        await owner.EnterWorldAsync();
        await ProveCraftingLifecycleParityAsync(owner, partner, context.Database);
    }
}
