using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    private const uint QuotePill = 2399, QuoteLockPick = 4;

    public static string ArchiveCompileQuoteSql(uint character) => $"""
        UPDATE characters SET level=50,cash=116 WHERE charId={character};
        UPDATE char_abilities SET level=50,is_loaded=1
            WHERE char_id={character} AND (ability_id & 4294967295)=2147767296;
        DELETE FROM inventory WHERE charId={character} AND slot BETWEEN 1 AND 96;
        INSERT INTO inventory(charId,goid,slot,count,purity) VALUES({character},1271,1,1,0);
        DELETE FROM char_abilities WHERE char_id={character} AND slot BETWEEN 410 AND 412;
        INSERT INTO char_abilities(char_id,slot,ability_id,level,is_loaded) VALUES
            ({character},410,{QuotePill << 7},1,0),
            ({character},411,{QuotePill << 7},1,0),
            ({character},412,{CodeStorage.BaseValue(QuoteLockPick)},0,0);
        """;

    private static async Task ArchiveCompileQuote(ScenarioContext context)
    {
        var player = await context.AddPlayerAsync(new CharacterSeed("ArchiveQuote")
        {
            X = 17000, Y = 495, Z = 2300, Level = 50, Info = 116,
            Items = new[] { (1, 1271u, 1) },
            OwnedLoadedAbilities = new[] { ((ushort)2, (ushort)1), ((ushort)277, (ushort)50) }
        });
        await context.Database.ExecuteAsync(ArchiveCompileQuoteSql(player.CharId));
        await player.EnterWorldAsync();
        await ProveArchiveCompileQuoteAsync(player, context.Database);
    }

    public static async Task ProveArchiveCompileQuoteAsync(HeadlessPlayer player, ThrowawayDatabase db)
    {
        CompilerTool(player, 1, true);
        await player.WaitForRpcAsync(ModPattern(969, 968));
        player.SendRpc("60 5f 09 00 00 9a 01 00 01 01");
        await Compiled(410, 107);
        Check.Equal(1L, await Items(QuotePill), "The nine-Info in-world compile gives one pill");

        CompilerTool(player, 1, false);
        await player.WaitForRpcAsync(ModPattern(969, 968, true));
        await ClientActionEnterLoadingArea(player);

        player.SendRpc("60 00 00 00 00 9b 01 00 6b 00");
        await Compiled(411, 100);
        Check.Equal(2L, await Items(QuotePill), "The seven-Info archive compile gives the second pill");

        player.SendRpc("60 00 00 00 00 9c 01 00 6b 00");
        await Compiled(412, 0);
        Check.Equal(1L, await Items(QuoteLockPick), "The flagged code compiles with exactly its displayed quote");
        Check.Equal(0, player.World.Problems.Count, "The two Compile routes emit valid result and balance records");

        async Task Compiled(ushort slot, uint cash)
        {
            await player.WaitForRpcAsync($"5f {Le(slot)} 00");
            await player.WaitForRpcAsync($"80 e4 {Le(cash)} 00 00 00 00");
            await player.WaitForRpcAsync("61 00");
            Check.Equal((long)cash, await db.LongAsync($"SELECT cash FROM characters WHERE charId={player.CharId}"),
                "The displayed balance is the committed balance");
            Check.Equal(0L, await db.LongAsync($"SELECT COUNT(*) FROM char_abilities WHERE char_id={player.CharId} AND slot={slot}"),
                "The selected code is consumed once");
        }

        Task<long> Items(uint goid) => db.LongAsync(
            $"SELECT COALESCE(SUM(GREATEST(count,1)),0) FROM inventory WHERE charId={player.CharId} AND goid={goid}");
    }
}
