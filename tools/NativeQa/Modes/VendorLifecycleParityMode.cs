using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class VendorLifecycleParityMode : NativeQaMode
{
    private const uint Owner = 110;

    public override string Name => "vendor-lifecycle-parity";

    public override NativeQaModePlan Plan { get; } = new(
        new ushort[] { 2 },
        Scenarios.VendorParityNearX,
        Scenarios.VendorParityZ,
        Array.Empty<string>(),
        new[]
        {
            $"DELETE FROM inventory WHERE charId={Owner} AND slot<97;",
            $"INSERT INTO inventory (charId,goid,slot,count,purity) VALUES ({Owner},11666,11,1,0);",
            $"UPDATE characters SET y={Scenarios.VendorParityY},rotation=128,cash=5000 WHERE charId={Owner};"
        },
        Array.Empty<string>(),
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[]
        {
            $"Verified outdoor Mara Central NAV ({Scenarios.VendorParityNearX},{Scenarios.VendorParityY},{Scenarios.VendorParityZ}) directly in front of the real Mara Item Merchant (0x0d1004d4, stock 98); bag slot 11 has a shirt (11666) and Info is 5,000.",
            "Step 1 (open & appraise): Click/interact with the Mara Item Merchant (80 c8) -> vendor window opens immediately (81 0d, 17 items). Select the shirt in bag slot 11 and click Appraise -> 81 12 quote (680) arrives immediately without changing Info.",
            "Step 2 (walk away & reopen): Walk ~35 m east down the street (toward X=27000, Z=12200) -> vendor window closes cleanly (81 10). Walk back to the Mara Item Merchant and open again -> 81 0d reopens cleanly.",
            "Step 3 (buy & close): Buy Lock Pick (1,000 Info) -> 81 0f + bag item + Info 5,000 -> 4,000. Close the vendor window -> 0 CRC."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (var (x, z) in new[] { (Scenarios.VendorParityNearX, Scenarios.VendorParityZ), (Scenarios.VendorParityFarX, Scenarios.VendorParityZ) })
            Check.That(NavMesh.Locate(1, x, Scenarios.VendorParityY, z, out var stand) && !stand.indoors && stand.floorY + 95 == Scenarios.VendorParityY,
                $"Outdoor NAV at {x},{Scenarios.VendorParityY},{z}");

        if (context.StockProbe is { } probe)
        {
            var db = context.OwnedDatabase ?? throw new InvalidOperationException("Vendor lifecycle bootstrap requires a disposable database.");
            await probe.EnterWorldAsync();
            await Scenarios.ProveVendorLifecycleParityAsync(probe, db);
        }
        return Array.Empty<byte>();
    }
}
