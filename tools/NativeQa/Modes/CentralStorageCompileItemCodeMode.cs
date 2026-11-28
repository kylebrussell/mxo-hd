using HeadlessClient;
using hds;

namespace NativeQa.Modes;

public sealed class CentralStorageCompileItemCodeMode : NativeQaMode
{
    private const int X = 17000, Y = 495, Z = 2300;

    public override string Name => "central-storage-compile-item-code";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2 }, X, Z, Array.Empty<string>(), new[] {
        "UPDATE characters SET y=495,rotation=128 WHERE charId=110;",
        Scenarios.CentralStorageCompileItemCodeSql(110)
    }, Array.Empty<string>(), environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[] {
            "CSR starts at verified Mara Central booth 152 (17000,495,2300) with 500 Info and an empty bag. Right-click the booth > Loading Area > confirm. Open Central Storage > Equipment.",
            "If Lock Pick is offered on the storage side, select its code and try Move to bag. Any 62 for slot 400 should give 'Use Compile in the Code Archive' with no bag add, charge use or Info change. If stock only offers Compile for that row, record that and proceed.",
            "Move Code Bit 1 x3 from the storage side to the bag. Expect 62 for slot 401, archive 5f 91 01 00 and a bag 5e, all three bits in the bag, and 500 Info.",
            "In Equipment > Code Archive, select the two-charge Lock Pick code and click Compile once. Expect 60 for slot 400 (Item may be zero), 69 00 for one remaining charge, a single Lock Pick bag add, 61 00 and 380 Info. Compile once more for archive 5f, a second Lock Pick and 260 Info."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        Check.That(NavMesh.Locate(1, X, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
            "CSR starts at the verified outdoor Mara Central hardline stand");
        Check.Equal(2L, await db.LongAsync($"SELECT COUNT(*) FROM char_abilities WHERE char_id=110 AND " +
            $"((slot=400 AND ability_id={CodeStorage.BaseValue(4)} AND level=1) OR " +
            $"(slot=401 AND ability_id={CodeStorage.BaseValue(7332)} AND level=2))"),
            "CSR owns a two-charge marketplace-format Lock Pick code and a separate Code Bit stack");
        if (context.StockProbe is { } player)
        {
            await player.EnterWorldAsync();
            NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, player);
            await Scenarios.ProveCentralStorageCompileItemCodeAsync(player, db);
        }
        return Array.Empty<byte>();
    }
}
