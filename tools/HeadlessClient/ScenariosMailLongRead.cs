using System.Text;
using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const string LongReadSubject = "Long Parcel", LongReadControl = "Short Note";
    private const string ShortReadBody = "The next message still opens.";
    private const string LongStart = "LONG MAIL START\n";
    private static readonly string LongReadBody = LongStart + new string('x', 299 - LongStart.Length) + "\u00e9\n" +
        string.Concat(Enumerable.Range(1, 25).Select(i => $"Line {i:D2} keeps the letter long enough to span multiple world packets.\n")) +
        "LONG MAIL END";

    public static string MailLongReadSeedSql(uint reader) => $"""
        DELETE FROM mail WHERE ownerCharId={reader};
        DELETE FROM inventory WHERE charId={reader} AND slot BETWEEN 0 AND 96;
        INSERT INTO mail(ownerCharId,sender,sentTime,status,subject,body,items) VALUES
            ({reader},CONCAT('SOE+MXO+', (SELECT name FROM worlds ORDER BY worldId LIMIT 1), '+QAFriend'),
             UNIX_TIMESTAMP()-10,2,'{LongReadSubject}',CONVERT(0x{Convert.ToHexString(Encoding.UTF8.GetBytes(LongReadBody))} USING utf8mb4),'2399:0:1'),
            ({reader},CONCAT('SOE+MXO+', (SELECT name FROM worlds ORDER BY worldId LIMIT 1), '+QAFriend'),
             UNIX_TIMESTAMP()-20,2,'{LongReadControl}','{ShortReadBody}','');
        """;

    private static async Task EmailLongRead(ScenarioContext context)
    {
        var reader = await context.AddPlayerAsync(new CharacterSeed("LongMailReader") { X = 17000, Y = 495, Z = 2300 });
        await context.Database.ExecuteAsync(MailLongReadSeedSql(reader.CharId));
        await reader.EnterWorldAsync();
        await ProveMailLongReadAsync(reader, context.Database);
    }

    public static async Task ProveMailLongReadAsync(HeadlessPlayer reader, ThrowawayDatabase db)
    {
        uint parcel = await Id(LongReadSubject), control = await Id(LongReadControl);
        reader.SendRpc($"81 f0 {Le(parcel)}");
        await ExpectLongReply(true);
        Check.Equal(3L, await db.LongAsync($"SELECT status FROM mail WHERE id={parcel}"), "The long message is marked read");

        reader.SendRpc($"81 fc {Le(parcel)} 08 00 01 00 00 5f 09 00 00 00 00 00 0c");
        await reader.WaitForRpcAsync($"81 fd {MailSuccess}");
        CheckClaimBatch(reader.Received($"81 fd {MailSuccess}").Single(), reader.Received("5e ?? ?? 5f 09 00 00").Single());
        await ExpectLongReply(false);
        Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={reader.CharId} AND goid=2399"),
            "The Health Pill arrives exactly once");
        Check.Equal("", await db.ScalarAsync($"SELECT items FROM mail WHERE id={parcel}"), "The committed refresh clears the attachment");

        int cursor = reader.World.RpcSnapshot().Count;
        reader.SendRpc($"81 f0 {Le(control)}");
        var shortMessage = await reader.WaitForRpcAsync($"81 f3 19 00 ?? ?? ?? ?? {Le(control)}");
        Check.Equal(ShortReadBody, MessageChunks(shortMessage.Bytes)[1], "A short control opens inline after the claim refresh");
        Check.That(!reader.World.RpcSnapshot().Skip(cursor).Any(r => r.Bytes is [0x81, 0xab or 0xac, ..]),
            "Short mail sends no chunk chain");
        reader.SendRpc($"81 f6 {Le(1u)} {Le(2u)}");
        await reader.WaitForRpcAsync($"81 f7 {MailSuccess}");
        Check.Equal(0, reader.World.Problems.Count, "The long body and the following mail requests decode");

        async Task<uint> Id(string subject) => checked((uint)await db.LongAsync(
            $"SELECT id FROM mail WHERE ownerCharId={reader.CharId} AND subject='{subject}'"));

        async Task ExpectLongReply(bool attached)
        {
            int total = Encoding.UTF8.GetByteCount(LongReadBody);
            await reader.WaitForRpcAsync($"81 ab {Le((uint)total)} {Le(300u)} 01 01 01");
            var utf8 = new UTF8Encoding(false, true);
            var content = new StringBuilder();
            for (int received = 0; received < total;)
            {
                var record = await reader.WaitForRpcAsync("81 ac 04 00");
                Check.That(MailRequests.TryParseChunk(record.Bytes[2..], out byte[] bytes) &&
                    bytes.Length is > 0 and <= 300 && received + bytes.Length <= total, "Valid bounded mail chunk");
                if (received == 0) Check.Equal(299, bytes!.Length, "The UTF-8 character crossing the first boundary stays whole");
                content.Append(utf8.GetString(bytes!));
                received += bytes!.Length;
            }
            Check.Equal(LongReadBody, content.ToString(), "The client chunks reconstruct the complete long body");

            var opened = await reader.WaitForRpcAsync($"81 f3 19 00 ?? ?? ?? ?? {Le(parcel)}");
            byte[] frame = opened.Bytes;
            int flags = BitConverter.ToUInt16(frame, 0x17);
            Check.That(frame.AsSpan(flags, 5).SequenceEqual(new byte[] { 3, 0, 0, 1, 0 }), "Only body index 1 is chunked");
            int elements = BitConverter.ToUInt16(frame, 0x15) + 2;
            Check.Equal((ushort)0, BitConverter.ToUInt16(frame, elements + 4), "The body is absent from the inline array");
            int itemText = elements + 6 + BitConverter.ToUInt16(frame, elements + 7);
            string oob = Encoding.UTF8.GetString(frame, itemText + 2, BitConverter.ToUInt16(frame, itemText) - 1);
            Check.Equal(attached, oob.Contains("ClassData=\"2399\""), "The body reply carries the correct attachment grid");
        }
    }
}
