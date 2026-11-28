using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class MarketplaceBrowsePagesMode : NativeQaMode
{
    private const int X = 17000, Y = 495, Z = 2300;
    private const uint Buyer = 110, Seller = 6111;

    public override string Name => "marketplace-browse-pages";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2 }, X, Z,
        Array.Empty<string>(), new[] { $"UPDATE characters SET y={Y},rotation=128,cash=2000 WHERE charId={Buyer};" },
        new[] { $"UPDATE characters SET cash=500 WHERE charId={Seller};",
            Scenarios.MarketplaceBrowseFixtureSql(Buyer, Seller) },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[] {
            "CSR stands at verified Mara Central NAV (17000,495,2300). Use booth radial > Loading Area, then open Marketplace and search Codes > Code Fragments > Code Bit.",
            "The first 81 24 has cursor 0. Expect 25 rows and More. Click More twice. The next 81 24 requests carry cursors 95048 and 95098. The 81 25 pages have 25/25/11 rows and MoreItems 1/1/0.",
            "Buy the only Code Bit 2, priced at 300 on page 3. Expect 81 26 for listing 95120, one Code Bit 2 in the bag and 1,700 Info.",
            "Restart the Code Bit search. Fetch More twice. Expect pages 25/25/10 and final More disabled. All remaining rows are Code Bit 1."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        Check.That(NavMesh.Locate(1, X, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
            "Mara Central has a verified outdoor hardline stand");
        Check.Equal(61L, await db.LongAsync($"SELECT COUNT(*) FROM marketplace WHERE charID={Seller} " +
            "AND category='30424346' AND is_sold=0"), "Three Code Bit pages are seeded");
        Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM marketplace WHERE id={Scenarios.BrowseLastId} " +
            $"AND itemID=7333 AND price=300 AND charID={Seller}"), "The final page's distinguishable Code Bit 2 is seeded");

        if (context.StockProbe is { } buyer)
        {
            await buyer.EnterWorldAsync();
            NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, buyer);
            await Scenarios.ProveMarketplaceBrowsePagesAsync(buyer, Seller, db);
        }
        return Array.Empty<byte>();
    }
}
