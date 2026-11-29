using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    private const uint MarketProtectedTap = 47276, MarketControlBit = 7333;
    public const uint ProtectedMarketListing = 96000, ControlMarketListing = 96001;

    public static string MarketplaceNonTradeableBagSql(uint buyer) => $"""
        UPDATE characters SET cash=500 WHERE charId={buyer};
        DELETE FROM inventory WHERE charId={buyer} AND slot BETWEEN 0 AND 96;
        INSERT INTO inventory(charId,goid,slot,count,purity) VALUES({buyer},{MarketProtectedTap},5,1,0);
        """;

    public static string MarketplaceNonTradeableListingsSql(uint seller) => $"""
        UPDATE characters SET cash=500 WHERE charId={seller};
        DELETE FROM marketplace WHERE category IN ('30424346','b0424346') OR id IN ({ProtectedMarketListing},{ControlMarketListing});
        INSERT INTO marketplace(id,category,itemID,purity,delistPrice,price,charID,charRep,is_sold,created) VALUES
            ({ProtectedMarketListing},'30424346',{MarketProtectedTap},201326592,6,200,{seller},1,0,UNIX_TIMESTAMP()),
            ({ControlMarketListing},'30424346',{MarketControlBit},201326592,9,300,{seller},1,0,UNIX_TIMESTAMP());
        """;

    private static async Task MarketplaceNonTradeable(ScenarioContext context)
    {
        var buyer = await context.AddPlayerAsync(new CharacterSeed("MarketBuyer") { X = 17000, Y = 495, Z = 2300, Info = 500 });
        var seller = await context.AddPlayerAsync(new CharacterSeed("MarketOwner") { X = 17000, Y = 495, Z = 2300, Info = 500 });
        await context.Database.ExecuteAsync(MarketplaceNonTradeableBagSql(buyer.CharId));
        await context.Database.ExecuteAsync(MarketplaceNonTradeableListingsSql(seller.CharId));
        await buyer.EnterWorldAsync();
        await seller.EnterWorldAsync();
        await ProveMarketplaceNonTradeableAsync(buyer, seller, context.Database);
    }

    public static async Task ProveMarketplaceNonTradeableAsync(HeadlessPlayer buyer, HeadlessPlayer seller, ThrowawayDatabase db)
    {
        await ClientActionEnterLoadingArea(buyer);
        var page = await RequestBrowsePageAsync(buyer, 0);
        Check.Equal(33, page.Bytes.Length, "Only the valid listing is visible in the stock Code Bit results");
        Check.Equal(ControlMarketListing, BitConverter.ToUInt32(page.Bytes, 19), "Browse skips the protected legacy listing");
        Check.Equal(11, (await RequestBrowsePageAsync(buyer, 0, item: MarketProtectedTap)).Bytes.Length,
            "An exact-class search cannot return a protected listing either");

        int start = buyer.World.RpcSnapshot().Count;
        buyer.SendRpc($"81 2b 46 43 42 30 {Le(200u)} 01 05 00 00 00 00 00");
        await buyer.WaitForRpcAsync($"81 2c {Le(0u)} {Le(0u)} {Le(0u)} {Le(0u)} {Le(0u)} 01 05 00 00 00 00 00 9c 02 00 0c");
        await buyer.WaitForTextAsync("This item cannot be listed on the marketplace.");
        Check.Equal(0L, await db.LongAsync($"SELECT COUNT(*) FROM marketplace WHERE charID={buyer.CharId}"),
            "The refused listing creates no row");

        // A client can still have the row in a cached Browse page from before the filter.
        buyer.SendRpc($"81 26 {Le(ProtectedMarketListing)} 07");
        await buyer.WaitForRpcAsync($"81 27 {Le(ProtectedMarketListing)} 07 {Le(0u)} {Le(0u)} {Le(0u)} 98 02 00 0c");
        await buyer.WaitForTextAsync("This item cannot be bought on the marketplace.");
        Check.That(!buyer.World.RpcSnapshot().Skip(start).Any(rpc =>
            rpc.Bytes[0] is 0x5e or 0x5f || rpc.Bytes is [0x80, 0xe4 or 0xe7, ..]),
            "Both refusals leave the stock inventory and wallet unchanged");
        Check.Equal(500L, await Cash(buyer), "Refused listing and purchase debit nothing");
        Check.Equal(500L, await Cash(seller), "The attempted transfer pays the seller nothing");
        Check.Equal(1L, await TapRows(buyer), "The buyer keeps their tap and receives no second one");
        Check.Equal(0L, await Sold(ProtectedMarketListing), "The owner can still withdraw the legacy listing");

        buyer.SendRpc($"81 26 {Le(ControlMarketListing)} 07");
        await buyer.WaitForRpcAsync("5e 07 00 a5 1c 00 00 00 00 00 0c 01");
        await buyer.WaitForRpcAsync($"80 e4 {Le(200u)} 05 00 00 00");
        await buyer.WaitForRpcAsync($"81 27 {Le(ControlMarketListing)} 07 a5 1c 00 00 00 00 00 0c {Le(300u)} 00 00 00 00");
        Check.Equal(200L, await Cash(buyer), "The valid retry charges exactly 300 Info");
        Check.Equal(800L, await Cash(seller), "The valid purchase credits exactly 300 Info");
        Check.Equal(1L, await Sold(ControlMarketListing), "The normal item sells once");

        Check.Equal(11, (await RequestBrowsePageAsync(buyer, 0)).Bytes.Length,
            "The protected listing stays hidden after the valid listing sells");

        await ClientActionEnterLoadingArea(seller);
        seller.SendRpc("81 29 00 00 00 00 01");
        await seller.WaitForRpcAsync($"81 2a 09 00 00 00 00 00 00 18 00 {Le(MarketProtectedTap)} {Le(0x0c000000u)} " +
            $"{Le(ProtectedMarketListing)} {Le(200u)} {Le(6u)}");
        seller.SendRpc($"81 26 {Le(ProtectedMarketListing)} 07");
        await seller.WaitForRpcAsync($"5e 07 00 {Le(MarketProtectedTap)} 00 00 00 0c 01");
        await seller.WaitForRpcAsync($"81 27 {Le(ProtectedMarketListing)} 07 {Le(MarketProtectedTap)} 00 00 00 0c {Le(6u)} 00 00 00 00");
        Check.Equal(794L, await Cash(seller), "Owner withdrawal retains the recorded fee");
        Check.Equal(1L, await Sold(ProtectedMarketListing), "The returned item can no longer be checked out");
        Check.Equal(1L, await TapRows(seller), "The original seller gets the tap back");
        Check.Equal(0, buyer.World.Problems.Count + seller.World.Problems.Count, "Stock result frames decode");

        Task<long> Cash(HeadlessPlayer player) =>
            db.LongAsync($"SELECT cash FROM characters WHERE charId={player.CharId}");
        Task<long> TapRows(HeadlessPlayer player) =>
            db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={player.CharId} AND goid={MarketProtectedTap}");
        Task<long> Sold(uint listing) =>
            db.LongAsync($"SELECT is_sold FROM marketplace WHERE id={listing}");
    }
}
