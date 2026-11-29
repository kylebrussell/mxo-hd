using HeadlessClient;
using hds;

namespace NativeQa.Modes;

public sealed class ArchiveCompileQuoteMode : NativeQaMode
{
    private const int X = 17000, Y = 495, Z = 2300;

    public override string Name => "archive-compile-quote";
    public override NativeQaModePlan Plan { get; } = new(StockAbilityProfile.Profile(2, 17, 277).Order().ToArray(), X, Z,
        Array.Empty<string>(), new[] {
            "UPDATE characters SET y=495,rotation=128 WHERE charId=110;",
            Scenarios.ArchiveCompileQuoteSql(110)
        }, Array.Empty<string>(), environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[] {
            "CSR starts on verified NAV at the Mara Central booth 152 (17000,495,2300) with 116 Info. Inventory > bag 1 Code Compiler > right-click > Activate Item.",
            "Select either one-charge Health Pill 1.0 code in the in-world Compiler. Record its quote and compile once in about 3 s: 61 00, one pill and a debit matching the quote. CSR native used 8 Info (116 to 108). Close the Compiler.",
            "Booth radial > Loading Area > confirm. Open Equipment > Code Archive. Select the remaining Health Pill 1.0 code and check Cost 7. Compile once: 61 00, a second pill and 7 Info spent. CSR native had 101 Info left.",
            "In the same window, select the Lock Pick code and check Cost 100. Compile once: 61 00, one Lock Pick and 100 Info spent. CSR native finished with 1 Info. Both archive codes disappear after their last charge."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase ?? throw new InvalidOperationException("Compile QA requires a disposable database.");
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        Check.That(NavMesh.Locate(1, X, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
            "CSR starts at the verified outdoor Mara Central hardline stand");
        Check.Equal(3L, await db.LongAsync("SELECT COUNT(*) FROM char_abilities WHERE char_id=110 AND " +
            $"((slot IN (410,411) AND ability_id={2399 << 7} AND level=1) OR " +
            $"(slot=412 AND ability_id={CodeStorage.BaseValue(4)} AND level=0))"),
            "Two Writer-format pills and one marketplace-format Lock Pick are seeded");
        Check.Equal(116L, await db.LongAsync("SELECT cash FROM characters WHERE charId=110"),
            "CSR starts with enough Info for all three compiles");
        if (context.StockProbe is { } player)
        {
            await player.EnterWorldAsync();
            NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, player);
            await Scenarios.ProveArchiveCompileQuoteAsync(player, db);
        }
        return Array.Empty<byte>();
    }
}
