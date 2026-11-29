namespace HeadlessClient;

public static partial class Scenarios
{
    public const string MailEdgeA = "Same Second A", MailEdgeB = "Same Second B", MailEdgeC = "Same Second C";
    public const string MailNextSecond = "Next Second", MailOldest = "Oldest Note";
    private const string MailOldestBody = "The last row opens.";

    public static string MailHeaderPagesSeedSql(uint reader)
    {
        const string sender = "CONCAT('SOE+MXO+', (SELECT name FROM worlds ORDER BY worldId LIMIT 1), '+QAFriend')";
        string Row(int seconds, string subject, string body) =>
            $"({reader},{sender},@qa_mail_edge+({seconds}),3,'{subject}','{body}','')";
        var rows = Enumerable.Range(1, 48).Select(i => Row(i, $"Recent Note {i:D2}", "Inbox page fixture."))
            .Concat(new[] {
                Row(0, MailEdgeA, "First note at the page boundary."),
                Row(0, MailEdgeB, "Second note at the page boundary."),
                Row(0, MailEdgeC, "Third note at the page boundary."),
                Row(-1, MailNextSecond, "The immediately preceding second."),
                Row(-2, MailOldest, MailOldestBody)
            });
        return $"""
            DELETE FROM mail WHERE ownerCharId={reader};
            SET @qa_mail_edge = UNIX_TIMESTAMP()-600;
            INSERT INTO mail(ownerCharId,sender,sentTime,status,subject,body,items) VALUES {string.Join(",", rows)};
            """;
    }

    private static async Task EmailHeaderPages(ScenarioContext context)
    {
        var reader = await context.AddPlayerAsync(new CharacterSeed("InboxPager") { X = 17000, Y = 495, Z = 2300 });
        await context.Database.ExecuteAsync(MailHeaderPagesSeedSql(reader.CharId));
        await reader.EnterWorldAsync();
        await ProveMailHeaderPagesAsync(reader);
    }

    public static async Task ProveMailHeaderPagesAsync(HeadlessPlayer reader)
    {
        var first = await Page(0x7ffffffe, 51);
        Check.That(first.Take(48).All(row => row.Subject.StartsWith("Recent Note ")), "The 48 newest notes arrive first");
        var boundary = first.TakeLast(3).ToArray();
        Check.That(boundary.Select(row => row.Subject).SequenceEqual(new[] { MailEdgeC, MailEdgeB, MailEdgeA }),
            "All same-second notes arrive in descending ID order even when they cross the nominal limit");
        Check.Equal(1, boundary.Select(row => row.Time).Distinct().Count(), "The three boundary rows share a timestamp");

        // Stock More puts the previous page's oldest timestamp minus one in StartTime.
        var next = await Page(boundary[0].Time - 1, 2);
        Check.That(next.Select(row => row.Subject).SequenceEqual(new[] { MailNextSecond, MailOldest }),
            "The very next second and the older note both arrive");
        Check.Equal(53, first.Concat(next).Select(row => row.Id).Distinct().Count(),
            "No row is lost or duplicated across native pages");
        Check.Equal(boundary[0].Time - 1, next[0].Time, "The start timestamp is inclusive on stock continuation");
        await Page(next[^1].Time - 1, 0);

        reader.SendRpc($"81 f0 {Le(next[^1].Id)}");
        Check.Equal(MailOldestBody, (await WaitForMailBody(reader, next[^1].Id))[1], "An older row opens normally");
        Check.Equal(0, reader.World.Problems.Count, "Mail replies decode");

        async Task<List<(uint Id, uint Time, string Subject)>> Page(uint cursor, int expectedCount)
        {
            int start = reader.World.RpcSnapshot().Count;
            reader.SendRpc($"81 ea 0d 00 32 00 00 00 {Le(cursor)} 01 01 00 00");
            await reader.WaitForRpcAsync("81 eb 2c 01 00 00");
            await reader.WaitForRpcAsync($"81 ef 0c 00 {Le(53u)} {MailSuccess}");
            var rows = new List<(uint Id, uint Time, string Subject)>();
            for (int i = 0; i < expectedCount; i++)
            {
                var reply = await reader.WaitForRpcAsync("81 ed 19 00");
                byte[] frame = reply.Bytes;
                Check.Equal(i < expectedCount - 1 ? (byte)1 : (byte)0, frame[0x14], "More ends the current header batch");
                rows.Add((BitConverter.ToUInt32(frame, 8), BitConverter.ToUInt32(frame, 12), StringAtOffset(frame, 0x16)));
            }
            reader.SendRpc("81 48");
            await reader.WaitForRpcAsync("81 49");
            Check.Equal(expectedCount, reader.World.RpcSnapshot().Skip(start).Count(r => r.Bytes is [0x81, 0xed, ..]),
                "Page completion emits exactly the expected headers");
            return rows;
        }
    }
}
