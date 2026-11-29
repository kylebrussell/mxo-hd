using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    private const uint MergePill = 2399, MergePillBase = MergePill << 7;

    public static string ArchiveItemCodeMergeSql(uint character) => $"""
        UPDATE characters SET cash=500 WHERE charId={character};
        DELETE FROM inventory WHERE charId={character} AND slot BETWEEN 1 AND 96;
        DELETE FROM char_abilities WHERE char_id={character} AND slot BETWEEN 400 AND 402;
        INSERT INTO char_abilities(char_id,slot,ability_id,level,is_loaded) VALUES
            ({character},400,{MergePillBase},2,0),
            ({character},401,{MergePillBase},3,0),
            ({character},402,{CodeStorage.BaseValue(MergePill)},3,0);
        """;

    private static async Task ArchiveItemCodeMerge(ScenarioContext context)
    {
        var actor = await context.AddPlayerAsync(new CharacterSeed("ArchiveMerge") { X = 17000, Y = 495, Z = 2300 });
        await context.Database.ExecuteAsync(ArchiveItemCodeMergeSql(actor.CharId));
        await actor.EnterWorldAsync();
        await ProveArchiveItemCodeMergeAsync(actor, context.Database);
    }

    public static async Task ProveArchiveItemCodeMergeAsync(HeadlessPlayer actor, ThrowawayDatabase db)
    {
        await ClientActionEnterLoadingArea(actor);
        const string firstMerge = "67 90 01 91 01 01";
        await db.ExecuteAsync("SET SESSION sql_mode=''; ALTER TABLE char_abilities ADD CONSTRAINT qa_archive_code_merge " +
            $"CHECK (char_id <> {actor.CharId} OR slot <> 401 OR ability_id <> {MergePillBase} OR level <> 5)");
        int cursor = actor.World.RpcSnapshot().Count;
        actor.SendRpc(firstMerge);
        await actor.WaitForTextAsync("The storage move could not be saved. Your items were kept.");
        Check.That(!actor.World.RpcSnapshot().Skip(cursor).Any(rpc => rpc.Bytes[0] is 0x5e or 0x5f or 0x69),
            "A failed destination write publishes no archive mutation");
        await HasOrdinaryCode(400, 2);
        await HasOrdinaryCode(401, 3);
        await db.ExecuteAsync("ALTER TABLE char_abilities DROP CHECK qa_archive_code_merge");

        actor.SendRpc(firstMerge);
        await actor.WaitForRpcAsync(ChargeUpdate(401, 5));
        await actor.WaitForRpcAsync("5f 90 01 00");
        await HasOrdinaryCode(401, 5);
        Check.Equal(0L, await RowCount(400), "The source was consumed once");

        actor.SendRpc("67 92 01 91 01 01");
        await actor.WaitForRpcAsync(ChargeUpdate(401, 9));
        await actor.WaitForRpcAsync("5f 92 01 00");
        await HasOrdinaryCode(401, 9);
        Check.Equal(0L, await RowCount(402), "The flagged source contributed four actual charges");
        Check.Equal(500L, await Cash(), "Merging spends no Info");

        actor.SendRpc("62 91 01 01 00 00");
        await actor.WaitForRpcAsync(ArchiveMoveRelease);
        await actor.WaitForTextAsync("Use Compile in the Code Archive");
        await HasOrdinaryCode(401, 9);

        actor.SendRpc("60 00 00 00 00 91 01 00 6b 00");
        await actor.WaitForRpcAsync(ChargeUpdate(401, 8));
        await actor.WaitForRpcAsync("5e 01 00 5f 09 00 00");
        await actor.WaitForRpcAsync("61 00");
        await HasOrdinaryCode(401, 8);
        Check.Equal(493L, await Cash(), "The Code Archive Compile debits the seven Info quote");
        Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={actor.CharId} AND goid={MergePill}"),
            "The merged code compiles to one physical pill");
        Check.Equal(0, actor.World.Problems.Count, "The archive updates and result records decode");

        static string ChargeUpdate(ushort slot, uint count) => $"69 00 {Le(slot)} {Le(MergePillBase | count)} 00 00";
        async Task HasOrdinaryCode(ushort slot, int charges) => Check.Equal(1L, await db.LongAsync(
            $"SELECT COUNT(*) FROM char_abilities WHERE char_id={actor.CharId} AND slot={slot} AND ability_id={MergePillBase} AND level={charges}"),
            $"Archive slot {slot} keeps the direct-charge descriptor and {charges} charges");
        Task<long> RowCount(ushort slot) => db.LongAsync(
            $"SELECT COUNT(*) FROM char_abilities WHERE char_id={actor.CharId} AND slot={slot}");
        Task<long> Cash() => db.LongAsync($"SELECT cash FROM characters WHERE charId={actor.CharId}");
    }
}
