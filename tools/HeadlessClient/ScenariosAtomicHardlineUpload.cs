using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    private const int BulkUploadUpdatedSlot = 518;
    private const int BulkUploadOtherSlot = 519;
    private const uint BulkUploadBit = 7333;

    public static string HardlineUploadArchiveSql(uint character) => $"""
        DELETE FROM char_abilities WHERE char_id={character} AND
            ((ability_id & 0xfc000000)=0x84000000 OR slot IN ({BulkUploadUpdatedSlot},{BulkUploadOtherSlot}));
        INSERT INTO char_abilities(char_id,slot,ability_id,level,is_loaded) VALUES
            ({character},{BulkUploadUpdatedSlot},{CodeStorage.BaseValue(BulkUploadBit)},4,0),
            ({character},{BulkUploadOtherSlot},{CodeStorage.BaseValue(BulkUploadBit)},7,0);
        {RejectArchiveCount("qa_hardline_upload", character, 10)};
        """;

    private static async Task AtomicHardlineUpload(ScenarioContext context)
    {
        var player = await context.AddPlayerAsync(new CharacterSeed("BulkArchive")
        {
            X = 17000, Y = 495, Z = 2300,
            Items = new[] { (3, BulkUploadBit, 3), (4, StorageTestBit, 10), (5, 942u, 1) },
            OwnedLoadedAbilities = new[] { ((ushort)2, (ushort)1) }
        });
        await context.Database.ExecuteAsync(HardlineUploadArchiveSql(player.CharId));
        await player.EnterWorldAsync();
        await ProveAtomicHardlineUploadAsync(player, context.Database);
        Check.Equal(1L, await context.Database.LongAsync(
            $"SELECT COUNT(*) FROM inventory WHERE charId={player.CharId} AND slot=5 AND goid=942"),
            "An ordinary bag item is untouched by every upload");
    }

    public static async Task ProveAtomicHardlineUploadAsync(HeadlessPlayer player, ThrowawayDatabase database)
    {
        bool IsFixtureBooth(ViewCreation view) => view.Attributes.TryGetValue("Position", out var position) &&
            Math.Abs(BitConverter.ToDouble(position) - 17000) < 10 &&
            Math.Abs(BitConverter.ToDouble(position, 16) - 2300) < 300;
        await player.WaitUntilAsync(() => player.ViewsOfGoid(592).Any(IsFixtureBooth), "Mara Central booth", TimeSpan.FromSeconds(10));
        var booth = player.ViewsOfGoid(592).Last(IsFixtureBooth);

        async Task Upload()
        {
            player.SendRpc($"80 c7 {MissionNpcId(booth)} 04 00");
            await player.WaitForRpcAsync("81 18");
        }

        int cursor = player.World.RpcSnapshot().Count;
        await Upload();
        var refused = player.World.RpcSnapshot().Skip(cursor).ToArray();
        Check.That(refused.Any(rpc => rpc.Bytes.SequenceEqual(WireFormat.FromHex("81 18 00 00 9c 02 00 0c"))),
            "Stock Upload Status reports the failed transaction");
        Check.That(refused.Any(rpc => System.Text.Encoding.UTF8.GetString(rpc.Bytes).Contains("Your Code Bits and fragments were kept.")),
            "The player sees a specific refusal");
        Check.That(!refused.Any(rpc => rpc.Bytes[0] is 0x5e or 0x5f or 0x69),
            "A late archive insert failure publishes no bag or archive updates");
        Check.Equal(3L, await BagCount(3, BulkUploadBit), "The first bag stack survived rollback");
        Check.Equal(10L, await BagCount(4, StorageTestBit), "The second bag stack survived rollback");
        Check.Equal(5L, await ArchiveCount(BulkUploadBit, BulkUploadUpdatedSlot), "The earlier archive update rolled back");
        Check.Equal(8L, await ArchiveCount(BulkUploadBit, BulkUploadOtherSlot), "The other stack kept its original count");
        Check.Equal(0L, await ArchiveCount(StorageTestBit), "The new archive entry never committed");

        await database.ExecuteAsync("ALTER TABLE char_abilities DROP CHECK qa_hardline_upload");
        player.SkipReceived();
        cursor = player.World.RpcSnapshot().Count;
        await Upload();
        var committed = player.World.RpcSnapshot().Skip(cursor).ToArray();
        string[] expected =
        {
            "5f 03 00 01", "5f 04 00 01", $"69 00 {Le((ushort)BulkUploadUpdatedSlot)} {Le(CodeStorage.Pack(BulkUploadBit, 8))} 00 00",
            "81 18 00 00 00 00 00 00"
        };
        foreach (string frame in expected)
            Check.That(committed.Any(rpc => rpc.Bytes.SequenceEqual(WireFormat.FromHex(frame))), $"Upload published {frame}");
        var added = committed.Single(rpc => rpc.Bytes.Length == 12 && rpc.Bytes[0] == 0x5e &&
            rpc.Bytes[11] == 0 && BitConverter.ToUInt32(rpc.Bytes, 7) == CodeStorage.Pack(StorageTestBit, 10));
        ushort newSlot = BitConverter.ToUInt16(added.Bytes, 1);
        Check.That(newSlot < BulkUploadUpdatedSlot, "The new stack uses an internal free slot below the client archive limit");
        Check.Equal(0L, await BagCount(3, BulkUploadBit), "The first bag stack was transferred once");
        Check.Equal(0L, await BagCount(4, StorageTestBit), "The second bag stack was transferred once");
        Check.Equal(8L, await ArchiveCount(BulkUploadBit, BulkUploadUpdatedSlot), "The first matching archive entry grew by three");
        Check.Equal(8L, await ArchiveCount(BulkUploadBit, BulkUploadOtherSlot), "The second matching archive entry was unchanged");
        Check.Equal(10L, await ArchiveCount(StorageTestBit, newSlot), "All ten new bits reached the archive");

        player.SkipReceived();
        cursor = player.World.RpcSnapshot().Count;
        await Upload();
        var emptyUpload = player.World.RpcSnapshot().Skip(cursor).ToArray();
        Check.That(emptyUpload.Any(rpc => rpc.Bytes.SequenceEqual(HardlineBooths.BuildUploadDone())),
            "A hardline-only upload keeps its normal success result");
        Check.That(!emptyUpload.Any(rpc => rpc.Bytes[0] is 0x5e or 0x5f or 0x69), "A replay moves nothing twice");
        Check.Equal(0, player.World.Problems.Count, "The stock upload records decode");

        Task<long> BagCount(ushort slot, uint goid) => database.LongAsync("SELECT COALESCE(SUM(GREATEST(count,1)),0) " +
            $"FROM inventory WHERE charId={player.CharId} AND slot={slot} AND goid={goid}");
        Task<long> ArchiveCount(uint goid, int? slot = null) => database.LongAsync("SELECT COALESCE(SUM(level+1),0) " +
            $"FROM char_abilities WHERE char_id={player.CharId} AND (ability_id & 4294967295)={unchecked((uint)CodeStorage.BaseValue(goid))}" +
            (slot.HasValue ? $" AND slot={slot.Value}" : ""));
    }
}
