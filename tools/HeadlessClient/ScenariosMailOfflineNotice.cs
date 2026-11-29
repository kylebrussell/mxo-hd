namespace HeadlessClient;

public static partial class Scenarios
{
    private const string OfflineNewest = "While You Were Out";
    private const string OfflineEarlier = "Earlier Offline Note";
    private const string OfflineBody = "This note arrived while you were offline.";
    private const string SeenControl = "Previously Seen";

    public static string MailOfflineNoticeSeedSql(uint reader) => $"""
        DELETE FROM mail WHERE ownerCharId={reader};
        SET @sender = CONCAT('SOE+MXO+', (SELECT name FROM worlds ORDER BY worldId LIMIT 1), '+QAFriend');
        INSERT INTO mail (ownerCharId,sender,sentTime,status,subject,body,items) VALUES
            ({reader},@sender,UNIX_TIMESTAMP()-30,1,'{OfflineEarlier}','An earlier offline note.',''),
            ({reader},@sender,UNIX_TIMESTAMP()-30,1,'{OfflineNewest}','{OfflineBody}',''),
            ({reader},@sender,UNIX_TIMESTAMP()-10,2,'{SeenControl}','An already listed note.','');
        """;

    private static async Task EmailOfflineNotice(ScenarioContext context)
    {
        var reader = await context.AddPlayerAsync(new CharacterSeed("OfflineReader"));
        var db = context.Database;
        await db.ExecuteAsync(MailOfflineNoticeSeedSql(reader.CharId));
        await ProveOfflineMailNoticeAsync(reader, db);
        string user = await db.ScalarAsync($"SELECT username FROM users JOIN characters USING(userId) WHERE charId={reader.CharId}");
        reader.SendRpc("80 fe 00");
        await reader.WaitForRpcAsync("80 fd");
        reader.Dispose();
        await db.ExecuteAsync($"""
            INSERT INTO ignorelist(charId,handle) VALUES ({reader.CharId},'IgnoreSender');
            INSERT INTO mail(ownerCharId,sender,sentTime,status,subject,body,items) VALUES
                ({reader.CharId}, CONCAT('SOE+MXO+', (SELECT name FROM worlds ORDER BY worldId LIMIT 1), '+IgnoreSender'),
                 UNIX_TIMESTAMP(),1,'Ignored offline note','An earlier sender was ignored.','');
            """);
        using (var relogged = await HeadlessPlayer.LoginAsync(context.Server.Address, user, reader.Handle))
        {
            await relogged.EnterWorldAsync(loadingComplete: false);
            await SendMailReadyAndFence(relogged);
            Check.Equal(0, relogged.Received("81 ed").Count, "Seen and ignored rows do not send a reminder on relog");
        }

        var recipient = await context.AddPlayerAsync(new CharacterSeed("ReadyReader") { X = 17120 });
        var sender = await context.AddPlayerAsync(new CharacterSeed("NoticeSender") { X = 17240 });
        await sender.EnterWorldAsync();

        // Before the recipient loads, this is saved as offline mail. A live arrival at
        // the point just before 0c already lights the indicator and must not be announced twice.
        sender.SendRpc(MailSend(recipient.Handle, "Saved delivery", "Offline body.", false));
        await sender.WaitForRpcAsync($"81 e6 ?? ?? ?? ?? {MailSuccess}");
        await recipient.EnterWorldAsync(loadingComplete: false);
        sender.SendRpc(MailSend(recipient.Handle, "Live before ready", "Live body.", false));
        await sender.WaitForRpcAsync($"81 e6 ?? ?? ?? ?? {MailSuccess}");
        var live = await recipient.WaitForRpcAsync("81 ed 19 00");
        Check.Equal("Live before ready", StringAtOffset(live.Bytes, 0x16), "The live arrival already notified the recipient");
        await SendMailReadyAndFence(recipient);
        Check.Equal(1, recipient.Received("81 ed").Count, "Readiness does not repeat the live arrival");
        Check.Equal(2L, await db.LongAsync($"SELECT COUNT(*) FROM mail WHERE ownerCharId={recipient.CharId} AND status=1"),
            "Both the offline and live sends are still new");
    }

    public static async Task ProveOfflineMailNoticeAsync(HeadlessPlayer reader, ThrowawayDatabase db)
    {
        await reader.EnterWorldAsync(loadingComplete: false);
        reader.SendRpc("0c 00");
        reader.SendRpc("81 48");
        await reader.WaitForRpcAsync("81 49");
        Check.Equal(0, reader.Received("81 ed").Count, "No reminder before valid readiness");

        reader.SendRpc("0c 01");
        var notice = (await reader.WaitForRpcAsync("81 ed 19 00")).Bytes;
        Check.Equal(OfflineNewest, StringAtOffset(notice, 0x16), "Only the newest still-new note is announced");
        Check.Equal(1u, BitConverter.ToUInt32(notice, 0x10), "The reminder has new status");
        Check.Equal((byte)1, notice[0x15], "The stock notification flag is set");
        await SendMailReadyAndFence(reader);
        Check.Equal(1, reader.Received("81 ed").Count, "Only one reminder on repeated readiness");
        Check.Equal(2L, await db.LongAsync($"SELECT COUNT(*) FROM mail WHERE ownerCharId={reader.CharId} AND status=1"),
            "The reminder does not consume new status");

        reader.SendRpc("81 ea 0d 00 32 00 00 00 fe ff ff 7f 01 01 00 00");
        await reader.WaitForRpcAsync($"81 ef 0c 00 {Le(3u)} {MailSuccess}");
        foreach (var subject in new[] { SeenControl, OfflineNewest, OfflineEarlier })
        {
            var header = (await reader.WaitForRpcAsync("81 ed 19 00")).Bytes;
            Check.Equal(subject, StringAtOffset(header, 0x16), "Opening Email lists each saved message once");
            Check.Equal((byte)0, header[0x15], "Reading the list does not notify again");
        }
        reader.SendRpc($"81 f0 {Le(BitConverter.ToUInt32(notice, 8))}");
        var opened = await WaitForMailBody(reader, BitConverter.ToUInt32(notice, 8));
        Check.Equal(OfflineBody, opened[1], "The announced row opens normally");
        reader.SendRpc("81 f6 01 00 00 00 02 00 00 00");
        await reader.WaitForRpcAsync($"81 f7 {MailSuccess}");
        Check.Equal(0L, await db.LongAsync($"SELECT COUNT(*) FROM mail WHERE ownerCharId={reader.CharId} AND status=1"),
            "The stock close marks the remaining note seen");
        Check.Equal(0, reader.World.Problems.Count, "Mail records decode");
    }

    private static async Task SendMailReadyAndFence(HeadlessPlayer reader)
    {
        reader.SendRpc("0c 01");
        reader.SendRpc("81 48");
        await reader.WaitForRpcAsync("81 49");
    }
}
