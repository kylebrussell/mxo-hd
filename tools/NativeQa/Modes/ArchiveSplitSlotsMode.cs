using HeadlessClient;
using hds;

namespace NativeQa.Modes;

public sealed class ArchiveSplitSlotsMode : NativeQaMode
{
    private const int X = 17000, Y = 495, Z = 2300;

    public override string Name => "archive-split-slots";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2 }, X, Z, Array.Empty<string>(), new[] {
        "UPDATE characters SET y=495,rotation=128 WHERE charId=110;",
        Scenarios.ArchiveSplitSlotsSql(110)
    }, Array.Empty<string>(), environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[] {
            "CSR starts at verified Mara Central booth 152 (17000,495,2300) with 500 Info. Right-click booth > Loading Area > confirm. Open Equipment > Code Archive. Find the Code Bit 1 rows with six and two units (archive slots 400 and 401).",
            "Right-click the six-unit row > Split Quantity..., enter 3, then OK. Drop the split amount on the two-unit Code Bit 1 row in the archive. Expect 68 90 91 03 00 00 00 01 and two 69 00 updates for slots 400 and 401 (three and five units). Info stays 500.",
            "Close and reopen Equipment > Code Archive. The two Code Bit 1 rows should still show three and five. Bootstrap separately exercises ambiguity and a late SQL failure, then retries the exact split."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        Check.That(NavMesh.Locate(1, X, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
            "CSR starts at the verified outdoor Mara Central hardline stand");
        Check.Equal(2L, await db.LongAsync(
            $"SELECT COUNT(*) FROM char_abilities WHERE char_id=110 AND ability_id={CodeStorage.BaseValue(7332)} " +
            "AND ((slot=400 AND level=5) OR (slot=401 AND level=1))"), "CSR has both split-test stacks");
        Check.Equal(0L, await db.LongAsync("SELECT COUNT(*) FROM char_abilities WHERE char_id=110 AND slot IN (144,145)"),
            "The stock split bytes identify one occupied slot each");
        if (context.StockProbe is { } player)
        {
            await player.EnterWorldAsync();
            NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, player);
            await Scenarios.ProveArchiveSplitSlotsAsync(player, db);
        }
        return Array.Empty<byte>();
    }
}
