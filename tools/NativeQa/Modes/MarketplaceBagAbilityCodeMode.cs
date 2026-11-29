using HeadlessClient;
using hds;

namespace NativeQa.Modes;

public sealed class MarketplaceBagAbilityCodeMode : NativeQaMode
{
    private const int X = 17000, Y = 495, Z = 2300;
    private const uint Buyer = 110, Seller = 6111;

    public override string Name => "marketplace-bag-ability-code";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2 }, X, Z, Array.Empty<string>(), new[] {
        $"UPDATE characters SET y={Y},rotation=128 WHERE charId={Buyer};",
        Scenarios.MarketplaceAbilityCodeBagSql(Buyer)
    }, new[] {
        $"UPDATE characters SET x={X},y={Y},z={Z} WHERE charId={Seller};",
        Scenarios.MarketplaceAbilityCodeBagSql(Seller),
        Scenarios.MarketplaceAbilityCodeClearSql
    }, environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[] {
            "CSR starts on verified NAV at Mara Central booth 152 (17000,495,2300), 500 Info, and one Hyper-Dodge code in bag 5. Booth radial > Loading Area > confirm.",
            "In Marketplace Possessions, drag the Hyper-Dodge bag code into Selling and list for 300. Expect 81 2b (41 41 42 b0, bag source 1, slot 5), item 46 descriptor 01 28 00 80 in 81 2c, Fee 9, 491 Info. Reopen Selling and find the named code.",
            "De-list the 300 Info row for the recorded 9 fee. Expect a usable Hyper-Dodge code back in a regular bag slot and 482 Info. In Browse select the Basic Awakened ability-code category (81 24 category 41 41 42 30). Buy QAFriend's 200 Info Hyper-Dodge. Expect another class-46 code in the bag and 282 Info.",
            "Optional same-window transfer check in Equipment > Code Archive: select a bag Hyper-Dodge code and use Move into the archive. One code is consumed and Hyper-Dodge is learned. The other remains in the bag."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        Check.That(NavMesh.Locate(1, X, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
            "Mara Central has a verified outdoor hardline stand");
        Check.Equal(2L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId IN ({Buyer},{Seller}) " +
            $"AND goid={Scenarios.MarketHyperDodge} AND slot=5 AND count=1"), "Both Writer-format bag codes are seeded");

        using var seller = await HeadlessPlayer.LoginAsync(context.Address, "QAFriend", "QAFriend");
        await seller.EnterWorldAsync();
        if (context.StockProbe is { } buyer)
        {
            await buyer.EnterWorldAsync();
            NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, buyer);
            await Scenarios.ProveMarketplaceBagAbilityCodeAsync(buyer, seller, db);
        }
        else
        {
            await Scenarios.PreloadMarketplaceAbilityListingAsync(seller);
        }
        return Array.Empty<byte>();
    }
}
