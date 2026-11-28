using HeadlessClient;
using hds;

namespace NativeQa.Modes;

public sealed class LoadingAreaCompileRefusalMode : NativeQaMode
{
    private const int X = 17000, Y = 495, Z = 2300;

    public override string Name => "loading-area-compile-refusal";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2 }, X, Z, Array.Empty<string>(), new[] {
        "UPDATE characters SET y=495,rotation=128 WHERE charId=110;",
        Scenarios.LoadingAreaCompileRefusalSql(110)
    }, Array.Empty<string>(), environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[] {
            "CSR starts at verified Mara Central booth 152 (17000,495,2300) with 100 Info and an empty bag. Right-click the booth > Loading Area > confirm. Open Equipment > Code Archive.",
            "Select the Lock Pick code (archive slot 400) and click Compile. It costs 120. Expect 60 00 00 00 00 90 01 00 6b 00, then 5f 08 02 00, 61 04 and 'You do not have enough information to compile this code.' Both codes remain, the bag stays empty and Info stays 100.",
            "In the same Code Archive window, select Redpill Special (archive slot 401) and click Compile. Expect 60 00 00 00 00 91 01 00 6b 00, 5f 91 01 00, one Redpill Special in bag 1, 61 00 and Info 99. The Lock Pick code stays present."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        Check.That(NavMesh.Locate(1, X, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
            "CSR starts at the verified outdoor Mara Central hardline stand");
        Check.Equal(2L, await db.LongAsync($"SELECT COUNT(*) FROM char_abilities WHERE char_id=110 AND " +
            $"((slot=400 AND ability_id={CodeStorage.BaseValue(4)} AND level=0) OR " +
            $"(slot=401 AND ability_id={2565 << 7} AND level=1))"),
            "The two compile sources are seeded in their actual format");
        Check.Equal(100L, await db.LongAsync("SELECT cash FROM characters WHERE charId=110"),
            "The balance covers the revolver quote and is below the Lock Pick quote");
        if (context.StockProbe is { } player)
        {
            await player.EnterWorldAsync();
            NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, player);
            await Scenarios.ProveLoadingAreaCompileRefusalAsync(player, db);
        }
        return Array.Empty<byte>();
    }
}
