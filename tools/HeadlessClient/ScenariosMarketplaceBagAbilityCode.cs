using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const uint MarketHyperDodge = 0x80002800;
    private const string AbilityCodeMarketItem = "2e 00 00 00 01 28 00 80";
    private const string MarketAbilityFilter = "81 24 41 41 42 30 00 00 00 00 00 00 00 00 19 00 ff c9 9a 3b 00 00 00 00 01 00 00";

    public static string MarketplaceAbilityCodeBagSql(uint character) => $"""
        UPDATE characters SET cash=500 WHERE charId={character};
        DELETE FROM inventory WHERE charId={character} AND slot BETWEEN 0 AND 96;
        INSERT INTO inventory(charId,goid,slot,count,purity) VALUES({character},{MarketHyperDodge},5,1,0);
        DELETE FROM char_abilities WHERE char_id={character} AND slot BETWEEN 0 AND 519;
        INSERT INTO char_abilities(char_id,slot,ability_id,level,is_loaded,ability_name) VALUES
          ({character},400,2147485696,1,1,'Awakened'),({character},401,2147501056,1,1,'Self Defense');
        """;

    public const string MarketplaceAbilityCodeClearSql = "DELETE FROM marketplace WHERE category IN ('30424141','b0424141');";

    private static async Task MarketplaceBagAbilityCode(ScenarioContext context)
    {
        var buyer = await context.AddPlayerAsync(new CharacterSeed("AbilityBuyer") { X = 17000, Y = 495, Z = 2300, Info = 500 });
        var seller = await context.AddPlayerAsync(new CharacterSeed("AbilitySeller") { X = 17000, Y = 495, Z = 2300, Info = 500 });
        var db = context.Database;
        await db.ExecuteAsync(MarketplaceAbilityCodeBagSql(buyer.CharId) + "\n" +
            MarketplaceAbilityCodeBagSql(seller.CharId) + "\n" + MarketplaceAbilityCodeClearSql);
        await buyer.EnterWorldAsync();
        await seller.EnterWorldAsync();
        await ProveMarketplaceBagAbilityCodeAsync(buyer, seller, db);
    }

    public static async Task<uint> PreloadMarketplaceAbilityListingAsync(HeadlessPlayer seller)
    {
        await ClientActionEnterLoadingArea(seller);
        return await ListMarketplaceAbilityCodeAsync(seller, 200);
    }

    private static async Task<uint> ListMarketplaceAbilityCodeAsync(HeadlessPlayer seller, uint price)
    {
        uint fee = price == 200 ? 6u : 9u;
        seller.SendRpc($"81 2b 41 41 42 b0 {Le(price)} 01 05 00 00 00 00 00");
        await seller.WaitForRpcAsync("5f 05 00 01");
        await seller.WaitForRpcAsync($"80 e4 {Le(500u - fee)} 05 00 00 00");
        var reply = await seller.WaitForRpcAsync($"81 2c ?? ?? ?? ?? {AbilityCodeMarketItem} {Le(price)} {Le(fee)} 01 05 00 00 00 00 00 00 00 00 00");
        return BitConverter.ToUInt32(reply.Bytes, 2);
    }

    public static async Task ProveMarketplaceBagAbilityCodeAsync(HeadlessPlayer buyer, HeadlessPlayer seller, ThrowawayDatabase db)
    {
        uint other = await PreloadMarketplaceAbilityListingAsync(seller);
        // Older builds stored the right bag GOID with the ordinary default item descriptor.
        await db.ExecuteAsync($"UPDATE marketplace SET purity=201326592 WHERE id={other}");
        await ClientActionEnterLoadingArea(buyer);

        buyer.SendRpc("81 2b 49 54 4f 74 2c 01 00 00 01 05 00 00 00 00 00");
        await buyer.WaitForTextAsync("Only owned ability codes in their own category can be listed.");
        Check.Equal(1L, await BagCount(5), "A mismatched category keeps the source");
        Check.Equal(500L, await Cash(buyer), "A mismatched category charges no fee");
        uint own = await ListMarketplaceAbilityCodeAsync(buyer, 300);
        Check.Equal(0L, await BagCount(5), "Listing consumes one owned code");
        Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM marketplace WHERE id={own} " +
            $"AND (itemID & 4294967295)={MarketHyperDodge} AND category='b0424141' AND is_sold=0"),
            "The listing keeps the stored ability identity");
        buyer.SendRpc("81 29 00 00 00 00 01");
        await buyer.WaitForRpcAsync($"81 2a 09 00 00 00 00 00 00 18 00 {AbilityCodeMarketItem} {Le(own)} {Le(300u)} {Le(9u)}");

        buyer.SendRpc($"81 26 {Le(own)} 00");
        await buyer.WaitForRpcAsync($"5e 01 00 {AbilityCodeMarketItem} 01");
        await buyer.WaitForRpcAsync($"81 27 {Le(own)} 01 {AbilityCodeMarketItem} {Le(9u)} 00 00 00 00");
        Check.Equal(1L, await BagCount(1), "De-list restores a usable code in the first normal bag slot");
        Check.Equal(482L, await Cash(buyer), "Listing and De-list charge the two recorded nine-Info fees");

        buyer.SendRpc(MarketAbilityFilter);
        await buyer.WaitForRpcAsync($"81 25 09 00 00 00 00 00 00 16 00 {AbilityCodeMarketItem} {Le(other)} {Le(200u)}");
        buyer.SendRpc($"81 26 {Le(other)} 00");
        await buyer.WaitForRpcAsync($"5e 02 00 {AbilityCodeMarketItem} 01");
        await buyer.WaitForRpcAsync($"81 27 {Le(other)} 02 {AbilityCodeMarketItem} {Le(200u)} 00 00 00 00");
        await seller.WaitForRpcAsync($"80 e4 {Le(694u)} 05 00 00 00");
        Check.Equal(1L, await BagCount(2), "The older listing buys into a normal bag slot with its canonical ability GOID");
        Check.Equal(282L, await Cash(buyer), "Only the actual asking price is debited");
        Check.Equal(694L, await Cash(seller), "The seller receives the asking price");

        buyer.SendRpc("62 02 00 6b 00 01");
        await buyer.WaitForRpcAsync("81 18 01 01 00 00 00 00");
        Check.Equal(0L, await BagCount(2), "Uploading consumes the bought code");
        Check.Equal(1L, await BagCount(1), "The de-listed code stays in the bag");
        Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM char_abilities WHERE char_id={buyer.CharId} " +
            $"AND (ability_id & 4294967295)={MarketHyperDodge} AND level=1 AND is_loaded=0"),
            "The purchased code learns one unloaded rank-1 Hyper-Dodge");
        Check.Equal(0, buyer.World.Problems.Count + seller.World.Problems.Count, "Stock packets decode");

        Task<long> Cash(HeadlessPlayer player) => db.LongAsync($"SELECT cash FROM characters WHERE charId={player.CharId}");
        Task<long> BagCount(int slot) => db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={buyer.CharId} " +
            $"AND slot={slot} AND goid={MarketHyperDodge} AND count=1 AND purity=0");
    }
}
