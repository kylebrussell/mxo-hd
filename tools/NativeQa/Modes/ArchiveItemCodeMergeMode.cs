using HeadlessClient;
using hds;

namespace NativeQa.Modes;

public sealed class ArchiveItemCodeMergeMode : NativeQaMode
{
    private const int X = 17000, Y = 495, Z = 2300;

    public override string Name => "archive-item-code-merge";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2 }, X, Z, Array.Empty<string>(), new[] {
        "UPDATE characters SET y=495,rotation=128 WHERE charId=110;",
        Scenarios.ArchiveItemCodeMergeSql(110)
    }, Array.Empty<string>(), environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[] {
            "CSR starts at verified Mara Central booth 152 (17000,495,2300) with 500 Info. Right-click booth > Loading Area > confirm. Open Equipment > Code Archive. The three Health Pill 1.0 codes have 2, 3, and 4 charges in archive slots 400, 401 and 402.",
            "Left-drag the two-charge row onto the three-charge row. Expect 67 90 01 91 01 01, a 69 00 showing five charges in slot 401, and 5f 90 01 00. Info stays 500.",
            "Drag the remaining four-charge row onto the five-charge row. Expect 67 92 01 91 01 01, a 69 00 showing nine charges in slot 401, and 5f 92 01 00. Info stays 500.",
            "Select the combined row and click Compile once. Expect 60 for slot 401, 69 00 for eight remaining charges, a Health Pill 1.0 in bag 1, 61 00, and 493 Info."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        Check.That(NavMesh.Locate(1, X, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
            "CSR starts at the verified outdoor Mara Central hardline stand");
        Check.Equal(3L, await db.LongAsync($"SELECT COUNT(*) FROM char_abilities WHERE char_id=110 AND " +
            $"((slot=400 AND ability_id={2399 << 7} AND level=2) OR " +
            $"(slot=401 AND ability_id={2399 << 7} AND level=3) OR " +
            $"(slot=402 AND ability_id={CodeStorage.BaseValue(2399)} AND level=3))"),
            "CSR has two direct-charge codes and one four-charge marketplace code for the same item");
        if (context.StockProbe is { } player)
        {
            await player.EnterWorldAsync();
            NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, player);
            await Scenarios.ProveArchiveItemCodeMergeAsync(player, db);
        }
        return Array.Empty<byte>();
    }
}
