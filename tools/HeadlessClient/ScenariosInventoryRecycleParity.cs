namespace HeadlessClient;

public static partial class Scenarios
{
    public static async Task<object> HelperCancelTradeAsync(HeadlessPlayer actor)
    {
        actor.SkipReceived();
        actor.SendRpc("81 85 03 00 00 00 00 00 6b 00");
        await actor.WaitForRpcAsync(TradeStatusCancelledPattern);
        return new { actor = actor.Handle, cancelled = true };
    }

    public static async Task ProveInventoryRecycleParityAsync(HeadlessPlayer owner, HeadlessPlayer partner,
        ThrowawayDatabase? db = null)
    {
        // 1. Partner opens a live trade window with owner (50 Info) -> owner receives 81 84.
        owner.SkipReceived();
        await HelperOpenTradeAsync(partner, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        // 2. While trade is active, bag recycle (5d 0b 00 01 01), bag move (63 0b 00 0d 00),
        //    and bag stack split (68 0c 0d 02 00 00 00 00) are all refused immediately without changing DB.
        owner.SkipReceived();
        int deletesBefore = owner.Received("5f 0b 00 01").Count;
        owner.SendRpc("5d 0b 00 01 01");
        await owner.WaitForTextAsync("You cannot recycle items while trading.");
        Check.Equal(deletesBefore, owner.Received("5f 0b 00 01").Count, "Shirt not deleted during active trade");

        owner.SkipReceived();
        owner.SendRpc("65 0b 00 0d 00");
        await owner.WaitForRpcAsync("65 0b 00 0b 00");
        await owner.WaitForTextAsync("You cannot move inventory items while trading.");

        owner.SkipReceived();
        owner.SendRpc("68 0c 0d 02 00 00 00 00");
        await owner.WaitForTextAsync("You cannot split or merge inventory stacks while trading.");

        if (db != null)
        {
            Check.Equal(1000L, await db.LongAsync($"SELECT cash FROM characters WHERE charId={owner.CharId}"),
                "Info unchanged while recycle refused during trade");
            Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={owner.CharId} AND slot=11"),
                "Shirt still in slot 11 during trade");
        }

        // 3. Cancel the trade -> both receive 81 87 StatusCancelled.
        owner.SkipReceived();
        await HelperCancelTradeAsync(partner);
        await owner.WaitForRpcAsync(TradeStatusCancelledPattern);

        // 4. Stationary bag recycle of shirt (slot 11, 11666 -> 340 Info) flushes 80 e7, 80 e4, 5f immediately.
        owner.SkipReceived();
        owner.SendRpc("5d 0b 00 01 01");
        await owner.WaitForRpcAsync("80 e7");
        await owner.WaitForRpcAsync("80 e4");
        await owner.WaitForRpcAsync("5f 0b 00 01");

        // 5. Stationary bag recycle of 8 Code Bits (slot 12, 7332 x8 -> 40 Info) flushes immediately.
        owner.SkipReceived();
        owner.SendRpc("5d 0c 00 01 01");
        await owner.WaitForRpcAsync("80 e7");
        await owner.WaitForRpcAsync("80 e4");
        await owner.WaitForRpcAsync("5f 0c 00 01");

        // 6. Empty slot recycle refusal flushes immediately.
        owner.SkipReceived();
        owner.SendRpc("5d 0b 00 01 01");
        await owner.WaitForTextAsync("There is nothing to recycle in that slot.");

        // 7. Storage recycle outside Loading Area refusal flushes immediately.
        owner.SkipReceived();
        owner.SendRpc("5d 90 01 00 01");
        await owner.WaitForTextAsync("You can't do that:");

        if (db != null)
        {
            Check.Equal(1380L, await db.LongAsync($"SELECT cash FROM characters WHERE charId={owner.CharId}"),
                "Info credited 1000 + 340 (shirt) + 40 (8 Code Bits) = 1380");
            Check.Equal(0L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={owner.CharId} AND slot IN (11,12)"),
                "Both recycled bag slots removed from DB");
        }

        Check.Equal(0, owner.World.Problems.Count, "Owner inventory recycle framing clean");
        Check.Equal(0, partner.World.Problems.Count, "Partner inventory recycle framing clean");
    }

    private static async Task InventoryRecycleParity(ScenarioContext context)
    {
        var partner = await context.AddPlayerAsync(new CharacterSeed("QAFriend") { X = 17120, Y = 495, Z = 2300, Info = 500 });
        var owner = await context.AddPlayerAsync(new CharacterSeed("RecycleOwner")
        {
            X = 17000,
            Y = 495,
            Z = 2300,
            Info = 1000,
            Items = new[] { (11, 11666u, 1), (12, 7332u, 8) }
        });
        await partner.EnterWorldAsync();
        await owner.EnterWorldAsync();
        await ProveInventoryRecycleParityAsync(owner, partner, context.Database);
    }
}
