namespace HeadlessClient;

public static partial class Scenarios
{
    public const uint CheckoutRefusedId = 97000, CheckoutControlId = 97001;
    public const string CheckoutRefusalConstraint = "qa_marketplace_checkout_sold";

    public static string MarketplaceCheckoutRefusalSql(uint buyer, uint seller) => $"""
        UPDATE characters SET cash=500 WHERE charId IN ({buyer},{seller});
        DELETE FROM inventory WHERE charId={buyer} AND slot BETWEEN 0 AND 96;
        DELETE FROM marketplace WHERE category IN ('30424346','b0424346') OR id IN ({CheckoutRefusedId},{CheckoutControlId});
        INSERT INTO marketplace(id,category,itemID,purity,delistPrice,price,charID,charRep,is_sold,created) VALUES
            ({CheckoutRefusedId},'30424346',7332,201326592,6,200,{seller},1,0,UNIX_TIMESTAMP()),
            ({CheckoutControlId},'30424346',7333,201326592,9,300,{seller},1,0,UNIX_TIMESTAMP());
        ALTER TABLE marketplace ADD CONSTRAINT {CheckoutRefusalConstraint}
            CHECK (charID<>{seller} OR category<>'30424346' OR itemID<>7332 OR price<>200 OR is_sold=0);
        """;

    private static async Task MarketplaceCheckoutRefusal(ScenarioContext context)
    {
        var buyer = await context.AddPlayerAsync(new CharacterSeed("CheckoutBuyer") { X = 17000, Y = 495, Z = 2300, Info = 500 });
        var seller = await context.AddPlayerAsync(new CharacterSeed("CheckoutSeller") { X = 17000, Y = 495, Z = 2300, Info = 500 });
        await context.Database.ExecuteAsync(MarketplaceCheckoutRefusalSql(buyer.CharId, seller.CharId));
        await buyer.EnterWorldAsync();
        await seller.EnterWorldAsync();
        await ProveMarketplaceCheckoutRefusalAsync(buyer, seller, context.Database);
    }

    public static async Task ProveMarketplaceCheckoutRefusalAsync(HeadlessPlayer buyer, HeadlessPlayer seller, ThrowawayDatabase db)
    {
        await ClientActionEnterLoadingArea(buyer);
        var page = await RequestBrowsePageAsync(buyer, 0);
        Check.Equal(55, page.Bytes.Length, "The Code Bit search starts with both checkout fixtures");
        Check.Equal(CheckoutRefusedId, BitConverter.ToUInt32(page.Bytes, 19), "The first row reaches the disposable CHECK");
        Check.Equal(CheckoutControlId, BitConverter.ToUInt32(page.Bytes, 41), "The second row remains a normal purchase");

        int buyerCursor = buyer.World.RpcSnapshot().Count;
        int sellerCursor = seller.World.RpcSnapshot().Count;
        buyer.SendRpc($"81 26 {Le(CheckoutRefusedId)} 07");
        await buyer.WaitForRpcAsync($"81 27 {Le(CheckoutRefusedId)} 07 {Le(0u)} {Le(0u)} {Le(0u)} 9c 02 00 0c");
        await buyer.WaitForTextAsync("Marketplace checkout could not be completed. Your items and information were kept.");
        Check.Equal(500L, await Cash(buyer), "The failed sold update rolls back the buyer's debit");
        Check.Equal(500L, await Cash(seller), "The failed sold update rolls back the seller's credit");
        Check.Equal(0L, await BagCount(7332), "The failed sold update rolls back the delivery");
        Check.Equal(0L, await Sold(CheckoutRefusedId), "The original listing stays unsold");
        Check.Equal(55, (await RequestBrowsePageAsync(buyer, 0)).Bytes.Length, "Both rows are still searchable after rollback");
        Check.That(!buyer.World.RpcSnapshot().Skip(buyerCursor).Any(r => r.Bytes is [0x5e, ..] or [0x80, 0xe4 or 0xe7, ..]),
            "The refused checkout publishes no item or wallet changes");
        Check.That(!seller.World.RpcSnapshot().Skip(sellerCursor).Any(r => r.Bytes is [0x80, 0xe4 or 0xe7, ..] or [0x81, 0x28, ..]),
            "The seller sees no tentative credit or sold notice");

        await Buy(CheckoutControlId, 7333, 300, 200, 800, 7);
        await db.ExecuteAsync($"ALTER TABLE marketplace DROP CONSTRAINT {CheckoutRefusalConstraint}");
        await Buy(CheckoutRefusedId, 7332, 200, 0, 1000, 8);
        Check.Equal(11, (await RequestBrowsePageAsync(buyer, 0)).Bytes.Length,
            "The original retry and the control both leave Browse after their successful checkout");
        Check.Equal(0, buyer.World.Problems.Count + seller.World.Problems.Count, "The checkout replies decode");

        async Task Buy(uint listing, uint item, uint price, uint buyerCash, uint sellerCash, byte slot)
        {
            buyer.SkipReceived();
            seller.SkipReceived();
            buyer.SendRpc($"81 26 {Le(listing)} {slot:x2}");
            await buyer.WaitForRpcAsync($"5e {Le((ushort)slot)} {Le(item)} 00 00 00 0c 01");
            await buyer.WaitForRpcAsync($"80 e4 {Le(buyerCash)} 05 00 00 00");
            await buyer.WaitForRpcAsync($"81 27 {Le(listing)} {slot:x2} {Le(item)} 00 00 00 0c {Le(price)} 00 00 00 00");
            await seller.WaitForRpcAsync($"80 e4 {Le(sellerCash)} 05 00 00 00");
            Check.Equal((long)buyerCash, await Cash(buyer), "Success debits the buyer exactly once");
            Check.Equal((long)sellerCash, await Cash(seller), "Success credits the seller exactly once");
            Check.Equal(1L, await BagCount(item), "Success delivers one bit");
            Check.Equal(1L, await Sold(listing), "Success consumes the listing");
        }

        Task<long> Cash(HeadlessPlayer player) =>
            db.LongAsync($"SELECT cash FROM characters WHERE charId={player.CharId}");
        Task<long> BagCount(uint goid) =>
            db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={buyer.CharId} AND goid={goid}");
        Task<long> Sold(uint listing) =>
            db.LongAsync($"SELECT is_sold FROM marketplace WHERE id={listing}");
    }
}
