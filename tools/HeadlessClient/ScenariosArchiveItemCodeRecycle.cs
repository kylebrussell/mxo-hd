using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    private const uint RecyclePillCode = 2399 << 7, RecycleKnownAbility = 0x80001400;

    public static string ArchiveItemCodeRecycleSql(uint character, string handle) => $"""
        UPDATE characters SET cash=500 WHERE charId={character};
        DELETE FROM char_abilities WHERE char_id={character} AND slot BETWEEN 400 AND 402;
        INSERT INTO char_abilities(char_id,slot,ability_id,level,is_loaded) VALUES
            ({character},400,{RecyclePillCode},2,0),
            ({character},401,{CodeStorage.BaseValue(4)},1,0),
            ({character},402,{unchecked((int)RecycleKnownAbility)},1,0);
        SET SESSION sql_mode='';
        ALTER TABLE characters ADD CONSTRAINT qa_archive_recycle CHECK (handle <> '{handle}' OR cash <> 503);
        """;

    private static async Task ArchiveItemCodeRecycle(ScenarioContext context)
    {
        var player = await context.AddPlayerAsync(new CharacterSeed("ArchiveRecycler") { X = 17000, Y = 495, Z = 2300 });
        await context.Database.ExecuteAsync(ArchiveItemCodeRecycleSql(player.CharId, player.Handle));
        await player.EnterWorldAsync();
        await ProveArchiveItemCodeRecycleAsync(player, context.Database);
    }

    public static async Task ProveArchiveItemCodeRecycleAsync(HeadlessPlayer player, ThrowawayDatabase db)
    {
        await ClientActionEnterLoadingArea(player);

        const string pill = "5d 90 01 00 01";
        int cursor = player.World.RpcSnapshot().Count;
        player.SendRpc(pill);
        await player.WaitForTextAsync("Your item and information were kept.");
        NoPayout(cursor);
        Check.Equal(500L, await Cash(), "The blocked payout keeps all Info");
        Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM char_abilities WHERE char_id={player.CharId} " +
            $"AND slot=400 AND ability_id={RecyclePillCode} AND level=2"), "The blocked payout keeps both ordinary charges");

        player.SendRpc("5d 91 01 00 01");
        await Recycled(401, 50, 550);
        player.SendRpc(pill);
        await Recycled(400, 3, 553);

        cursor = player.World.RpcSnapshot().Count;
        player.SendRpc(pill);
        await player.WaitForTextAsync("that central storage slot is empty");
        NoPayout(cursor);
        player.SendRpc("5d 92 01 00 01");
        await player.WaitForTextAsync("that central storage slot holds an ability");
        NoPayout(cursor);
        Check.Equal(553L, await Cash(), "Empty and learned-ability slots cannot pay");
        Check.Equal(1L, await RowCount(402), "The known ability is retained");
        Check.Equal(0, player.World.Problems.Count, "The recycle results stay framed");

        async Task Recycled(ushort slot, uint amount, uint balance)
        {
            await player.WaitForRpcAsync($"80 e7 {Le(amount)} 00 00 00 00 0f 00 00 00");
            await player.WaitForRpcAsync($"80 e4 {Le(balance)} 0f 00 00 00");
            await player.WaitForRpcAsync($"5f {Le(slot)} 00");
            Check.Equal((long)balance, await Cash(), "The quoted payout commits exactly once");
            Check.Equal(0L, await RowCount(slot), "Recycle removes the selected archive entry");
        }
        void NoPayout(int start) => Check.That(player.World.RpcSnapshot().Skip(start).All(rpc =>
            rpc.Bytes[0] != 0x5f && !(rpc.Bytes[0] == 0x80 && rpc.Bytes[1] is 0xe4 or 0xe7)),
            "Refusals publish no removal or Info change");
        Task<long> Cash() => db.LongAsync($"SELECT cash FROM characters WHERE charId={player.CharId}");
        Task<long> RowCount(ushort slot) => db.LongAsync(
            $"SELECT COUNT(*) FROM char_abilities WHERE char_id={player.CharId} AND slot={slot}");
    }
}
