using System.Text;
using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const int VendorParityNearX = 23555, VendorParityFarX = 27000, VendorParityY = 495, VendorParityZ = 12200;
    public const string MaraItemMerchantUseRpc = "80 c8 d4 04 10 0d 02 00"; // 0x0d1004d4 (Mara Item Merchant, GO 6608, stock 98)

    public static async Task ProveVendorLifecycleParityAsync(HeadlessPlayer buyer, ThrowawayDatabase db)
    {
        // 1. From 34.5 m away (27000,495,12200), using the static merchant (80 c8) is refused with distance notice and zero 81 0d.
        buyer.SkipReceived();
        SendClientPosition(buyer, VendorParityFarX, VendorParityY, VendorParityZ);
        buyer.SendRpc("81 54");
        await buyer.WaitForRpcAsync("81 54");

        int opensBefore = buyer.Received("81 0d").Count;
        buyer.SendRpc(MaraItemMerchantUseRpc);
        await buyer.WaitForTextAsync("Move closer to the vendor to trade.");
        buyer.SendRpc("81 54");
        await buyer.WaitForRpcAsync("81 54");
        Check.Equal(opensBefore, buyer.Received("81 0d").Count, "Out-of-range static vendor open must not emit 81 0d");

        // 2. Move beside Mara Item Merchant (23555,495,12200) -> 80 c8 opens 81 0d immediately; appraise shirt slot 11 flushes 81 12.
        buyer.SkipReceived();
        SendClientPosition(buyer, VendorParityNearX, VendorParityY, VendorParityZ);
        buyer.SendRpc("81 54");
        await buyer.WaitForRpcAsync("81 54");

        buyer.SendRpc(MaraItemMerchantUseRpc);
        await buyer.WaitForRpcAsync("81 0d");

        buyer.SkipReceived();
        buyer.SendRpc("81 11 01 0b"); // Appraise slot 11 (shirt 11666, sell quote 680)
        await buyer.WaitForRpcAsync("81 12 01");

        // 3. Walk 34.5 m away WITHOUT sending 81 10 close -> stale buy (81 0e) and stale appraise (81 11) are refused; cash stays 5000.
        buyer.SkipReceived();
        SendClientPosition(buyer, VendorParityFarX, VendorParityY, VendorParityZ);
        buyer.SendRpc("81 54");
        await buyer.WaitForRpcAsync("81 54");

        int buysBefore = buyer.Received("81 0f").Count;
        buyer.SendRpc("81 0e 04 00 00 00 00"); // Lock Pick (GoID 4, 1000 Info)
        await buyer.WaitForTextAsync("Open a vendor before trading.");
        await buyer.WaitForRpcAsync("81 10 00 00 00 00 00");
        Check.Equal(buysBefore, buyer.Received("81 0f").Count, "Walked-away stale vendor buy must not emit 81 0f");
        Check.Equal(5000L, await db.LongAsync($"SELECT cash FROM characters WHERE charId={buyer.CharId}"),
            "Walked-away stale vendor buy keeps player Info intact");

        int appraisesBefore = buyer.Received("81 12").Count;
        buyer.SkipReceived();
        buyer.SendRpc("81 11 01 0b");
        await buyer.WaitForTextAsync("Open a vendor before trading.");
        buyer.SendRpc("81 54");
        await buyer.WaitForRpcAsync("81 54");
        Check.Equal(appraisesBefore, buyer.Received("81 12").Count, "Walked-away stale vendor appraise must not emit 81 12");

        // 4. Walk back beside Mara Item Merchant -> reopen 80 c8 -> buy Lock Pick (81 0e) succeeds (81 0f, Info 5000 -> 4000).
        buyer.SkipReceived();
        SendClientPosition(buyer, VendorParityNearX, VendorParityY, VendorParityZ);
        buyer.SendRpc("81 54");
        await buyer.WaitForRpcAsync("81 54");

        buyer.SendRpc(MaraItemMerchantUseRpc);
        await buyer.WaitForRpcAsync("81 0d");

        buyer.SkipReceived();
        buyer.SendRpc("81 0e 04 00 00 00 00");
        await buyer.WaitForRpcAsync("81 0f 04 00 00 00");
        Check.Equal(4000L, await db.LongAsync($"SELECT cash FROM characters WHERE charId={buyer.CharId}"),
            "In-range reopened vendor purchase debits 1000 Info");

        // 5. Explicit close (81 10 ... 01) invalidates session -> subsequent buy refused, Info stays 4000.
        buyer.SkipReceived();
        buyer.SendRpc("81 10 00 00 00 00 01");
        buyer.SendRpc("81 54");
        await buyer.WaitForRpcAsync("81 54");
        buyer.SendRpc("81 0e 04 00 00 00 00");
        await buyer.WaitForTextAsync("Open a vendor before trading.");
        await buyer.WaitForRpcAsync("81 10 00 00 00 00 00");
        Check.Equal(4000L, await db.LongAsync($"SELECT cash FROM characters WHERE charId={buyer.CharId}"),
            "Closed vendor session refuses subsequent buy");
        Check.Equal(0, buyer.World.Problems.Count, "No protocol problems in vendor lifecycle parity");
    }

    private static async Task VendorLifecycleParity(ScenarioContext context)
    {
        var buyer = await context.AddPlayerAsync(new CharacterSeed("VendorParityCsr")
        {
            X = VendorParityNearX,
            Y = VendorParityY,
            Z = VendorParityZ,
            Info = 5000
        });
        await context.Database.ExecuteAsync($"""
            DELETE FROM inventory WHERE charId={buyer.CharId} AND slot<97;
            INSERT INTO inventory (charId,goid,slot,count,purity) VALUES ({buyer.CharId},11666,11,1,0);
            """);
        await buyer.EnterWorldAsync();
        await ProveVendorLifecycleParityAsync(buyer, context.Database);
    }
}
