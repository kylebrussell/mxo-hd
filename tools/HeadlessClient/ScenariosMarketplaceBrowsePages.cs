namespace HeadlessClient;

public static partial class Scenarios
{
    public const uint BrowseFirstId = 95000, BrowseLastId = 95120;
    private const uint BrowseBuyerCash = 2000, BrowseSellerCash = 500;
    private const uint BrowseLastPrice = 300;

    public static string MarketplaceBrowseFixtureSql(uint buyer, uint seller) => $"""
        DELETE FROM marketplace WHERE category IN ('30424346','b0424346');
        DELETE FROM inventory WHERE charId={buyer} AND slot BETWEEN 0 AND 96;
        INSERT INTO marketplace(id,category,itemID,purity,delistPrice,price,charID,charRep,is_sold,created)
        WITH RECURSIVE listing(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM listing WHERE n<60)
        SELECT {BrowseFirstId}+2*n,'30424346',IF(n=60,7333,7332),201326592,
               CEIL((900-10*n)*0.03),900-10*n,{seller},1,0,UNIX_TIMESTAMP()
        FROM listing
        UNION ALL SELECT {BrowseFirstId + 1},'30424346',7332,201326592,1,9,{seller},1,1,UNIX_TIMESTAMP()
        UNION ALL SELECT {BrowseFirstId + 3},'744f5449',7332,201326592,1,8,{seller},2,0,UNIX_TIMESTAMP()
        UNION ALL SELECT {BrowseFirstId + 5},'30424346',47276,201326592,6,200,{seller},1,0,UNIX_TIMESTAMP();
        """;

    private static async Task MarketplaceBrowsePages(ScenarioContext context)
    {
        var buyer = (await context.AddPlayersInWorldAsync(new CharacterSeed("BrowseBuyer") { Info = (int)BrowseBuyerCash }))[0];
        var seller = await context.AddPlayerAsync(new CharacterSeed("BrowseSeller") { Info = (int)BrowseSellerCash });
        await context.Database.ExecuteAsync(MarketplaceBrowseFixtureSql(buyer.CharId, seller.CharId));
        await ProveMarketplaceBrowsePagesAsync(buyer, seller.CharId, context.Database);
    }

    public static async Task ProveMarketplaceBrowsePagesAsync(HeadlessPlayer buyer, uint seller, ThrowawayDatabase db)
    {
        await GoToLoadingAreaAsync(buyer);
        await ReadBrowsePagesAsync(buyer, new[] { 25, 25, 11 });

        var filtered = await RequestBrowsePageAsync(buyer, 0, item: 7333, descriptor: 0x0c000000, maxPrice: 300);
        Check.Equal(33, filtered.Bytes.Length, "Only the matching class and instance at or under the max price");
        Check.Equal(BrowseLastId, BitConverter.ToUInt32(filtered.Bytes, 19), "Exact filters reach the last listing");
        Check.Equal(11, (await RequestBrowsePageAsync(buyer, 0, item: 7332, maxPrice: 300)).Bytes.Length,
            "Class data excludes a differently named bit at the same price limit");
        Check.Equal(11, (await RequestBrowsePageAsync(buyer, 0, item: 7333, descriptor: 0x10000000)).Bytes.Length,
            "The instance filter uses the listing descriptor");
        Check.Equal(11, (await RequestBrowsePageAsync(buyer, 0, maxPrice: 299)).Bytes.Length, "The max price is inclusive");
        Check.Equal(11, (await RequestBrowsePageAsync(buyer, 0, banned: "01")).Bytes.Length,
            "A banned organization leaves the Browse list empty");

        buyer.SendRpc($"81 26 {Le(BrowseLastId)} 07");
        await buyer.WaitForRpcAsync("5e 07 00 a5 1c 00 00 00 00 00 0c 01");
        await buyer.WaitForRpcAsync($"80 e4 {Le(BrowseBuyerCash - BrowseLastPrice)} 05 00 00 00");
        await buyer.WaitForRpcAsync($"81 27 {Le(BrowseLastId)} 07 a5 1c 00 00 00 00 00 0c {Le(BrowseLastPrice)} 00 00 00 00");
        Check.Equal((long)(BrowseSellerCash + BrowseLastPrice),
            await db.LongAsync($"SELECT cash FROM characters WHERE charId={seller}"), "The seller gets the exact asking price");
        Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={buyer.CharId} AND goid=7333"),
            "Exactly one Code Bit 2 is bought from the final page");
        await ReadBrowsePagesAsync(buyer, new[] { 25, 25, 10 });
    }

    private static async Task ReadBrowsePagesAsync(HeadlessPlayer buyer, int[] counts)
    {
        int seen = 0, total = counts.Sum();
        uint lastId = 0;
        foreach (int count in counts)
        {
            var page = await RequestBrowsePageAsync(buyer, lastId);
            Check.Equal(11 + count * 22, page.Bytes.Length, "Browse page length");
            Check.Equal(count * 22, (int)BitConverter.ToUInt16(page.Bytes, 9), "Browse row bytes");
            Check.Equal((byte)(seen + count < total ? 1 : 0), page.Bytes[4], "Show More only while rows remain");
            Check.Equal(0u, BitConverter.ToUInt32(page.Bytes, 5), "Browse success status");
            for (int row = 0; row < count; row++, seen++)
            {
                int offset = 11 + row * 22;
                lastId = BitConverter.ToUInt32(page.Bytes, offset + 8);
                Check.Equal(BrowseFirstId + 2u * (uint)seen, lastId, "An exclusive listing ID advances through the category");
                Check.Equal(900u - 10u * (uint)seen, BitConverter.ToUInt32(page.Bytes, offset + 12),
                    "The packet follows listing ID even when prices descend");
            }
        }
    }

    private static async Task<RpcRecord> RequestBrowsePageAsync(HeadlessPlayer buyer, uint cursor,
        uint item = 0, uint descriptor = 0, uint maxPrice = 999999999, string banned = "")
    {
        buyer.SendRpc($"81 24 46 43 42 30 {Le(item)} {Le(descriptor)} 19 00 {Le(maxPrice)} {Le(cursor)} 01 " +
            $"{Le((ushort)(banned.Length / 2))} {banned}");
        return await buyer.WaitForRpcAsync("81 25 09 00");
    }
}
