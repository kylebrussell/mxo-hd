namespace HeadlessClient;

public static partial class Scenarios
{
    public const uint StackMarketItem = 7339, StackMarketLegacyId = 99000;
    private const uint StackMarketPrice = 20000, StackMarketFee = 600;
    private const string StackMarketTwenty = "ab 1c 00 00 00 00 4c 00";
    private const string StackMarketNine = "ab 1c 00 00 00 00 20 00";

    public static string MarketplaceBagStacksSql(uint seller, uint peer) => $"""
        UPDATE characters SET cash=50000 WHERE charId IN ({seller},{peer});
        DELETE FROM inventory WHERE charId IN ({seller},{peer}) AND slot BETWEEN 0 AND 96;
        INSERT INTO inventory(charId,goid,slot,count,purity) VALUES({seller},{StackMarketItem},5,20,0);
        DELETE FROM marketplace WHERE charID={seller} OR category IN ('30424346','b0424346') OR id={StackMarketLegacyId};
        INSERT INTO marketplace(id,category,itemID,purity,delistPrice,price,charID,charRep,is_sold,created) VALUES
            ({StackMarketLegacyId},'30424346',{StackMarketItem},2097152,270,9000,{peer},1,0,UNIX_TIMESTAMP());
        """;

    private static async Task MarketplaceBagStacks(ScenarioContext context)
    {
        var seller = await context.AddPlayerAsync(new CharacterSeed("StackSeller") { X = 17000, Y = 495, Z = 2300 });
        var peer = await context.AddPlayerAsync(new CharacterSeed("StackBuyer") { X = 17000, Y = 495, Z = 2300 });
        await context.Database.ExecuteAsync(MarketplaceBagStacksSql(seller.CharId, peer.CharId));
        await seller.EnterWorldAsync();
        await peer.EnterWorldAsync();
        await ProveMarketplaceBagStacksAsync(seller, peer, context.Database);
    }

    public static async Task ProveMarketplaceBagStacksAsync(HeadlessPlayer seller, HeadlessPlayer peer, ThrowawayDatabase db)
    {
        await ClientActionEnterLoadingArea(seller);
        uint own = await List(5, 49400);
        seller.SendRpc("81 29 00 00 00 00 01");
        await seller.WaitForRpcAsync($"81 2a 09 00 00 00 00 00 00 18 00 {StackMarketTwenty} {Le(own)} {Le(StackMarketPrice)} {Le(StackMarketFee)}");
        await Buy(seller, own, 5, StackMarketTwenty, StackMarketFee, 48800);
        Check.Equal(20L, await BagStack(seller, 5), "De-list restores the full stack");

        var legacyPage = await RequestBrowsePageAsync(seller, 0);
        Check.Equal(33, legacyPage.Bytes.Length, "Only the nine-bit listing remains");
        Check.Equal(0x00200000u, BitConverter.ToUInt32(legacyPage.Bytes, 15), "The older listing still shows nine");
        await Buy(seller, StackMarketLegacyId, 6, StackMarketNine, 9000, 39800);
        Check.Equal(9L, await BagStack(seller, 6), "Checkout preserves the decoded quantity in SQL");

        own = await List(5, 39200);
        await ClientActionEnterLoadingArea(peer);
        var freshPage = await RequestBrowsePageAsync(peer, 0);
        Check.Equal(33, freshPage.Bytes.Length, "Only the relisted twenty-bit stack is searchable");
        Check.Equal(0x004c0000u, BitConverter.ToUInt32(freshPage.Bytes, 15), "Browse publishes the captured amount 4c");
        await Buy(peer, own, 7, StackMarketTwenty, StackMarketPrice, 39000);
        await seller.WaitForRpcAsync($"81 28 {Le(own)} {StackMarketTwenty} {Le(StackMarketPrice)} {Le(19400u)}");
        Check.Equal(20L, await BagStack(peer, 7), "A buyer receives twenty in one bag slot");
        Check.Equal(9L, await BagStack(seller, 6), "Selling another stack leaves the bought nine intact");
        Check.Equal(59200L, await db.LongAsync($"SELECT cash FROM characters WHERE charId={seller.CharId}"),
            "The buyer pays once and the seller receives the posted price");

        await db.ExecuteAsync($"INSERT INTO inventory(charId,goid,slot,count,purity) VALUES({seller.CharId},{StackMarketItem},8,65,0)");
        seller.SendRpc($"81 2b 46 43 42 30 {Le(StackMarketPrice)} 01 08 00 00 00 00 00");
        await seller.WaitForRpcAsync("81 2c 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 01 08 00 00 00 00 00 9c 02 00 0c");
        Check.Equal(65L, await BagStack(seller, 8), "An unrepresentable stack stays in the bag");
        Check.Equal(59200L, await db.LongAsync($"SELECT cash FROM characters WHERE charId={seller.CharId}"),
            "An invalid listing charges no fee");
        Check.Equal(0, seller.World.Problems.Count + peer.World.Problems.Count, "Marketplace packets decode");

        async Task<uint> List(byte slot, uint cash)
        {
            seller.SendRpc($"81 2b 46 43 42 30 {Le(StackMarketPrice)} 01 {slot:x2} 00 00 00 00 00");
            await seller.WaitForRpcAsync($"5f {slot:x2} 00 01");
            await seller.WaitForRpcAsync($"80 e4 {Le(cash)} 05 00 00 00");
            var posted = await seller.WaitForRpcAsync($"81 2c ?? ?? ?? ?? {StackMarketTwenty} {Le(StackMarketPrice)} " +
                $"{Le(StackMarketFee)} 01 {slot:x2} 00 00 00 00 00 00 00 00 00");
            Check.Equal(0L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={seller.CharId} AND slot={slot}"),
                "Listing escrows the entire source slot");
            uint id = BitConverter.ToUInt32(posted.Bytes, 2);
            Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM marketplace WHERE id={id} AND purity=4980736 AND is_sold=0"),
                "The count is stored in the escrow descriptor");
            return id;
        }

        async Task Buy(HeadlessPlayer buyer, uint listing, byte slot, string wireItem, uint price, uint cash)
        {
            buyer.SendRpc($"81 26 {Le(listing)} {slot:x2}");
            await buyer.WaitForRpcAsync($"5e {slot:x2} 00 {wireItem} 01");
            await buyer.WaitForRpcAsync($"80 e4 {Le(cash)} 05 00 00 00");
            await buyer.WaitForRpcAsync($"81 27 {Le(listing)} {slot:x2} {wireItem} {Le(price)} 00 00 00 00");
        }

        Task<long> BagStack(HeadlessPlayer player, byte slot) => db.LongAsync(
            $"SELECT count FROM inventory WHERE charId={player.CharId} AND slot={slot} AND goid={StackMarketItem}");
    }
}
