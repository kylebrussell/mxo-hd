namespace HeadlessClient;

public static partial class Scenarios
{
    public const uint SaleNoticeKeepId = 98000, SaleNoticeSoldId = 98001;

    public static string MarketplaceSaleNoticeSql(uint seller, uint buyer) => $"""
        UPDATE characters SET cash=500 WHERE charId IN ({seller},{buyer});
        DELETE FROM inventory WHERE charId IN ({seller},{buyer}) AND slot BETWEEN 0 AND 96;
        DELETE FROM marketplace WHERE charID={seller} OR category IN ('30424346','b0424346')
            OR id IN ({SaleNoticeKeepId},{SaleNoticeSoldId});
        INSERT INTO marketplace(id,category,itemID,purity,delistPrice,price,charID,charRep,is_sold,created) VALUES
            ({SaleNoticeKeepId},'30424346',7332,201326592,6,200,{seller},1,0,UNIX_TIMESTAMP()),
            ({SaleNoticeSoldId},'30424346',7333,201326592,9,300,{seller},1,0,UNIX_TIMESTAMP());
        """;

    private static async Task MarketplaceSaleNotice(ScenarioContext context)
    {
        var seller = await context.AddPlayerAsync(new CharacterSeed("LiveSeller") { X = 17000, Y = 495, Z = 2300 });
        var buyer = await context.AddPlayerAsync(new CharacterSeed("SaleBuyer") { X = 17000, Y = 495, Z = 2300 });
        await context.Database.ExecuteAsync(MarketplaceSaleNoticeSql(seller.CharId, buyer.CharId));
        await seller.EnterWorldAsync();
        await buyer.EnterWorldAsync();
        await PrepareMarketplaceSaleBuyerAsync(buyer);
        await ProveMarketplaceSaleNoticeAsync(seller, buyer, context.Database);
    }

    public static async Task PrepareMarketplaceSaleBuyerAsync(HeadlessPlayer buyer)
    {
        await ClientActionEnterLoadingArea(buyer);
        var page = await RequestBrowsePageAsync(buyer, 0);
        Check.Equal(55, page.Bytes.Length, "The two Code Bit rows are searchable");
        Check.Equal(SaleNoticeSoldId, BitConverter.ToUInt32(page.Bytes, 41), "The Stock Buy helper has the target listing");
    }

    public static async Task BuyMarketplaceSaleControlAsync(HeadlessPlayer buyer, ThrowawayDatabase database, uint seller)
    {
        buyer.SendRpc($"81 26 {Le(SaleNoticeSoldId)} 07");
        await buyer.WaitForRpcAsync("5e 07 00 a5 1c 00 00 00 00 00 0c 01");
        await buyer.WaitForRpcAsync("80 e4 c8 00 00 00 05 00 00 00");
        await buyer.WaitForRpcAsync($"81 27 {Le(SaleNoticeSoldId)} 07 a5 1c 00 00 00 00 00 0c 2c 01 00 00 00 00 00 00");
        Check.Equal(800L, await database.LongAsync($"SELECT cash FROM characters WHERE charId={seller}"),
            "The live seller receives 300 Info exactly once");
        Check.Equal(1L, await database.LongAsync($"SELECT COUNT(*) FROM marketplace WHERE charID={seller} " +
            $"AND id={SaleNoticeSoldId} AND is_sold=1"), "Exactly the bought row is committed as sold");
        Check.Equal(1L, await database.LongAsync($"SELECT COUNT(*) FROM marketplace WHERE charID={seller} " +
            $"AND id={SaleNoticeKeepId} AND is_sold=0"), "The adjacent listing stays available");
    }

    public static async Task ProveMarketplaceSaleNoticeAsync(HeadlessPlayer seller, HeadlessPlayer buyer, ThrowawayDatabase db)
    {
        await ClientActionEnterLoadingArea(seller);
        await Selling($"81 2a 09 00 00 00 00 00 00 30 00 {Le(7332u)} 00 00 00 0c {Le(SaleNoticeKeepId)}");
        await BuyMarketplaceSaleControlAsync(buyer, db, seller.CharId);
        await seller.WaitForRpcAsync("80 e4 20 03 00 00 05 00 00 00");
        await seller.WaitForRpcAsync($"81 28 {Le(SaleNoticeSoldId)} a5 1c 00 00 00 00 00 0c 2c 01 00 00 23 01 00 00");

        buyer.SendRpc($"81 26 {Le(SaleNoticeSoldId)} 08");
        await buyer.WaitForRpcAsync($"81 27 {Le(SaleNoticeSoldId)} 08 00 00 00 00 00 00 00 00 00 00 00 00 98 02 00 0c");
        await Selling($"81 2a 09 00 00 00 00 00 00 18 00 {Le(7332u)} 00 00 00 0c {Le(SaleNoticeKeepId)}");
        seller.SendRpc($"81 26 {Le(SaleNoticeKeepId)} 05");
        await seller.WaitForRpcAsync($"81 27 {Le(SaleNoticeKeepId)} 05 a4 1c 00 00 00 00 00 0c 06 00 00 00 00 00 00 00");
        await Selling("81 2a 09 00 00 00 00 00 00 00 00");
        Check.Equal(1, seller.World.RpcSnapshot().Count(r => r.Bytes is [0x81, 0x28, ..]),
            "An accepted sale gets one notice. The stale retry and owner de-list get none.");
        Check.That(!buyer.World.RpcSnapshot().Any(r => r.Bytes is [0x81, 0x28, ..]),
            "Sold notices go to the seller only");
        Check.Equal(794L, await db.LongAsync($"SELECT cash FROM characters WHERE charId={seller.CharId}"),
            "The owner pays only the six-Info de-list fee afterwards");
        Check.Equal(0, seller.World.Problems.Count + buyer.World.Problems.Count, "Stock packets decode");

        async Task Selling(string expected)
        {
            seller.SendRpc("81 29 00 00 00 00 01");
            await seller.WaitForRpcAsync(expected);
        }
    }
}
