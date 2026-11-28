namespace HeadlessClient;

public static partial class Scenarios
{
    public const string MailCapacitySubject = "Inbox Check";
    private const string MailCapacityRefusal = "The recipient's inbox is full. Your items and information were kept.";
    private const string MailCapacityAttachment = """
        <MXO_Mail_OOB><Info Slot="200"/><ItemList><Item FromPI="True" Slot="3"/></ItemList></MXO_Mail_OOB>
        """;

    public static string MailCapacityFixtureSql(uint recipient) => $"""
        DELETE FROM mail WHERE ownerCharId={recipient};
        INSERT INTO mail(ownerCharId,status,subject,body)
        WITH RECURSIVE entries(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM entries WHERE n<300)
        SELECT {recipient},3,CONCAT('Capacity ',n),'Fixture message.' FROM entries
        UNION ALL SELECT {recipient},5,'Already purged','Hidden legacy row.';
        """;

    private static async Task EmailInboxCapacity(ScenarioContext context)
    {
        var players = await context.AddPlayersInWorldAsync(
            new CharacterSeed("CapacitySender") { Info = 500, Items = new[] { (3, 2399u, 1) } },
            new CharacterSeed("QAFriend") { X = 17120, Info = 50 });
        await context.Database.ExecuteAsync(MailCapacityFixtureSql(players[1].CharId));
        await ProveMailInboxCapacityAsync(players[0], players[1], context.Database);
    }

    public static async Task ProveMailInboxCapacityAsync(HeadlessPlayer sender, HeadlessPlayer recipient, ThrowawayDatabase db)
    {
        void Send(bool requestEnforcesLimit)
        {
            SendMailOob(sender, MailCapacityAttachment);
            byte[] frame = MailSend(recipient.Handle, MailCapacitySubject, "One pill and 200 Info.", true);
            frame[0x0a] = requestEnforcesLimit ? (byte)1 : (byte)0;
            sender.SendRpc(frame);
        }

        async Task ExpectFullAsync(bool requestEnforcesLimit)
        {
            Send(requestEnforcesLimit);
            await sender.WaitForTextAsync(MailCapacityRefusal);
            await sender.WaitForRpcAsync("81 e6 00 00 00 00 81 00 00 0e");
            await CheckMailCapacityStateAsync(db, sender.CharId, recipient.CharId, delivered: false);
        }

        await ExpectFullAsync(requestEnforcesLimit: true);
        await ExpectFullAsync(requestEnforcesLimit: false);
        await MarkCapacityMailDeletedAsync(db, recipient);
        await ExpectFullAsync(requestEnforcesLimit: true);
        await PurgeCapacityMailAsync(recipient);

        Send(requestEnforcesLimit: true);
        var sent = await sender.WaitForRpcAsync($"81 e6 ?? ?? ?? ?? {MailSuccess}");
        uint id = BitConverter.ToUInt32(sent.Bytes, 2);
        await recipient.WaitForRpcAsync($"81 ed 19 00 ?? ?? ?? ?? {Le(id)}");
        await CheckMailCapacityStateAsync(db, sender.CharId, recipient.CharId, delivered: true);
    }

    private static async Task MarkCapacityMailDeletedAsync(ThrowawayDatabase db, HeadlessPlayer recipient)
    {
        uint id = checked((uint)await db.LongAsync(
            $"SELECT id FROM mail WHERE ownerCharId={recipient.CharId} AND subject='Capacity 1'"));
        recipient.SendRpc($"81 f4 {Le(id)} {Le(4u)}");
        await recipient.WaitForRpcAsync($"81 f5 {MailSuccess}");
    }

    private static async Task PurgeCapacityMailAsync(HeadlessPlayer recipient)
    {
        recipient.SendRpc($"81 f6 {Le(4u)} {Le(5u)}");
        await recipient.WaitForRpcAsync($"81 f7 {MailSuccess}");
    }

    public static async Task MakeMailCapacityAsync(ThrowawayDatabase db, HeadlessPlayer recipient)
    {
        await MarkCapacityMailDeletedAsync(db, recipient);
        await PurgeCapacityMailAsync(recipient);
        Check.Equal(299L, await db.LongAsync($"SELECT COUNT(*) FROM mail WHERE ownerCharId={recipient.CharId} AND status<>5"),
            "Closing the inbox after delete frees one visible slot");
    }

    public static async Task CheckMailCapacityStateAsync(ThrowawayDatabase db, uint sender, uint recipient, bool delivered)
    {
        Check.Equal(300L, await db.LongAsync($"SELECT COUNT(*) FROM mail WHERE ownerCharId={recipient} AND status<>5"),
            "Exactly 300 visible messages");
        Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM mail WHERE ownerCharId={recipient} AND status=5"),
            "The hidden legacy row is kept");
        string outgoing = $"FROM mail WHERE ownerCharId={recipient} AND subject='{MailCapacitySubject}'";
        Check.Equal(delivered ? 1L : 0L, await db.LongAsync($"SELECT COUNT(*) {outgoing}"),
            "Only the retry delivers mail");
        if (delivered)
            Check.Equal("2399:0:1", await db.ScalarAsync($"SELECT items {outgoing}"), "The retry sends exactly one pill");
        Check.Equal(delivered ? 300L : 500L, await db.LongAsync($"SELECT cash FROM characters WHERE charId={sender}"),
            "Sender's Info is charged once");
        Check.Equal(delivered ? 250L : 50L, await db.LongAsync($"SELECT cash FROM characters WHERE charId={recipient}"),
            "Recipient's Info is credited once");
        Check.Equal(delivered ? 0L : 1L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={sender} AND slot=3 AND goid=2399"),
            "The refused send keeps the pill");
    }
}
