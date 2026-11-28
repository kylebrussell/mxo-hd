using hds;
using HeadlessClient;

namespace NativeQa.Modes;

public sealed class MailInboxCapacityMode : NativeQaMode
{
    private const int X = 17000, Y = 495, Z = 2300, FriendX = 17120;
    private const uint Sender = 110, Recipient = 6111;

    public override string Name => "mail-inbox-capacity";
    public override NativeQaModePlan Plan { get; } = new(new ushort[] { 2 }, X, Z,
        Array.Empty<string>(), new[] { $"""
            UPDATE characters SET y={Y},cash=500 WHERE charId={Sender};
            DELETE FROM mail WHERE ownerCharId={Sender};
            DELETE FROM inventory WHERE charId={Sender} AND slot BETWEEN 0 AND 96;
            INSERT INTO inventory(charId,goid,slot,count,purity) VALUES ({Sender},2399,3,1,0);
            """ }, new[] { $"""
            UPDATE characters SET x={FriendX},y={Y},z={Z},cash=50 WHERE charId={Recipient};
            """, Scenarios.MailCapacityFixtureSql(Recipient) },
        environmentOverrides: new() { ["MXO_AGGRO"] = "0", ["MXO_MOB_WANDER"] = "0" },
        readyMessages: new[] {
            "Verified Mara Central NAV CSR (17000,495,2300), QAFriend (17120,495,2300). No teleport or target. QAFriend's inbox has 300 visible messages.",
            "Phone > Email > New. Compose to QAFriend with subject Inbox Check and a nonempty body. Right-click the Health Pill in raw bag slot 3 > Email this item, and attach 200 Info. Send. Expect 81 e6 status 81 00 00 0e, readable full-inbox chat, 500 Info and the pill still in bag 3. Dismiss the stock Mail popup if it opens.",
            """Send {"actor":"QAFriend","action":"mail-capacity-retry"}. The headless recipient verifies no transfer and deletes and purges one filler via the normal inbox RPCs. Wait for "One message purged. 299 visible messages; the pill and both wallets were kept." """,
            """Retry the same mail in this session. Expect 81 e6 success, 300 Info, bag 3 empty. Send {"actor":"QAFriend","action":"mail-capacity-verify"}. Check exactly one delivery with one pill, QAFriend at 250 Info and 300 visible messages."""
        });

    public override async Task<byte[]> AfterStartAsync(NativeQaBootstrapContext context)
    {
        var db = context.OwnedDatabase!;
        NavMesh.UseDirectory(Path.Combine(context.RepositoryRoot!, "data", "navmesh"));
        foreach (int x in new[] { X, FriendX })
            Check.That(NavMesh.Locate(1, x, Y, Z, out var stand) && !stand.indoors && stand.floorY + 95 == Y,
                $"Outdoor NAV at {x},{Y},{Z}");
        var recipient = await HeadlessPlayer.LoginAsync(context.Address, "QAFriend", "QAFriend");
        context.Helpers.Add(recipient.Handle, recipient);
        Check.Equal(Recipient, recipient.CharId, "QA sees the intended full inbox");
        await recipient.EnterWorldAsync();
        NativeQaReadiness.RequireNoAmbientAggro(context.ActualServer!, recipient);
        await Scenarios.CheckMailCapacityStateAsync(db, Sender, Recipient, delivered: false);
        if (context.StockProbe is { } sender)
        {
            await sender.EnterWorldAsync();
            await Scenarios.ProveMailInboxCapacityAsync(sender, recipient, db);
        }
        return Array.Empty<byte>();
    }

    internal static async Task<string> SendActionAsync(HeadlessPlayer actor, ThrowawayDatabase db, bool delivered)
    {
        if (actor.CharId != Recipient) throw new ArgumentException("Use QAFriend for the inbox-capacity check.");
        await Scenarios.CheckMailCapacityStateAsync(db, Sender, Recipient, delivered);
        if (delivered) return "One pill and 200 Info delivered. QAFriend has 250 Info and 300 visible messages.";
        await Scenarios.MakeMailCapacityAsync(db, actor);
        return "One message purged. 299 visible messages; the pill and both wallets were kept.";
    }
}
