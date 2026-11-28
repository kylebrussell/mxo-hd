using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const int SellingFixtureCount = 61;
    public const uint SellingFixtureFirstId = 94000, SellingFixtureLastId = 94120;
    private const uint SellingFixtureCash = 2000, LastListingFee = 32;

    public static string MarketplaceSellingFixtureSql(uint seller, uint anotherSeller) => $"""
        DELETE FROM marketplace WHERE charID={seller};
        DELETE FROM char_abilities WHERE char_id={seller} AND slot BETWEEN 384 AND 519;
        INSERT INTO marketplace(id,category,itemID,purity,delistPrice,price,charID,charRep,is_sold,created)
        WITH RECURSIVE listing(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM listing WHERE n<{SellingFixtureCount - 1})
        SELECT {SellingFixtureFirstId}+2*n,'f04c5449',46,513,CEIL((1000+n)*0.03),1000+n,{seller},1,0,UNIX_TIMESTAMP()
        FROM listing
        UNION ALL SELECT {SellingFixtureFirstId + 1},'f04c5449',46,513,30,999,{seller},1,1,UNIX_TIMESTAMP()
        UNION ALL SELECT {SellingFixtureFirstId + 3},'f04c5449',46,513,30,998,{anotherSeller},1,0,UNIX_TIMESTAMP();
        """;

    private static async Task MarketplaceSellingPages(ScenarioContext context)
    {
        var seller = (await context.AddPlayersInWorldAsync(new CharacterSeed("SellingPages") { Info = (int)SellingFixtureCash }))[0];
        var other = await context.AddPlayerAsync(new CharacterSeed("OtherSeller"));
        await context.Database.ExecuteAsync(MarketplaceSellingFixtureSql(seller.CharId, other.CharId));
        await ProveMarketplaceSellingPagesAsync(seller, context.Database);
    }

    public static async Task ProveMarketplaceSellingPagesAsync(HeadlessPlayer seller, ThrowawayDatabase db)
    {
        await GoToLoadingAreaAsync(seller);
        await ReadPagesAsync(seller, new[] { 25, 25, 11 });
        Check.Equal((long)SellingFixtureCash, await db.LongAsync($"SELECT cash FROM characters WHERE charId={seller.CharId}"),
            "Reading three seller pages leaves Info unchanged");

        seller.SendRpc($"81 26 {Le(SellingFixtureLastId)} 07");
        await seller.WaitForRpcAsync("5e 80 01 00 00 00 00 00 02 00 84 00");
        await seller.WaitForRpcAsync($"80 e4 {Le(SellingFixtureCash - LastListingFee)} 05 00 00 00");
        await seller.WaitForRpcAsync($"81 27 {Le(SellingFixtureLastId)} 07 2e 00 00 00 01 02 00 00 {Le(LastListingFee)} 00 00 00 00");
        Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM char_abilities WHERE char_id={seller.CharId} " +
            $"AND slot=384 AND ability_id={CodeStorage.BaseValue(4)} AND level=0"),
            "Withdrawing the final listing returns the code once");
        Check.Equal(1L, await db.LongAsync($"SELECT is_sold FROM marketplace WHERE id={SellingFixtureLastId}"),
            "The selected final row is withdrawn");

        await ReadPagesAsync(seller, new[] { 25, 25, 10 });
    }

    private static async Task ReadPagesAsync(HeadlessPlayer seller, int[] expectedCounts)
    {
        uint cursor = 0;
        int seen = 0;
        int total = expectedCounts.Sum();
        foreach (int count in expectedCounts)
        {
            seller.SendRpc($"81 29 {Le(cursor)} 01");
            var page = await seller.WaitForRpcAsync("81 2a 09 00");
            int pageBytes = BitConverter.ToUInt16(page.Bytes, 9);
            Check.Equal(24 * count, pageBytes, "Seller page byte count");
            Check.Equal(11 + pageBytes, page.Bytes.Length, "Bounded seller record length");
            Check.Equal(0u, BitConverter.ToUInt32(page.Bytes, 5), "Successful seller page status");
            byte more = (byte)(seen + count < total ? 1 : 0);
            Check.Equal(more, page.Bytes[4], "MoreItems asks the client to continue only when more rows exist");
            for (int row = 0; row < count; row++, seen++)
            {
                int offset = 11 + 24 * row;
                cursor = BitConverter.ToUInt32(page.Bytes, offset + 8);
                Check.Equal(SellingFixtureFirstId + 2u * (uint)seen, cursor,
                    "Each page includes only the next owned unsold listings");
                Check.Equal(1000u + (uint)seen, BitConverter.ToUInt32(page.Bytes, offset + 12),
                    "Each listing retains its price");
            }
        }
    }
}
