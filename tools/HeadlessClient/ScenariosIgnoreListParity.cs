using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    private static byte[] BuildIgnoreEditRpc(byte op, string address) =>
        new byte[] { 0x80, op, 4, 0 }.Concat(Sized(address)).ToArray();

    private static byte[] BuildDuelChallengeRpc(uint targetHandle) =>
        new byte[] { 0x50 }.Concat(BitConverter.GetBytes(targetHandle)).ToArray();

    private static byte[] BuildInfoTradeRequestRpc(uint targetHandle, uint info) =>
        new byte[] { 0x81, 0x82 }
            .Concat(BitConverter.GetBytes(targetHandle))
            .Append((byte)(info != 0 ? 1 : 0))
            .Concat(BitConverter.GetBytes(info))
            .Concat(new byte[] { 0x6b, 0x00 })
            .ToArray();

    private static byte[] BuildCrewCreateRpc(string invitee, string crewName, byte org = 1)
    {
        byte[] inv = Sized(invitee);
        byte[] name = Sized(crewName);
        ushort invOffset = 7;
        ushort nameOffset = (ushort)(invOffset + inv.Length);
        return new byte[] { 0x80, 0x84 }
            .Concat(BitConverter.GetBytes(invOffset))
            .Concat(BitConverter.GetBytes(nameOffset))
            .Append(org)
            .Concat(inv)
            .Concat(name)
            .ToArray();
    }

    private static async Task<uint> RemoteHandleOfAsync(HeadlessPlayer observer, string targetHandle)
    {
        var view = await observer.WaitForViewNamedAsync(targetHandle);
        return (uint)view.ViewId | ((uint)view.SpawnId << 16);
    }

    public static async Task<object> ProbeIgnoredInteractionsAsync(HeadlessPlayer sender, string targetHandle, ThrowawayDatabase db, bool expectBlocked)
    {
        string prefix = await BuddyAddressPrefixAsync(db);
        sender.SkipReceived();
        byte counter = expectBlocked ? (byte)0x11 : (byte)0x12;
        string msg = expectBlocked ? "Blocked ignore tell" : "Allowed unignored tell";
        sender.SendRpc(BuildTellRpc(prefix + targetHandle, msg, counter));

        if (!expectBlocked)
        {
            await sender.WaitForRpcAsync($"2c {counter:x2} 84 00 00 8e");
            return new { sender = sender.Handle, blocked = false, tellDelivered = true };
        }

        // 1. Tell refused with LTOBJSRV_SOECHAT_IGNORING (0x0e000054)
        await sender.WaitForRpcAsync($"2c {counter:x2} 54 00 00 0e");

        // 2. Duel challenge refused with 53 FailUnavailable (0x01)
        uint handle = await RemoteHandleOfAsync(sender, targetHandle);
        sender.SendRpc(BuildDuelChallengeRpc(handle));
        await sender.WaitForRpcAsync("53 01 00");

        // 3. Secure trade request refused with 81 83 RequestInProgress (0x18000008)
        sender.SendRpc(BuildInfoTradeRequestRpc(handle, 0));
        await sender.WaitForRpcAsync("81 83");
        var tradeRefusal = sender.Received("81 83").Last();
        Check.Equal(0x18000008u, BitConverter.ToUInt32(tradeRefusal.Bytes, 4), "Ignored trade request returns 0x18000008");

        // 4. Crew creation invite refused with 80 85 CrewInviteDeclined (0x0d00001e)
        sender.SendRpc(BuildCrewCreateRpc(targetHandle, "QAIgnoreBlockedCrew"));
        await sender.WaitForRpcAsync("80 85");
        var crewRefusal = sender.Received("80 85").Last();
        Check.Equal(0x0d00001eu, BitConverter.ToUInt32(crewRefusal.Bytes, 9), "Ignored crew create invite returns CrewInviteDeclined");

        return new { sender = sender.Handle, blocked = true, tellRefused = true, duelRefused = true, tradeRefused = true, crewInviteRefused = true };
    }

    private static byte[] BuildTellRpc(string targetAddress, string text, byte counter)
    {
        byte[] name = Sized(targetAddress);
        byte[] body = Sized(text);
        ushort nameAt = 7;
        ushort textAt = (ushort)(nameAt + name.Length);
        return new byte[] { 0x29 }
            .Concat(BitConverter.GetBytes(nameAt))
            .Concat(BitConverter.GetBytes(textAt))
            .Concat(new byte[] { 0, counter })
            .Concat(name)
            .Concat(body)
            .ToArray();
    }

    public static async Task ProveIgnoreListParityAsync(HeadlessPlayer owner, HeadlessPlayer friend, ThrowawayDatabase db)
    {
        string prefix = await BuddyAddressPrefixAsync(db);
        string canonicalFriend = prefix + friend.Handle;

        // 1. Add friend with lowercase + foreign world prefix -> canonical 80 e1
        owner.SkipReceived();
        owner.SendRpc(BuildIgnoreEditRpc(0xe0, "SOE+MXO+OtherWorld+" + friend.Handle.ToLowerInvariant()));
        var added = await owner.WaitForRpcAsync("80 e1 08 00 84 00 00 8e");
        Check.Equal(canonicalFriend, StringAtOffset(added.Bytes, 2), "80 e1 canonicalizes to world prefix + handle");

        // 2. Self-ignore refused with 0x0e000041 and inserts no DB row
        owner.SendRpc(BuildIgnoreEditRpc(0xe0, prefix + owner.Handle));
        await owner.WaitForRpcAsync("80 e1 08 00 41 00 00 0e");
        Check.Equal(0L, await db.LongAsync($"SELECT COUNT(*) FROM ignorelist WHERE charId={owner.CharId} AND handle='{owner.Handle}'"),
            "Self-ignore inserted no DB row");

        // 3. While ignored: tell, duel, trade, crew-create from friend are all blocked without popping UI on owner
        owner.SkipReceived();
        int ownerDuelBefore = owner.Received("51").Count;
        int ownerTradeBefore = owner.Received("81 84").Count;
        int ownerCrewBefore = owner.Received("80 88").Count;
        await ProbeIgnoredInteractionsAsync(friend, owner.Handle, db, expectBlocked: true);
        Check.Equal(ownerDuelBefore, owner.Received("51").Count, "Owner receives no duel popup from ignored player");
        Check.Equal(ownerTradeBefore, owner.Received("81 84").Count, "Owner receives no trade popup from ignored player");
        Check.Equal(ownerCrewBefore, owner.Received("80 88").Count, "Owner receives no crew invite popup from ignored player");

        // 4. Lowercase unignore with foreign world prefix -> canonical 80 e3
        owner.SendRpc(BuildIgnoreEditRpc(0xe2, "SOE+MXO+OtherWorld+" + friend.Handle.ToLowerInvariant()));
        var removed = await owner.WaitForRpcAsync("80 e3 08 00 84 00 00 8e");
        Check.Equal(canonicalFriend, StringAtOffset(removed.Bytes, 2), "80 e3 canonicalizes to world prefix + handle");

        // 5. After unignore: tell from friend succeeds and reaches owner
        owner.SkipReceived();
        await ProbeIgnoredInteractionsAsync(friend, owner.Handle, db, expectBlocked: false);
        await owner.WaitForTextAsync("Allowed unignored tell");
    }

    private static async Task IgnoreListParity(ScenarioContext context)
    {
        var owner = await context.AddPlayerAsync(new CharacterSeed("IgnoreParityOwner"));
        var friend = await context.AddPlayerAsync(new CharacterSeed("QAFriend") { X = 17120 });
        var deleted = await context.AddPlayerAsync(new CharacterSeed("IgnoreDeleted") { X = 17220 });
        await owner.EnterWorldAsync();
        await friend.EnterWorldAsync();
        await deleted.EnterWorldAsync();
        await QuitAsync(deleted);
        await friend.WaitForViewNamedAsync(owner.Handle);

        // Mark IgnoreDeleted as deleted -> 80 e0 must refuse with 0x0e000041 and insert no row.
        await context.Database.ExecuteAsync($"UPDATE characters SET is_deleted=1 WHERE charId={deleted.CharId};");
        string prefix = await BuddyAddressPrefixAsync(context.Database);
        owner.SendRpc(BuildIgnoreEditRpc(0xe0, prefix + deleted.Handle));
        await owner.WaitForRpcAsync("80 e1 08 00 41 00 00 0e");
        Check.Equal(0L, await context.Database.LongAsync(
            $"SELECT COUNT(*) FROM ignorelist WHERE charId={owner.CharId} AND handle='{deleted.Handle}'"),
            "Deleted character cannot be ignored");

        await ProveIgnoreListParityAsync(owner, friend, context.Database);
    }
}
