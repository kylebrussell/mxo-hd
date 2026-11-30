using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const string MailLifecycleParcelSubject = "Trade Mail Parcel";
    public const uint MailLifecyclePillGoid = 2399u;

    public static string MailLifecycleParcelSql(uint ownerCharId) => $"""
        DELETE FROM mail WHERE ownerCharId={ownerCharId};
        INSERT INTO mail(ownerCharId,sender,sentTime,status,subject,body,items)
        VALUES ({ownerCharId},CONCAT('SOE+MXO+', (SELECT name FROM worlds ORDER BY worldId LIMIT 1), '+QAFriend'),
                UNIX_TIMESTAMP()-10,3,'{MailLifecycleParcelSubject}','Claim this Health Pill after cancelling trade.','{MailLifecyclePillGoid}:0:1');
        """;

    public static async Task ProveMailLifecycleParityAsync(HeadlessPlayer owner, HeadlessPlayer partner,
        ThrowawayDatabase db)
    {
        uint parcelId = (uint)await db.LongAsync(
            $"SELECT id FROM mail WHERE ownerCharId={owner.CharId} AND subject='{MailLifecycleParcelSubject}' ORDER BY id DESC LIMIT 1");
        Check.That(parcelId > 0, "Seeded parcel mail exists");

        // 1. Partner opens a live trade window with owner (50 Info) -> owner receives 81 84.
        owner.SkipReceived();
        await HelperOpenTradeAsync(partner, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        // 2. While trading, sending mail with 50 Info is refused without changing cash or delivering mail.
        owner.SkipReceived();
        SendMailWithAttachments(owner, partner.Handle, "Trade Cash Guard", "Blocked during trade",
            "<OOB><Info>50</Info></OOB>");
        await owner.WaitForTextAsync("You cannot send mail with items or information while trading.");
        await owner.WaitForRpcAsync($"81 e6 00 00 00 00 {MailBadData}");

        // 3. While trading, sending mail with bag item (slot 11) is refused without removing item.
        owner.SkipReceived();
        SendMailWithAttachments(owner, partner.Handle, "Trade Item Guard", "Blocked during trade",
            "<OOB><Item Slot=\"11\" PersonalInventory=\"1\"/></OOB>");
        await owner.WaitForTextAsync("You cannot send mail with items or information while trading.");
        await owner.WaitForRpcAsync($"81 e6 00 00 00 00 {MailBadData}");

        // 4. While trading, claiming mail attachments (81 fc) is refused with 81 fd BadData + 81 f3 refresh.
        owner.SkipReceived();
        owner.SendRpc($"81 fc {Le(parcelId)} 08 00 01 00 00 {Le(MailLifecyclePillGoid)} {Le(TradePackets.Descriptor(0, 1))}");
        await owner.WaitForRpcAsync($"81 fd {MailBadData}");
        await owner.WaitForRpcAsync("81 f3");
        await owner.WaitForTextAsync("You cannot take mail attachments while trading.");

        Check.Equal(1000L, await db.LongAsync($"SELECT cash FROM characters WHERE charId={owner.CharId}"),
            "Owner Info stays 1,000 while trading blocks mail");
        Check.Equal(1L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={owner.CharId} AND slot=11 AND goid={MailLifecyclePillGoid}"),
            "Health Pill stays in bag slot 11 while trading blocks mail");

        // 5. Cancel trade -> both receive 81 87 StatusCancelled.
        owner.SkipReceived();
        await HelperCancelTradeAsync(partner);
        await owner.WaitForRpcAsync(TradeStatusCancelledPattern);

        // 6. Send mail with 50 Info after trade ends -> succeeds (81 e6 success, Info 1000 -> 950).
        owner.SkipReceived();
        partner.SkipReceived();
        SendMailWithAttachments(owner, partner.Handle, "After Trade Cash", "Allowed now",
            "<OOB><Info>50</Info></OOB>");
        await owner.WaitForRpcAsync($"81 e6 ?? ?? ?? ?? {MailSuccess}");
        await partner.WaitForRpcAsync("81 ed");
        Check.Equal(950L, await db.LongAsync($"SELECT cash FROM characters WHERE charId={owner.CharId}"),
            "Owner Info debited 1000 -> 950 after trade ends");

        // 7. Claim parcel attachment after trade ends -> succeeds (5e + 81 fd success).
        owner.SkipReceived();
        owner.SendRpc($"81 fc {Le(parcelId)} 08 00 01 00 00 {Le(MailLifecyclePillGoid)} {Le(TradePackets.Descriptor(0, 1))}");
        await owner.WaitForRpcAsync($"81 fd {MailSuccess}");
        Check.Equal(2L, await db.LongAsync($"SELECT COUNT(*) FROM inventory WHERE charId={owner.CharId} AND goid={MailLifecyclePillGoid}"),
            "Claimed Health Pill added to bag alongside original slot 11 pill");

        Check.Equal(0, owner.World.Problems.Count, "Owner mail lifecycle framing clean");
        Check.Equal(0, partner.World.Problems.Count, "Partner mail lifecycle framing clean");
    }

    private static async Task MailLifecycleParity(ScenarioContext context)
    {
        var partner = await context.AddPlayerAsync(new CharacterSeed("QAFriend") { X = 17120, Y = 495, Z = 2300, Info = 500 });
        var owner = await context.AddPlayerAsync(new CharacterSeed("MailOwner")
        {
            X = 17000,
            Y = 495,
            Z = 2300,
            Info = 1000,
            Items = new[] { (11, MailLifecyclePillGoid, 1) }
        });
        await context.Database.ExecuteAsync(MailLifecycleParcelSql(owner.CharId));
        await partner.EnterWorldAsync();
        await owner.EnterWorldAsync();
        await ProveMailLifecycleParityAsync(owner, partner, context.Database);
    }
}
