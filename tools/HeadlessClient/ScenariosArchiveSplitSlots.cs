using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    private const uint SplitArchiveBit = 7332;

    public static string ArchiveSplitSlotsSql(uint character) => $"""
        UPDATE characters SET cash=500 WHERE charId={character};
        DELETE FROM char_abilities WHERE char_id={character} AND slot IN (144,145,400,401);
        INSERT INTO char_abilities(char_id,slot,ability_id,level,is_loaded) VALUES
            ({character},400,{CodeStorage.BaseValue(SplitArchiveBit)},5,0),
            ({character},401,{CodeStorage.BaseValue(SplitArchiveBit)},1,0);
        """;

    private static async Task ArchiveSplitSlots(ScenarioContext context)
    {
        var actor = await context.AddPlayerAsync(new CharacterSeed("ArchiveSplit") { X = 17000, Y = 495, Z = 2300 });
        await context.Database.ExecuteAsync(ArchiveSplitSlotsSql(actor.CharId));
        await actor.EnterWorldAsync();
        await ProveArchiveSplitSlotsAsync(actor, context.Database);
    }

    public static async Task ProveArchiveSplitSlotsAsync(HeadlessPlayer actor, ThrowawayDatabase db)
    {
        await ClientActionEnterLoadingArea(actor);
        const string split = "68 90 91 03 00 00 00 01";
        const string kept = "The storage move could not be saved. Your items were kept.";
        await db.ExecuteAsync("SET SESSION sql_mode=''; ALTER TABLE char_abilities ADD CONSTRAINT qa_archive_split_high " +
            $"CHECK (char_id <> {actor.CharId} OR slot <> 401 OR level <> 4)");

        int start = actor.World.RpcSnapshot().Count;
        actor.SendRpc(split);
        await actor.WaitForTextAsync(kept);
        AssertNoArchiveWrites(start);
        Check.Equal(6L, await StoredCount(400), "A late failure rolls back the source subtraction");
        Check.Equal(2L, await StoredCount(401), "A late failure keeps the original destination");
        await db.ExecuteAsync("ALTER TABLE char_abilities DROP CHECK qa_archive_split_high");

        await db.ExecuteAsync("INSERT INTO char_abilities(char_id,slot,ability_id,level,is_loaded) VALUES " +
            $"({actor.CharId},144,{CodeStorage.BaseValue(SplitArchiveBit)},5,0)");
        start = actor.World.RpcSnapshot().Count;
        actor.SendRpc(split);
        await actor.WaitForTextAsync("that isn't a central storage slot for code");
        AssertNoArchiveWrites(start);
        Check.Equal(6L, await StoredCount(144), "An ambiguous request keeps the low archive row");
        Check.Equal(6L, await StoredCount(400), "An ambiguous request keeps the high archive row");
        Check.Equal(2L, await StoredCount(401), "An ambiguous request keeps the destination");
        await db.ExecuteAsync($"DELETE FROM char_abilities WHERE char_id={actor.CharId} AND slot=144");

        actor.SendRpc(split);
        await actor.WaitForRpcAsync($"69 00 90 01 {Le(CodeStorage.Pack(SplitArchiveBit, 3))} 00 00");
        await actor.WaitForRpcAsync($"69 00 91 01 {Le(CodeStorage.Pack(SplitArchiveBit, 5))} 00 00");
        Check.Equal(3L, await StoredCount(400), "Split subtracts three from slot 400");
        Check.Equal(5L, await StoredCount(401), "Split adds three to slot 401");
        Check.Equal(500L, await db.LongAsync($"SELECT cash FROM characters WHERE charId={actor.CharId}"), "Split does not spend Info");
        Check.Equal(0, actor.World.Problems.Count, "Both full-slot updates decode");

        void AssertNoArchiveWrites(int cursor) => Check.That(
            !actor.World.RpcSnapshot().Skip(cursor).Any(rpc => rpc.Bytes[0] is 0x5e or 0x5f or 0x69),
            "A refused split publishes no tentative archive changes");

        Task<long> StoredCount(int slot) => db.LongAsync(
            $"SELECT COALESCE(SUM(level+1),0) FROM char_abilities WHERE char_id={actor.CharId} " +
            $"AND ability_id={CodeStorage.BaseValue(SplitArchiveBit)} AND slot={slot}");
    }
}
