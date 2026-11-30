namespace HeadlessClient;

public static partial class Scenarios
{
    public const uint EquipmentRevolverGoid = 2565u;

    public static async Task ProveEquipmentLifecycleParityAsync(HeadlessPlayer owner, HeadlessPlayer partner,
        ThrowawayDatabase? db = null)
    {
        var ownerViewOnPartner = await partner.WaitForViewNamedAsync(owner.Handle);

        // 1. Partner opens a live trade window with owner (50 Info) -> owner receives 81 84.
        owner.SkipReceived();
        await HelperOpenTradeAsync(partner, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        // 2. While trade is active, equipping the Revolver (63 0b 69) is refused with snap-back 65 0b 00 0b 00.
        owner.SkipReceived();
        owner.SendRpc("63 0b 69");
        await owner.WaitForRpcAsync("65 0b 00 0b 00");
        await owner.WaitForTextAsync("You cannot move inventory items while trading.");

        if (db != null)
        {
            Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={owner.CharId} AND slot=11 AND goid={EquipmentRevolverGoid}"),
                "Revolver remains in bag slot 11 while trade blocks equip");
            Check.Equal(0L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={owner.CharId} AND slot=105"),
                "Weapon slot 0x69 remains empty while trade blocks equip");
        }

        // 3. Cancel the trade -> both receive 81 87 StatusCancelled.
        owner.SkipReceived();
        await HelperCancelTradeAsync(partner);
        await owner.WaitForRpcAsync(TradeStatusCancelledPattern);

        // 4. Equip the Revolver (63 0b 69) -> moves to weapon slot 0x69 and watcher sees EquippedItemID = 2565.
        owner.SkipReceived();
        partner.SkipReceived();
        owner.SendRpc("63 0b 69");
        await owner.WaitForRpcAsync("65 0b 00 69 00");
        await partner.WaitForViewUpdateAsync(ownerViewOnPartner.ViewId, $"02 80 80 80 02 {Le(EquipmentRevolverGoid)}");

        // 5. Re-open trade while holding the Revolver -> unequip (64 69 0b) is refused with snap-back 65 69 00 69 00.
        owner.SkipReceived();
        await HelperOpenTradeAsync(partner, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        owner.SkipReceived();
        owner.SendRpc("64 69 0b");
        await owner.WaitForRpcAsync("65 69 00 69 00");
        await owner.WaitForTextAsync("You cannot move inventory items while trading.");

        // 6. Cancel trade -> unequip Revolver cleanly (64 69 0b) -> watcher sees EquippedItemID = 0.
        owner.SkipReceived();
        await HelperCancelTradeAsync(partner);
        await owner.WaitForRpcAsync(TradeStatusCancelledPattern);

        owner.SkipReceived();
        partner.SkipReceived();
        owner.SendRpc("64 69 0b");
        await owner.WaitForRpcAsync("65 69 00 0b 00");
        await partner.WaitForViewUpdateAsync(ownerViewOnPartner.ViewId, $"02 80 80 80 02 {Le(0u)}");

        if (db != null)
        {
            Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={owner.CharId} AND slot=11 AND goid={EquipmentRevolverGoid}"),
                "Revolver returned cleanly to bag slot 11");
            Check.Equal(0L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={owner.CharId} AND slot=105"),
                "Weapon slot 0x69 empty after unequip");
        }

        Check.Equal(0, owner.World.Problems.Count, "Owner equipment lifecycle framing clean");
        Check.Equal(0, partner.World.Problems.Count, "Partner equipment lifecycle framing clean");
    }

    private static async Task EquipmentLifecycleParity(ScenarioContext context)
    {
        var partner = await context.AddPlayerAsync(new CharacterSeed("QAFriend") { X = 17120, Y = 495, Z = 2300, Info = 500 });
        var owner = await context.AddPlayerAsync(new CharacterSeed("EquipOwner")
        {
            X = 17000,
            Y = 495,
            Z = 2300,
            Info = 500,
            Items = new[] { (11, EquipmentRevolverGoid, 1) }
        });
        await partner.EnterWorldAsync();
        await owner.EnterWorldAsync();
        await ProveEquipmentLifecycleParityAsync(owner, partner, context.Database);
    }
}
