using System.Text;
using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    private static async Task IgnoreListLifecycle(ScenarioContext context)
    {
        var owner = await context.AddPlayerAsync(new CharacterSeed("IgnoreLifeOwner") { X = 17000, Y = 495, Z = 2300 });
        var friend = await context.AddPlayerAsync(new CharacterSeed("QAFriend") { X = 17120, Y = 495, Z = 2300 });
        var other = await context.AddPlayerAsync(new CharacterSeed("QAOther") { X = 17000, Y = 495, Z = 2420 });

        await context.Database.ExecuteAsync(
            $"DELETE FROM buddylist WHERE charId={owner.CharId}; " +
            $"INSERT INTO buddylist (charId, friendId, is_ignored) VALUES ({owner.CharId}, {friend.CharId}, 0);");

        await friend.EnterWorldAsync();
        await other.EnterWorldAsync();
        await owner.EnterWorldAsync();
        await friend.WaitForViewNamedAsync(owner.Handle);
        await other.WaitForViewNamedAsync(owner.Handle);

        string ownerUsername = await context.Database.ScalarAsync(
            $"SELECT username FROM users JOIN characters USING (userId) WHERE charId={owner.CharId}");
        await ProveIgnoreListLifecycleAsync(owner, friend, other, context.Database, ownerUsername, context.Server.Address);
    }

    /// <summary>
    /// End-to-end proof of the stock 7.6005 Ignore List lifecycle:
    /// 1) Ignoring a buddy (QAFriend) and a non-buddy (QAOther, lowercase) returns canonical 80 e1 (0x8e000084).
    /// 2) While ignored, tells (29 -> 2c 0x0e000054), area say (28 10 00), shout (28 10 01), and free-text emote
    ///    (28 20 00) from ignored senders do not reach the ignorer (while non-ignoring observers still receive them).
    /// 3) Relogging on the same live server delivers silent 80 e1 (0x8e00003d) for both ignored players, omits the
    ///    ignored buddy from 80 d7/80 de (guaranteeing one row only under Ignore, never duplicated under Online),
    ///    emits zero 80 e1 0x8e000084 login spam, and preserves server-side tell + area/say blocking across fast relog.
    /// 4) Un-ignoring QAFriend (buddy) returns canonical 80 e3 (0x8e000084) followed by silent 80 d7 (0x8e00003b
    ///    FriendOnlineListed) restoring the Online buddy row, while un-ignoring QAOther (non-buddy) returns 80 e3
    ///    only; tell + area/say delivery resumes, and a final relog lists QAFriend under Online with zero 80 e1.
    /// </summary>
    public static async Task ProveIgnoreListLifecycleAsync(
        HeadlessPlayer owner,
        HeadlessPlayer friend,
        HeadlessPlayer other,
        ThrowawayDatabase db,
        string ownerUsername,
        ServerAddress serverAddress)
    {
        static int IndexOfRpc(IReadOnlyList<RpcRecord> rpcs, Func<byte[], bool> predicate)
        {
            for (int i = 0; i < rpcs.Count; i++)
                if (predicate(rpcs[i].Bytes)) return i;
            return -1;
        }

        string prefix = await BuddyAddressPrefixAsync(db);
        string canonicalFriend = prefix + friend.Handle;
        string canonicalOther = prefix + other.Handle;

        // 1. Add buddy QAFriend (Buddy List UI -> Ignore) and non-buddy qaother (/ignore qaother lowercase).
        owner.SkipReceived();
        owner.SendRpc(BuildIgnoreEditRpc(0xe0, canonicalFriend));
        var friendAdded = await owner.WaitForRpcAsync("80 e1 08 00 84 00 00 8e");
        Check.Equal(canonicalFriend, StringAtOffset(friendAdded.Bytes, 2), "80 e1 canonicalizes ignored buddy");

        owner.SkipReceived();
        owner.SendRpc(BuildIgnoreEditRpc(0xe0, prefix + other.Handle.ToLowerInvariant()));
        var otherAdded = await owner.WaitForRpcAsync("80 e1 08 00 84 00 00 8e");
        Check.Equal(canonicalOther, StringAtOffset(otherAdded.Bytes, 2), "80 e1 canonicalizes lowercase non-buddy");

        // 2. While ignored: tells, area say, shout, and /me emote from QAFriend and QAOther never reach owner.
        await AssertBlockedChatAndTellAsync(owner, friend, other, db, "pre-relog-friend", 0x21);
        await AssertBlockedChatAndTellAsync(owner, other, friend, db, "pre-relog-other", 0x22);

        // 3. Fast relog on the same live server: silent 80 e1 (0x8e00003d) for both ignored handles, ZERO 80 d7 /
        //    80 de for ignored buddy QAFriend (one row only under Ignore, no Online duplicate), ZERO 80 e1 Success
        //    ("Ignoring %s.") spam, and server-side blocking still holds.
        string ownerHandle = owner.Handle;
        uint ownerCharId = owner.CharId;
        await QuitAsync(owner);

        using HeadlessPlayer relogged = await HeadlessPlayer.LoginAsync(serverAddress, ownerUsername, ownerHandle);
        await relogged.EnterWorldAsync();
        await relogged.WaitUntilAsync(() =>
            relogged.World.RpcSnapshot().Count(r =>
                r.Bytes.Length >= 8 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xe1 &&
                BitConverter.ToUInt32(r.Bytes, 4) == IgnoreListPackets.Listed) >= 2,
            "Both ignored handles listed silently on relog", TimeSpan.FromSeconds(8));
        await Task.Delay(200);

        var loginRpcs = relogged.World.RpcSnapshot();
        int friendIgnoreIdx = IndexOfRpc(loginRpcs, b => b.Length >= 8 && b[0] == 0x80 && b[1] == 0xe1 &&
            BitConverter.ToUInt32(b, 4) == IgnoreListPackets.Listed &&
            StringAtOffset(b, 2) == canonicalFriend);
        int otherIgnoreIdx = IndexOfRpc(loginRpcs, b => b.Length >= 8 && b[0] == 0x80 && b[1] == 0xe1 &&
            BitConverter.ToUInt32(b, 4) == IgnoreListPackets.Listed &&
            StringAtOffset(b, 2) == canonicalOther);
        int friendBuddyCount = loginRpcs.Count(r => r.Bytes.Length >= 8 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xd7 &&
            StringAtOffset(r.Bytes, 2) == canonicalFriend);
        int friendOnlineCount = loginRpcs.Count(r => r.Bytes.Length >= 4 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xde &&
            StringAtOffset(r.Bytes, 2) == canonicalFriend);

        Check.That(friendIgnoreIdx >= 0 && otherIgnoreIdx >= 0, "Relog sends silent 80 e1 (0x8e00003d) for both ignored players");
        Check.Equal(0, friendBuddyCount, "Ignored buddy must NOT receive 80 d7 on relog (one row only under Ignore, not duplicated under Online)");
        Check.Equal(0, friendOnlineCount, "Ignored buddy must NOT receive 80 de on relog");
        Check.Equal(0, loginRpcs.Count(r => r.Bytes.Length >= 8 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xe1 &&
            BitConverter.ToUInt32(r.Bytes, 4) == IgnoreListPackets.Success),
            "Relog must not emit 80 e1 Success (0x8e000084) login spam");

        // Post-relog blocking (exercises fast-relog IgnoreFilter session ownership).
        await AssertBlockedChatAndTellAsync(relogged, friend, other, db, "post-relog-friend", 0x23);
        await AssertBlockedChatAndTellAsync(relogged, other, friend, db, "post-relog-other", 0x24);

        // 4. Un-ignore QAFriend -> canonical 80 e3 (0x8e000084) + silent 80 d7 (0x8e00003b FriendOnlineListed)
        //    restoring QAFriend cleanly under Online; un-ignore QAOther -> canonical 80 e3 ONLY (no 80 d7).
        int beforeUnignoreFriend = relogged.World.RpcSnapshot().Count;
        relogged.SkipReceived();
        relogged.SendRpc(BuildIgnoreEditRpc(0xe2, canonicalFriend));
        var friendRemoved = await relogged.WaitForRpcAsync("80 e3 08 00 84 00 00 8e");
        Check.Equal(canonicalFriend, StringAtOffset(friendRemoved.Bytes, 2), "80 e3 canonicalizes un-ignored buddy");
        var friendRestored = await relogged.WaitForRpcAsync("80 d7 08 00 3b 00 00 8e");
        Check.Equal(canonicalFriend, StringAtOffset(friendRestored.Bytes, 2),
            "Un-ignoring buddy restores Online row via silent 80 d7 (0x8e00003b)");
        var afterFriendSlice = relogged.World.RpcSnapshot().Skip(beforeUnignoreFriend).ToList();
        Check.Equal(0, afterFriendSlice.Count(r => r.Bytes.Length >= 8 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xd7 &&
            BitConverter.ToUInt32(r.Bytes, 4) == IgnoreListPackets.Success),
            "Restoring un-ignored buddy must not send 0x8e000084 ('Added ...' spam)");

        int beforeUnignoreOther = relogged.World.RpcSnapshot().Count;
        relogged.SkipReceived();
        relogged.SendRpc(BuildIgnoreEditRpc(0xe2, canonicalOther));
        var otherRemoved = await relogged.WaitForRpcAsync("80 e3 08 00 84 00 00 8e");
        Check.Equal(canonicalOther, StringAtOffset(otherRemoved.Bytes, 2), "80 e3 canonicalizes un-ignored non-buddy");
        await Task.Delay(150);
        Check.Equal(0, relogged.World.RpcSnapshot().Skip(beforeUnignoreOther)
            .Count(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xd7),
            "Un-ignoring non-buddy must not send 80 d7");
        Check.Equal(0L, await db.LongAsync($"SELECT COUNT(*) FROM ignorelist WHERE charId={ownerCharId}"),
            "ignorelist table empty after removing both ignores");

        await AssertAllowedChatAndTellAsync(relogged, friend, db, "unignored-friend", 0x25);
        await AssertAllowedChatAndTellAsync(relogged, other, db, "unignored-other", 0x26);

        // Final relog confirms ignore list stays empty and QAFriend is listed once under Online via 80 d7 + 80 de.
        await QuitAsync(relogged);
        using HeadlessPlayer reloggedClean = await HeadlessPlayer.LoginAsync(serverAddress, ownerUsername, ownerHandle);
        await reloggedClean.EnterWorldAsync();
        await reloggedClean.WaitForRpcAsync("80 d7 08 00 3b 00 00 8e");
        await reloggedClean.WaitForRpcAsync("80 de");
        await Task.Delay(150);
        Check.Equal(0, reloggedClean.World.RpcSnapshot().Count(r => r.Bytes.Length >= 2 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xe1),
            "No 80 e1 packets after un-ignoring and relogging");
        Check.Equal(1, reloggedClean.World.RpcSnapshot().Count(r => r.Bytes.Length >= 8 && r.Bytes[0] == 0x80 && r.Bytes[1] == 0xd7 &&
            StringAtOffset(r.Bytes, 2) == canonicalFriend),
            "Un-ignored buddy receives exactly one 80 d7 row on final relog");
        await QuitAsync(reloggedClean);
    }

    private static async Task AssertBlockedChatAndTellAsync(
        HeadlessPlayer ignorer,
        HeadlessPlayer sender,
        HeadlessPlayer nonIgnoringWitness,
        ThrowawayDatabase db,
        string tag,
        byte counter)
    {
        string prefix = await BuddyAddressPrefixAsync(db);
        string tellText = $"Blocked tell {tag}";
        string sayText = $"Blocked say {tag}";
        string shoutText = $"Blocked shout {tag}";
        string emoteText = $"waves blocked {tag}";

        int ignorerCursor = ignorer.World.RpcSnapshot().Count;
        int witnessCursor = nonIgnoringWitness.World.RpcSnapshot().Count;
        sender.SkipReceived();

        sender.SendRpc(BuildTellRpc(prefix + ignorer.Handle, tellText, counter));
        await sender.WaitForRpcAsync($"2c {counter:x2} 54 00 00 0e");

        sender.SendRpc(BuildChatRpc(0x10, false, sayText));
        sender.SendRpc(BuildChatRpc(0x10, true, shoutText));
        sender.SendRpc(BuildChatRpc(0x20, false, emoteText));

        await nonIgnoringWitness.WaitUntilAsync(() =>
            nonIgnoringWitness.World.RpcSnapshot().Skip(witnessCursor).Any(r => Contains(r.Bytes, sayText)) &&
            nonIgnoringWitness.World.RpcSnapshot().Skip(witnessCursor).Any(r => Contains(r.Bytes, shoutText)) &&
            nonIgnoringWitness.World.RpcSnapshot().Skip(witnessCursor).Any(r => Contains(r.Bytes, emoteText)),
            $"Non-ignoring witness receives say/shout/emote {tag}", TimeSpan.FromSeconds(8));

        await Task.Delay(200);
        var ignorerSlice = ignorer.World.RpcSnapshot().Skip(ignorerCursor).ToList();
        Check.That(!ignorerSlice.Any(r => Contains(r.Bytes, tellText)), $"Ignorer must not receive tell {tag}");
        Check.That(!ignorerSlice.Any(r => Contains(r.Bytes, sayText)), $"Ignorer must not receive say {tag}");
        Check.That(!ignorerSlice.Any(r => Contains(r.Bytes, shoutText)), $"Ignorer must not receive shout {tag}");
        Check.That(!ignorerSlice.Any(r => Contains(r.Bytes, emoteText)), $"Ignorer must not receive emote {tag}");
    }

    private static async Task AssertAllowedChatAndTellAsync(
        HeadlessPlayer receiver,
        HeadlessPlayer sender,
        ThrowawayDatabase db,
        string tag,
        byte counter)
    {
        string prefix = await BuddyAddressPrefixAsync(db);
        string tellText = $"Allowed tell {tag}";
        string sayText = $"Allowed say {tag}";

        int receiverCursor = receiver.World.RpcSnapshot().Count;
        sender.SkipReceived();

        sender.SendRpc(BuildTellRpc(prefix + receiver.Handle, tellText, counter));
        await sender.WaitForRpcAsync($"2c {counter:x2} 84 00 00 8e");
        sender.SendRpc(BuildChatRpc(0x10, false, sayText));

        await receiver.WaitUntilAsync(() =>
            receiver.World.RpcSnapshot().Skip(receiverCursor).Any(r => Contains(r.Bytes, tellText)) &&
            receiver.World.RpcSnapshot().Skip(receiverCursor).Any(r => Contains(r.Bytes, sayText)),
            $"Un-ignored receiver gets tell + area say {tag}", TimeSpan.FromSeconds(8));
    }
}
