using HeadlessClient;
using hds;

namespace NativeQa.Modes;

public sealed class MailHeaderPagesMode : NativeQaMode
{
    private const int X = 17000, Y = 495, Z = 2300;
    private const uint Reader = 110;

    public override string Name => "mail-header-pages";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2 }, X, Z,
        Array.Empty<string>(), new[] { $"UPDATE characters SET y={Y} WHERE charId={Reader};" },
        new[] { Scenarios.MailHeaderPagesSeedSql(Reader) },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[] {
            "CSR starts at verified Mara Central NAV (17000,495,2300). No movement or target. Phone > Email opens 53 saved notes. The first batch has 51 rows, including Same Second A, B, and C at the bottom.",
            "Click More in the inbox. Expect 81 ea StartTime equal to the first batch's oldest timestamp minus one, then the two remaining 81 ed subjects Next Second and Oldest Note. The shown count should now be 53.",
            "Open Oldest Note and verify 'The last row opens.' Close Email."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        Check.That(NavMesh.Locate(1, X, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
            "Mara Central has a verified outdoor stand");
        Check.Equal(53L, await db.LongAsync($"SELECT COUNT(*) FROM mail WHERE ownerCharId={Reader} AND status=3"),
            "All 53 fixture notes are present");
        if (context.StockProbe is { } reader)
        {
            await reader.EnterWorldAsync();
            NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, reader);
            await Scenarios.ProveMailHeaderPagesAsync(reader);
        }
        return Array.Empty<byte>();
    }
}
