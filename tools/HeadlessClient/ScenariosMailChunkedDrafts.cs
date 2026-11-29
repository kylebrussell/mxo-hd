using System.Text;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const string DraftFixtureSubject = "Long Reply Check";
    public const string DraftFixtureEnd = "LONG DRAFT END";
    private const string DraftAssets = "<MXO_Mail_OOB><Info Slot=\"200\"/><ItemList>" +
        "<Item FromPI=\"True\" Slot=\"3\"/></ItemList></MXO_Mail_OOB>";
    private static readonly string DraftFixtureBody = "LONG DRAFT START\n" +
        string.Concat(Enumerable.Range(1, 8).Select(i => $"Line {i:D2} makes the original long enough for the Reply editor to use chunks.\n")) +
        DraftFixtureEnd;

    public static string MailChunkedDraftSeedSql(uint sender, uint recipient) => $"""
        UPDATE characters SET cash=CASE WHEN charId={sender} THEN 500 ELSE 50 END
        WHERE charId IN ({sender},{recipient});
        DELETE FROM mail WHERE ownerCharId IN ({sender},{recipient});
        DELETE FROM inventory WHERE charId={sender} AND slot BETWEEN 0 AND 96;
        INSERT INTO inventory(charId,goid,slot,count,purity) VALUES ({sender},2399,3,1,0);
        INSERT INTO mail(ownerCharId,sender,sentTime,status,subject,body,items)
        VALUES ({sender},CONCAT('SOE+MXO+', (SELECT name FROM worlds ORDER BY worldId LIMIT 1), '+QAFriend'),
                UNIX_TIMESTAMP()-10,3,'{DraftFixtureSubject}',
                CONVERT(0x{Convert.ToHexString(Encoding.UTF8.GetBytes(DraftFixtureBody))} USING utf8mb4),'');
        """;

    private static async Task EmailChunkedDrafts(ScenarioContext context)
    {
        var sender = await context.AddPlayerAsync(new CharacterSeed("DraftSender") { X = 17000, Y = 495, Z = 2300 });
        var peer = await context.AddPlayerAsync(new CharacterSeed("DraftPeer") { X = 17120, Y = 495, Z = 2300 });
        await context.Database.ExecuteAsync(MailChunkedDraftSeedSql(sender.CharId, peer.CharId));
        await sender.EnterWorldAsync();
        await peer.EnterWorldAsync();
        await ProveMailChunkedDraftsAsync(sender, peer, context.Database);
    }

    public static async Task ProveMailChunkedDraftsAsync(HeadlessPlayer sender, HeadlessPlayer peer, ThrowawayDatabase db)
    {
        SendMailOob(sender, DraftAssets);
        sender.SendRpc(MailSend(peer.Handle, "Plain draft", "Text only.", false));
        uint plain = await SentId();
        Check.Equal("", await db.ScalarAsync($"SELECT items FROM mail WHERE id={plain}"), "Inactive OOB carries no attachment");
        await CheckAssets(false);

        byte[] complete = Encoding.UTF8.GetBytes("Reply check\n" + DraftFixtureBody);
        const string subject = "Finished reply";
        SendMailOob(sender, DraftAssets);
        SendBody(complete, (uint)complete.Length - 1);
        await Refusal(subject);

        // A finished field from the previous world cannot complete a new compose envelope.
        SendBody(complete, (uint)complete.Length);
        await ClientActionEnterLoadingArea(sender);
        SendMailOob(sender, DraftAssets);
        await Refusal(subject);

        SendBody(complete, (uint)complete.Length);
        SendMailOob(sender, DraftAssets);
        sender.SendRpc(MailSend(peer.Handle, subject, "", true, bodyChunked: true));
        uint delivered = await SentId();
        Check.Equal(Convert.ToHexString(complete), await db.ScalarAsync($"SELECT HEX(body) FROM mail WHERE id={delivered}"),
            "Two chunk indices reconstruct the complete sent text and its attachment list");
        Check.Equal("2399:0:1", await db.ScalarAsync($"SELECT items FROM mail WHERE id={delivered}"), "Exactly one pill was attached");
        await CheckAssets(true);
        Check.Equal(0, sender.World.Problems.Count + peer.World.Problems.Count, "Mail replies decode");

        void SendBody(byte[] body, uint declaredLength)
        {
            sender.SendRpc($"81 ab {Le(declaredLength)} {Le(300u)} 01 01 02");
            for (int start = 0; start < body.Length; start += 300)
            {
                int size = Math.Min(300, body.Length - start);
                sender.SendRpc(new byte[] { 0x81, 0xac, 4, 0 }.Concat(BitConverter.GetBytes((ushort)size))
                    .Concat(body.AsSpan(start, size).ToArray()).ToArray());
            }
        }

        async Task Refusal(string name)
        {
            sender.SendRpc(MailSend(peer.Handle, name, "", true, bodyChunked: true));
            await sender.WaitForTextAsync("The mail data was incomplete.");
            await sender.WaitForRpcAsync("81 e6 00 00 00 00 68 00 00 0e");
            Check.Equal(0L, await db.LongAsync($"SELECT COUNT(*) FROM mail WHERE ownerCharId={peer.CharId} AND subject='{name}'"),
                "An invalid draft delivers nothing");
            await CheckAssets(false);
        }

        async Task<uint> SentId() => BitConverter.ToUInt32((await sender.WaitForRpcAsync($"81 e6 ?? ?? ?? ?? {MailSuccess}")).Bytes, 2);

        async Task CheckAssets(bool paid)
        {
            Check.Equal(paid ? 300L : 500L, await db.LongAsync($"SELECT cash FROM characters WHERE charId={sender.CharId}"), "Sender Info");
            Check.Equal(paid ? 250L : 50L, await db.LongAsync($"SELECT cash FROM characters WHERE charId={peer.CharId}"), "Recipient Info");
            Check.Equal(paid ? 0L : 1L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={sender.CharId} AND slot=3 AND goid=2399"),
                "The pill moves only with an accepted, marked attachment field");
        }
    }
}
