using HeadlessClient;
using hds;

namespace NativeQa.Modes;

public sealed class MailOfflineNoticeMode : NativeQaMode
{
    private const int X = 17000, Y = 495, Z = 2300;
    private const uint Reader = 110;

    public override string Name => "mail-offline-notice";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2 }, X, Z,
        Array.Empty<string>(), new[] { $"UPDATE characters SET y={Y} WHERE charId={Reader};" },
        new[] { Scenarios.MailOfflineNoticeSeedSql(Reader) },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[] {
            "CSR starts on verified Mara Central NAV (17000,495,2300). Wait for login to finish before opening Phone. Expect one notice from QAFriend and the new-mail indicator.",
            "Phone > Email. Expect three rows, including While You Were Out, Earlier Offline Note and Previously Seen. Open While You Were Out to read 'This note arrived while you were offline.' Close Email.",
            "Relog into the same fixture. There should be no new-mail notification. Reopen Email and confirm the same three rows with the two offline notes no longer new."
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        Check.That(NavMesh.Locate(1, X, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
            "Verified outdoor Mara Central stand");
        var db = context.OwnedDatabase!;
        Check.Equal(2L, await db.LongAsync($"SELECT COUNT(*) FROM mail WHERE ownerCharId={Reader} AND status=1"),
            "Two notes are waiting before login");
        if (context.StockProbe is { } reader)
            await Scenarios.ProveOfflineMailNoticeAsync(reader, db);
        return Array.Empty<byte>();
    }
}
