using HeadlessClient;
using hds;

namespace NativeQa.Modes;

public sealed class MarketplaceBagStacksMode : NativeQaMode
{
    private const int X = 17000, Y = 495, Z = 2300;
    private const uint Seller = 110, Peer = 6111;

    public override string Name => "marketplace-bag-stacks";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2 }, X, Z, Array.Empty<string>(), new[] {
        $"UPDATE characters SET y={Y},rotation=128 WHERE charId={Seller};"
    }, new[] {
        $"UPDATE characters SET x={X},y={Y},z={Z} WHERE charId={Peer};",
        Scenarios.MarketplaceBagStacksSql(Seller, Peer)
    }, environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[] {
            "CSR starts at verified Mara Central booth 152 (17000,495,2300), 50,000 Info, Code Bit 8 x20 in bag slot 5. Booth radial > Loading Area > confirm.",
            "From Marketplace Possessions, drag the whole Code Bit 8 stack into Selling and list at 20,000. Expect 81 2b for bag 5, 81 2c with descriptor 00 00 4c 00, fee 600, Info 49,400 and bag 5 empty. Reopen Selling and de-list the 20,000 row.",
            "De-list returns x20 in one bag slot (5e amount 4c and 81 27 success) and Info 48,800. In Browse > Codes > Code Fragments > Code Bit, buy the remaining Code Bit 8 listing at 9,000. Expect a second stack of x9 (5e amount 20), Info 39,800, and an empty fresh search. On relog, check both counts persist."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        Check.That(NavMesh.Locate(1, X, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
            "Mara Central has a verified outdoor hardline stand");
        Check.Equal(20L, await db.LongAsync($"SELECT count FROM inventory WHERE charId={Seller} AND slot=5 " +
            $"AND goid={Scenarios.StackMarketItem}"), "CSR starts with twenty Code Bits");
        Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM marketplace WHERE id={Scenarios.StackMarketLegacyId} " +
            "AND is_sold=0 AND purity=2097152 AND price=9000"), "The older listing starts with nine Code Bits");
        if (context.StockProbe is { } seller)
        {
            using var peer = await HeadlessPlayer.LoginAsync(context.Address, "QAFriend", "QAFriend");
            await seller.EnterWorldAsync();
            await peer.EnterWorldAsync();
            NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, seller);
            await Scenarios.ProveMarketplaceBagStacksAsync(seller, peer, db);
        }
        return Array.Empty<byte>();
    }
}
