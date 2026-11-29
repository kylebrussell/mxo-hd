using HeadlessClient;
using hds;

namespace NativeQa.Modes;

public sealed class MarketplaceNonTradeableMode : NativeQaMode
{
    private const int X = 17000, Y = 495, Z = 2300;
    private const uint Buyer = 110, Seller = 6111;

    public override string Name => "marketplace-nontradeable";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2 }, X, Z, Array.Empty<string>(), new[] {
        $"UPDATE characters SET y={Y},rotation=128 WHERE charId={Buyer};",
        Scenarios.MarketplaceNonTradeableBagSql(Buyer)
    }, new[] {
        $"UPDATE characters SET x={X},y={Y},z={Z} WHERE charId={Seller};",
        Scenarios.MarketplaceNonTradeableListingsSql(Seller)
    }, environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[] {
            "CSR starts with 500 Info at verified Mara Central booth 152 (17000,495,2300). Booth radial > Loading Area > confirm.",
            "In Marketplace > Browse, search Code Bit. The fixture seeds a 200 Info Datamine Tap 1 (96000) and a 300 Info Code Bit 2 (96001). Expect only the 300 Info Code Bit 2 row and More disabled.",
            "Buy Code Bit 2. Expect 81 27 for 96001 with status 0, one Code Bit 2 in the bag and 200 Info. Search Code Bit again. Expect an empty list and More disabled.",
            "Headless QA also checks a cached buy of 96000 returning stock unavailable status 98 02 00 0c, and verifies that the seller can still see and withdraw the tap from Selling."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        Check.That(NavMesh.Locate(1, X, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
            "Mara Central has a verified outdoor hardline stand");
        Check.That(DataMining.Find(47276)?.NonTradeable == true,
            "The fixture tap inherits the shipped non-tradeable restriction");
        Check.Equal(2L, await db.LongAsync($"SELECT COUNT(*) FROM marketplace WHERE charID={Seller} AND is_sold=0 " +
            $"AND id IN ({Scenarios.ProtectedMarketListing},{Scenarios.ControlMarketListing})"),
            "The protected and control listings both exist in the fixture database");
        Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={Buyer} AND slot=5 AND goid=47276"),
            "CSR's bag has one protected tap for the headless listing check");
        if (context.StockProbe is not { } buyer) return Array.Empty<byte>();

        using var seller = await HeadlessPlayer.LoginAsync(context.Address, "QAFriend", "QAFriend");
        await seller.EnterWorldAsync();
        await buyer.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, buyer);
        await Scenarios.ProveMarketplaceNonTradeableAsync(buyer, seller, db);
        return Array.Empty<byte>();
    }
}
