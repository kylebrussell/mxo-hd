using HeadlessClient;
using hds;

namespace NativeQa.Modes;

public sealed class MailLongReadMode : NativeQaMode
{
    private const int X = 17000, Y = 495, Z = 2300;
    private const uint Reader = 110;

    public override string Name => "mail-long-read";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2 }, X, Z,
        Array.Empty<string>(), new[] { $"UPDATE characters SET y={Y} WHERE charId={Reader};" },
        new[] { Scenarios.MailLongReadSeedSql(Reader) },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[] {
            "CSR starts at verified Mara Central NAV (17000,495,2300). No movement or target. Phone > Email > Long Parcel.",
            "Check LONG MAIL START, then scroll to LONG MAIL END and verify one Health Pill attached. Expect 81 ab flags 01 01 01, bounded 81 ac records, then 81 f3 with only body index 1 chunked.",
            "Take All. Expect one Health Pill in the bag and 81 fd success, then the same long body with the attachment grid empty. Select Short Note, verify 'The next message still opens.', then Close Email."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        Check.That(NavMesh.Locate(1, X, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
            "Mara Central has a verified outdoor stand");
        Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM mail WHERE ownerCharId={Reader} " +
            $"AND subject='{Scenarios.LongReadSubject}' AND OCTET_LENGTH(body)>1300 AND items='2399:0:1'"),
            "The seeded parcel exceeds the packet budget and holds one pill");
        if (context.StockProbe is { } reader)
        {
            await reader.EnterWorldAsync();
            NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, reader);
            await Scenarios.ProveMailLongReadAsync(reader, db);
        }
        return Array.Empty<byte>();
    }
}
