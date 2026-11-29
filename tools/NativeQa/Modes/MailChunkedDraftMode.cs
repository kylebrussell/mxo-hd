using HeadlessClient;
using hds;

namespace NativeQa.Modes;

public sealed class MailChunkedDraftMode : NativeQaMode
{
    private const int X = 17000, Y = 495, Z = 2300, FriendX = 17120;
    private const uint Sender = 110, Recipient = 6111;

    public override string Name => "mail-chunked-draft";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2 }, X, Z,
        Array.Empty<string>(), new[] { $"UPDATE characters SET y={Y} WHERE charId={Sender};" },
        new[] { $"UPDATE characters SET x={FriendX},y={Y},z={Z} WHERE charId={Recipient};",
            Scenarios.MailChunkedDraftSeedSql(Sender, Recipient) },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[] {
            "CSR starts on verified Mara Central NAV (17000,495,2300), QAFriend at (17120,495,2300). Phone > Email > Long Reply Check > Reply.",
            "Keep the quoted original and add Reply check at the top. Send to QAFriend and close Your Mail to submit if needed. Expect 81 ab/81 ac for the long body (index 2), then 81 e5 and 81 e6 success.",
            """Send {"actor":"QAFriend","action":"mail-draft-verify"}. Expect one reply containing Reply check and LONG DRAFT END, 500/50 Info, and the sender's Health Pill still in bag 3."""
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (int x in new[] { X, FriendX })
            Check.That(NavMesh.Locate(1, x, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y, "Verified outdoor stand");
        Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM mail WHERE ownerCharId={Sender} " +
            $"AND subject='{Scenarios.DraftFixtureSubject}' AND OCTET_LENGTH(body)>300"), "The original is long enough to chunk");
        var recipient = await HeadlessPlayer.LoginAsync(context.Address, "QAFriend", "QAFriend");
        context.Helpers.Add(recipient.Handle, recipient);
        await recipient.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, recipient);
        if (context.StockProbe is { } sender)
        {
            await sender.EnterWorldAsync();
            await Scenarios.ProveMailChunkedDraftsAsync(sender, recipient, db);
        }
        return Array.Empty<byte>();
    }

    internal static async Task<string> VerifyAsync(HeadlessPlayer actor, ThrowawayDatabase db)
    {
        if (actor.CharId != Recipient) throw new ArgumentException("Use QAFriend to verify the reply.");
        Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM mail WHERE ownerCharId={Recipient} AND sender LIKE '%+CSR_Tester' " +
            $"AND body LIKE '%Reply check%' AND body LIKE '%{Scenarios.DraftFixtureEnd}%' AND items=''"), "Exactly one complete reply");
        Check.Equal(500L, await db.LongAsync($"SELECT cash FROM characters WHERE charId={Sender}"), "CSR Info");
        Check.Equal(50L, await db.LongAsync($"SELECT cash FROM characters WHERE charId={Recipient}"), "QAFriend Info");
        Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={Sender} AND slot=3 AND goid=2399"),
            "The unrelated pill remains in bag 3");
        return "Complete reply verified, including LONG DRAFT END. Info and the sender's bag are unchanged.";
    }
}
