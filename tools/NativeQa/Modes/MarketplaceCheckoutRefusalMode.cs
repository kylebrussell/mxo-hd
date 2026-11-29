using HeadlessClient;
using hds;

namespace NativeQa.Modes;

public sealed class MarketplaceCheckoutRefusalMode : NativeQaMode
{
    private const int X = 17000, Y = 495, Z = 2300;
    private const uint Buyer = 110, Seller = 6111;

    public override string Name => "marketplace-checkout-refusal";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2 }, X, Z, Array.Empty<string>(), new[] {
        $"UPDATE characters SET y={Y},rotation=128 WHERE charId={Buyer};"
    }, new[] {
        $"UPDATE characters SET x={X},y={Y},z={Z} WHERE charId={Seller};",
        Scenarios.MarketplaceCheckoutRefusalSql(Buyer, Seller)
    }, environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[] {
            "CSR has 500 Info at verified Mara Central booth 152 (17000,495,2300). Booth radial > Loading Area > confirm. In Marketplace > Browse, search Code Bit.",
            "Buy Code Bit 1 for 200 Info (listing 97000). A disclosed disposable CHECK refuses its final sold write. Expect [MARKET] Purchase transaction rolled back, 81 27 status 9c 02 00 0c, and 'Marketplace checkout could not be completed. Your items and information were kept.' Info stays 500, the bag stays empty and the listing remains.",
            "Dismiss the stock modal. In the same Marketplace window, buy Code Bit 2 for 300 Info (listing 97001). Expect 81 27 status zero, one Code Bit 2 in the bag, and 200 Info. Search Code Bit again and expect only Code Bit 1 at 200."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        Check.That(NavMesh.Locate(1, X, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
            "Mara Central has a verified outdoor hardline stand");
        Check.Equal(2L, await db.LongAsync($"SELECT COUNT(*) FROM marketplace WHERE charID={Seller} AND is_sold=0 " +
            $"AND id IN ({Scenarios.CheckoutRefusedId},{Scenarios.CheckoutControlId})"), "Both Code Bit listings are seeded");
        Check.Equal(1L, await db.LongAsync("SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS " +
            $"WHERE CONSTRAINT_SCHEMA=DATABASE() AND TABLE_NAME='marketplace' AND CONSTRAINT_NAME='{Scenarios.CheckoutRefusalConstraint}'"),
            "The checkout fault is armed in the disposable database");
        if (context.StockProbe is not { } buyer) return Array.Empty<byte>();

        using var seller = await HeadlessPlayer.LoginAsync(context.Address, "QAFriend", "QAFriend");
        await seller.EnterWorldAsync();
        await buyer.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, buyer);
        await Scenarios.ProveMarketplaceCheckoutRefusalAsync(buyer, seller, db);
        return Array.Empty<byte>();
    }
}
