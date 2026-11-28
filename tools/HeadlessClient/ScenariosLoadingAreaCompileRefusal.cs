using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    private const uint RefusalLockPick = 4, RefusalRevolver = 2565;

    public static string LoadingAreaCompileRefusalSql(uint character) => $"""
        UPDATE characters SET cash=100 WHERE charId={character};
        DELETE FROM inventory WHERE charId={character} AND slot BETWEEN 1 AND 96;
        DELETE FROM char_abilities WHERE char_id={character} AND slot IN (400,401);
        INSERT INTO char_abilities(char_id,slot,ability_id,level,is_loaded) VALUES
            ({character},400,{CodeStorage.BaseValue(RefusalLockPick)},0,0),
            ({character},401,{RefusalRevolver << 7},1,0);
        """;

    private static async Task LoadingAreaCompileRefusal(ScenarioContext context)
    {
        var player = await context.AddPlayerAsync(new CharacterSeed("ArchiveRetry") { X = 17000, Y = 495, Z = 2300 });
        await context.Database.ExecuteAsync(LoadingAreaCompileRefusalSql(player.CharId));
        await player.EnterWorldAsync();
        await ProveLoadingAreaCompileRefusalAsync(player, context.Database);
    }

    public static async Task ProveLoadingAreaCompileRefusalAsync(HeadlessPlayer player, ThrowawayDatabase db)
    {
        await ClientActionEnterLoadingArea(player);

        await Refusal(400, "61 04", "You do not have enough information to compile this code.");
        await CheckState(100, 1, 0);

        const uint filler = 942;
        string rows = string.Join(",", Enumerable.Range(1, 96).Select(slot => $"({player.CharId},{slot},{filler},1)"));
        await db.ExecuteAsync("INSERT INTO inventory(charId,slot,goid,count) VALUES " + rows);
        await Refusal(401, "61 03", "Your inventory is full. Make room to compile this code.");
        await CheckState(100, 1, 0);
        Check.Equal(96L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={player.CharId} " +
            $"AND slot BETWEEN 1 AND 96 AND goid={filler} AND count=1"), "The full bag is unchanged");
        await db.ExecuteAsync($"DELETE FROM inventory WHERE charId={player.CharId} AND slot BETWEEN 1 AND 96 AND goid={filler}");

        player.SendRpc("60 00 00 00 00 91 01 00 6b 00");
        await player.WaitForRpcAsync("5f 91 01 00");
        await player.WaitForRpcAsync("5e 01 00 05 0a 00 00 00 00 00 00 01");
        await player.WaitForRpcAsync("61 00");
        await CheckState(99, 0, 1);

        await Refusal(401, "61 01", "This compile requires an owned supported item code");
        await CheckState(99, 0, 1);
        Check.Equal(0, player.World.Problems.Count, "Compile replies stay framed");

        async Task Refusal(ushort slot, string reply, string notice)
        {
            player.SkipReceived();
            int cursor = player.World.RpcSnapshot().Count;
            player.SendRpc($"60 00 00 00 00 {Le(slot)} 00 6b 00");
            await player.WaitForRpcAsync(ArchiveMoveRelease);
            await player.WaitForRpcAsync(reply);
            await player.WaitForTextAsync(notice);
            var inventoryUpdates = player.World.RpcSnapshot().Skip(cursor)
                .Where(rpc => rpc.Bytes[0] is 0x5e or 0x5f or 0x69).ToArray();
            Check.That(inventoryUpdates.Length == 1 && inventoryUpdates[0].Bytes.SequenceEqual(ArchiveMoveReleaseBytes),
                "A refused Compile releases the cursor without updating a bag or archive slot");
        }

        async Task CheckState(long cash, long revolverCodes, long revolvers)
        {
            Check.Equal(cash, await db.LongAsync($"SELECT cash FROM characters WHERE charId={player.CharId}"),
                "Only the committed Compile debits Info");
            Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM char_abilities WHERE char_id={player.CharId} " +
                $"AND slot=400 AND ability_id={CodeStorage.BaseValue(RefusalLockPick)} AND level=0"),
                "The unaffordable code remains at one charge");
            Check.Equal(revolverCodes, await db.LongAsync($"SELECT COUNT(*) FROM char_abilities WHERE char_id={player.CharId} " +
                $"AND slot=401 AND ability_id={RefusalRevolver << 7} AND level=1"), "The ordinary code is consumed at most once");
            Check.Equal(revolvers, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={player.CharId} AND goid={RefusalRevolver}"),
                "Only the committed Compile produces a Redpill Special");
            Check.Equal(0L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={player.CharId} AND goid={RefusalLockPick}"),
                "The unaffordable compile gives no Lock Pick");
        }
    }
}
