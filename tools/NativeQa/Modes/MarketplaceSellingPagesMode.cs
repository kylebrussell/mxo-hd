using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class MarketplaceSellingPagesMode : NativeQaMode
{
    private const int X = 17000, Y = 495, Z = 2300;
    private const uint Seller = 110, OtherSeller = 6113;

    public override string Name => "marketplace-selling-pages";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2 }, X, Z,
        Array.Empty<string>(), new[] { $"UPDATE characters SET y={Y},rotation=128,cash=2000 WHERE charId={Seller};" },
        new[] { Scenarios.MarketplaceSellingFixtureSql(Seller, OtherSeller) },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[] {
            "CSR stands at verified Mara Central NAV (17000,495,2300). Use the booth radial > Loading Area and open Marketplace > Selling.",
            "Expect three automatic pages of 25, 25 and 11 Lock Pick codes. Initial 81 29 cursor is 0, then the stock client sends 81 29 after 94048 and 94098. The 81 2a MoreItems flags are 1/1/0 and Status stays zero.",
            "Scroll Selling to find the Lock Pick code priced at 1,060. Prices 998 and 999 belong to the other-seller and sold controls. De-list the 1,060 row. Expect 81 26 id 94120, one code in Possessions, 32 fee and 1,968 Info.",
            "Close and reopen Marketplace > Selling. Expect 25/25/10, the 1,060 row gone and Info still 1,968."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        Check.That(NavMesh.Locate(1, X, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
            "Mara Central has a verified outdoor hardline stand");
        Check.Equal((long)Scenarios.SellingFixtureCount,
            await db.LongAsync($"SELECT COUNT(*) FROM marketplace WHERE charID={Seller} AND is_sold=0"),
            "All three Selling pages are seeded");
        Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM marketplace WHERE id={Scenarios.SellingFixtureLastId} " +
            $"AND price=1060 AND delistPrice=32 AND charID={Seller}"), "The final page's distinguishable row is seeded");

        if (context.StockProbe is { } seller)
        {
            await seller.EnterWorldAsync();
            NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, seller);
            await Scenarios.ProveMarketplaceSellingPagesAsync(seller, db);
        }
        return Array.Empty<byte>();
    }
}
