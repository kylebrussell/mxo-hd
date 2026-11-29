using HeadlessClient;
using hds;

namespace NativeQa.Modes;

public sealed class MarketplaceSaleNoticeMode : NativeQaMode
{
    private const int X = 17000, Y = 495, Z = 2300;
    private const uint Seller = 110, Buyer = 6111;

    public override string Name => "marketplace-sale-notice";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2 }, X, Z, Array.Empty<string>(), new[] {
        $"UPDATE characters SET y={Y},rotation=128 WHERE charId={Seller};"
    }, new[] {
        $"UPDATE characters SET x={X},y={Y},z={Z} WHERE charId={Buyer};",
        Scenarios.MarketplaceSaleNoticeSql(Seller, Buyer)
    }, environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[] {
            "CSR is at verified Mara Central booth 152 (17000,495,2300), 500 Info. Booth radial > Loading Area > confirm. Open Marketplace > Selling. Code Bit 1 is 200 and Code Bit 2 is 300.",
            """Keep Selling open and send {"actor":"QAFriend","action":"market-buy"}. The headless helper buys Code Bit 2 with stock 81 26. Expect seller 81 28 for 98001, class 7333, price 300, profit 291, wallet 800. Verify only Code Bit 2 disappears without reopening the window.""",
            "In the same Selling window, de-list Code Bit 1 (fee 6). Expect it back in the bag, Info 794, and Selling empty on reopen."
        });

    private HeadlessPlayer? loadingAreaBuyer;
    internal override bool HelperConnectionReady(HeadlessPlayer helper) =>
        ReferenceEquals(helper, loadingAreaBuyer) ? !helper.World.CurrentOwnViewLife().OwnViewReady
            : base.HelperConnectionReady(helper);

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        Check.That(NavMesh.Locate(1, X, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
            "Mara Central has a verified outdoor hardline stand");
        var buyer = await HeadlessPlayer.LoginAsync(context.Address, "QAFriend", "QAFriend");
        context.Helpers.Add(buyer.Handle, buyer);
        Check.Equal(Buyer, buyer.CharId, "The helper is the seeded buyer");
        await buyer.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, buyer);
        await Scenarios.PrepareMarketplaceSaleBuyerAsync(buyer);
        loadingAreaBuyer = buyer;
        if (context.StockProbe is { } seller)
        {
            await seller.EnterWorldAsync();
            NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, seller);
            await Scenarios.ProveMarketplaceSaleNoticeAsync(seller, buyer, context.OwnedDatabase!);
        }
        return Array.Empty<byte>();
    }

    internal static async Task<string> SendActionAsync(HeadlessPlayer actor, ThrowawayDatabase db)
    {
        if (actor.CharId != Buyer) throw new ArgumentException("Use QAFriend for the Marketplace purchase.");
        await Scenarios.BuyMarketplaceSaleControlAsync(actor, db, Seller);
        return "Bought Code Bit 2 for 300. CSR has 800 Info and Code Bit 1 remains listed.";
    }
}
