using HeadlessClient;
using hds;

namespace NativeQa.Modes;

public sealed class ArchiveItemCodeRecycleMode : NativeQaMode
{
    private const int X = 17000, Y = 495, Z = 2300;

    public override string Name => "archive-item-code-recycle";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2 }, X, Z, Array.Empty<string>(), new[] {
        "UPDATE characters SET y=495,rotation=128 WHERE charId=110;",
        Scenarios.ArchiveItemCodeRecycleSql(110, "CSR_Tester")
    }, Array.Empty<string>(), environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[] {
            "CSR starts at verified Mara Central booth 152 (17000,495,2300) with 500 Info. Right-click booth > Loading Area > confirm. Open Equipment > Code Archive.",
            "Select the two-charge Health Pill 1.0 code and click Recycle. Record the 3 Info quote, then confirm. Expect 5d 90 01 00 01. A disclosed disposable-DB CHECK refuses the 503 balance. The refusal chat appears, the code stays with two charges, and Info stays 500.",
            "Select the Lock Pick code and confirm Recycle for 50. Expect 5d 91 01 00 01, Info 550, and archive 5f 91 01 00. The Health Pill code stays.",
            "In the same Code Archive window, select the Health Pill code and recycle again for 3. Expect 5f 90 01 00 and Info 553. Both item-code rows are now gone."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        Check.That(NavMesh.Locate(1, X, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
            "CSR starts at the verified outdoor Mara Central hardline stand");
        Check.Equal(2L, await db.LongAsync($"SELECT COUNT(*) FROM char_abilities WHERE char_id=110 AND " +
            $"((slot=400 AND ability_id={2399 << 7} AND level=2) OR " +
            $"(slot=401 AND ability_id={CodeStorage.BaseValue(4)} AND level=1))"),
            "Both code encodings are present with two charges");
        Check.Equal(1L, await db.LongAsync("SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS " +
            "WHERE CONSTRAINT_SCHEMA=DATABASE() AND TABLE_NAME='characters' AND CONSTRAINT_NAME='qa_archive_recycle'"),
            "The disposable database has the disclosed payout fault");
        if (context.StockProbe is { } player)
        {
            await player.EnterWorldAsync();
            NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, player);
            await Scenarios.ProveArchiveItemCodeRecycleAsync(player, db);
        }
        return Array.Empty<byte>();
    }
}
