using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    private const uint ArchiveLockPick = 4, ArchiveControlBit = 7332;
    private const ushort ArchiveItemSlot = 400, ArchiveControlSlot = 401;
    private const string ArchiveMoveRelease = "5f 08 02 00";
    private static readonly byte[] ArchiveMoveReleaseBytes = WireFormat.FromHex(ArchiveMoveRelease);

    public static string CentralStorageCompileItemCodeSql(uint character) => $"""
        UPDATE characters SET cash=500 WHERE charId={character};
        DELETE FROM inventory WHERE charId={character} AND slot BETWEEN 1 AND 96;
        DELETE FROM char_abilities WHERE char_id={character} AND slot IN ({ArchiveItemSlot},{ArchiveControlSlot});
        INSERT INTO char_abilities(char_id,slot,ability_id,level,is_loaded) VALUES
            ({character},{ArchiveItemSlot},{CodeStorage.BaseValue(ArchiveLockPick)},1,0),
            ({character},{ArchiveControlSlot},{CodeStorage.BaseValue(ArchiveControlBit)},2,0);
        """;

    private static async Task CentralStorageCompileItemCode(ScenarioContext context)
    {
        var player = await context.AddPlayerAsync(new CharacterSeed("ArchiveCompiler") { X = 17000, Y = 495, Z = 2300 });
        await context.Database.ExecuteAsync(CentralStorageCompileItemCodeSql(player.CharId));
        await player.EnterWorldAsync();
        await ProveCentralStorageCompileItemCodeAsync(player, context.Database);
    }

    public static async Task ProveCentralStorageCompileItemCodeAsync(HeadlessPlayer player, ThrowawayDatabase db)
    {
        await ClientActionEnterLoadingArea(player);

        await RefuseMove(ArchiveItemSlot, 1, "Use Compile in the Code Archive"); // Stock Move button.
        await RefuseMove(ArchiveItemSlot, CentralStorage.NoSlot, "Use Compile in the Code Archive");
        await CheckItemCode(2, 0, 500);

        const uint filler = 942;
        await db.ExecuteAsync($"INSERT INTO inventory(charId,slot,goid,count) VALUES ({player.CharId},5,{filler},1)");
        await RefuseMove(ArchiveControlSlot, 5, "that bag slot holds something else");
        string rows = string.Join(",", Enumerable.Range(1, 96).Where(slot => slot != 5)
            .Select(slot => $"({player.CharId},{slot},{filler},1)"));
        await db.ExecuteAsync("INSERT INTO inventory(charId,slot,goid,count) VALUES " + rows);
        await RefuseMove(ArchiveControlSlot, CentralStorage.NoSlot, "your inventory is full");
        Check.Equal(96L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={player.CharId} " +
            $"AND slot BETWEEN 1 AND 96 AND goid={filler} AND count=1"), "The full bag is unchanged");
        await db.ExecuteAsync($"DELETE FROM inventory WHERE charId={player.CharId} AND slot BETWEEN 1 AND 96 AND goid={filler}");

        player.SendRpc($"62 {Le(ArchiveControlSlot)} 01 00 00");
        await player.WaitForRpcAsync("5f 91 01 00");
        await player.WaitForRpcAsync("5e 01 00 a4 1c 00 00 00 00 08 0c 01");
        Check.Equal(3L, await db.LongAsync($"SELECT count FROM inventory WHERE charId={player.CharId} AND slot=1 AND goid={ArchiveControlBit}"),
            "Move delivers all three control bits");

        const string compile = "60 00 00 00 00 90 01 00 6b 00";
        player.SendRpc(compile);
        await player.WaitForRpcAsync($"69 00 90 01 {Le(CodeStorage.Pack(ArchiveLockPick, 1))} 00 00");
        await player.WaitForRpcAsync("5e ?? ?? 04 00 00 00");
        await player.WaitForRpcAsync("61 00");
        await CheckItemCode(1, 1, 380);
        player.SendRpc(compile);
        await player.WaitForRpcAsync("5f 90 01 00");
        await player.WaitForRpcAsync("5e ?? ?? 04 00 00 00");
        await player.WaitForRpcAsync("61 00");
        await CheckItemCode(0, 2, 260);

        player.SendRpc(compile);
        await player.WaitForRpcAsync("61 01");
        await CheckItemCode(0, 2, 260);
        Check.Equal(0, player.World.Problems.Count, "All archive and inventory records decode");

        async Task RefuseMove(ushort source, ushort destination, string notice)
        {
            player.SkipReceived();
            int cursor = player.World.RpcSnapshot().Count;
            player.SendRpc($"62 {Le(source)} {Le(destination)} 00");
            await player.WaitForRpcAsync(ArchiveMoveRelease);
            await player.WaitForTextAsync(notice);
            var changes = player.World.RpcSnapshot().Skip(cursor)
                .Where(rpc => rpc.Bytes[0] is 0x5e or 0x5f or 0x69).ToArray();
            Check.That(changes.Length == 1 && changes[0].Bytes.SequenceEqual(ArchiveMoveReleaseBytes),
                "A refused Move publishes only the cursor release and no bag or archive mutation");
        }

        async Task CheckItemCode(long charges, long items, long cash)
        {
            Check.Equal(charges, await db.LongAsync($"SELECT COALESCE(SUM(level+1),0) FROM char_abilities " +
                $"WHERE char_id={player.CharId} AND slot={ArchiveItemSlot} AND ability_id={CodeStorage.BaseValue(ArchiveLockPick)}"),
                "The item code loses a charge only after a successful Compile");
            Check.Equal(items, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={player.CharId} AND goid={ArchiveLockPick}"),
                "Only a successful Compile produces the physical Lock Pick");
            Check.Equal(cash, await db.LongAsync($"SELECT cash FROM characters WHERE charId={player.CharId}"),
                "Only a successful Compile debits its quote");
        }
    }
}
