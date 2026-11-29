using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    private static byte[] BuildBuddyEditRpc(byte op, string address) =>
        new byte[] { 0x80, op, 4, 0 }.Concat(Sized(address)).ToArray();

    public static async Task ProveBuddyListParityAsync(HeadlessPlayer owner, HeadlessPlayer friend, ThrowawayDatabase db)
    {
        string prefix = await BuddyAddressPrefixAsync(db);
        string canonicalFriend = prefix + friend.Handle;
        var onlinePattern = BytePattern.Parse("80 de 05 00 00");

        // 1. Add friend using lowercase handle + foreign world prefix -> canonical handle in 80 d7 AND 80 de.
        owner.SendRpc(BuildBuddyEditRpc(0xd6, "SOE+MXO+OtherWorld+" + friend.Handle.ToLowerInvariant()));
        var added = await owner.WaitForRpcAsync("80 d7 08 00 84 00 00 8e");
        Check.Equal(canonicalFriend, StringAtOffset(added.Bytes, 2), "80 d7 normalizes to canonical world prefix + handle");
        await owner.WaitForRpcAsync(
            rpc => onlinePattern.IsMatch(rpc.Bytes) && StringAtOffset(rpc.Bytes, 2) == canonicalFriend,
            "80 de online notice carries canonical handle");

        // 2. Self-add is refused with FriendMissing (0x0e000041) and inserts no row.
        owner.SendRpc(BuildBuddyEditRpc(0xd6, prefix + owner.Handle));
        var selfRefused = await owner.WaitForRpcAsync("80 d7 08 00 41 00 00 0e");
        Check.Equal(prefix + owner.Handle, StringAtOffset(selfRefused.Bytes, 2), "Self-add refused with 0x0e000041");
        Check.Equal(0L, await db.LongAsync($"SELECT COUNT(*) FROM buddylist WHERE charId={owner.CharId} AND friendId={owner.CharId}"),
            "Self-add inserted no DB row");
    }

    private static async Task BuddyListParity(ScenarioContext context)
    {
        var ownerSeed = await context.AddPlayerAsync(new CharacterSeed("BuddyParityOwner"));
        var friend = await context.AddPlayerAsync(new CharacterSeed("QAFriend") { X = 17120 });
        var deleted = await context.AddPlayerAsync(new CharacterSeed("BuddyDeleted") { X = 17220 });
        var highIdSeed = await context.AddPlayerAsync(new CharacterSeed("BuddyHighId") { X = 17320 });
        await ownerSeed.EnterWorldAsync();
        await deleted.EnterWorldAsync();
        await highIdSeed.EnterWorldAsync();
        await QuitAsync(ownerSeed);
        await QuitAsync(deleted);
        await QuitAsync(highIdSeed);

        // Promote BuddyHighId in characters + buddylist to charId = 50000 (> Int16.MaxValue) so
        // FetchPlayersWhoAddedMeToBuddylist encounters a >32767 charId row (previously crashed with
        // OverflowException on reader.GetInt16(1) before reaching any other watcher like QAFriend).
        const uint highCharId = 50000;
        await context.Database.ExecuteAsync($"""
            UPDATE characters SET is_deleted=1 WHERE charId={deleted.CharId};
            DELETE FROM characters WHERE charId={highCharId};
            UPDATE characters SET charId={highCharId},is_online=0 WHERE charId={highIdSeed.CharId};
            INSERT INTO buddylist (charId, friendId, is_ignored) VALUES
                ({highCharId}, {ownerSeed.CharId}, 0),
                ({friend.CharId}, {ownerSeed.CharId}, 0),
                ({ownerSeed.CharId}, {deleted.CharId}, 0),
                ({ownerSeed.CharId}, {friend.CharId}, 1);
            """);

        await friend.EnterWorldAsync();

        // Owner logs in fresh -> FetchFriendList excludes deleted + ignored rows, and
        // FetchPlayersWhoAddedMeToBuddylist survives charId=50000 and delivers 80 de to QAFriend.
        string ownerUser = await context.Database.ScalarAsync(
            $"SELECT username FROM users JOIN characters USING (userId) WHERE charId={ownerSeed.CharId}");
        using var owner = await HeadlessPlayer.LoginAsync(context.Server.Address, ownerUser, "BuddyParityOwner");
        await owner.EnterWorldAsync();
        string prefix = await BuddyAddressPrefixAsync(context.Database);
        string ownerAddr = prefix + owner.Handle;
        var onlinePattern = BytePattern.Parse("80 de 05 00 00");
        var offlinePattern = BytePattern.Parse("80 df 04 00");
        await friend.WaitForRpcAsync(
            rpc => onlinePattern.IsMatch(rpc.Bytes) && StringAtOffset(rpc.Bytes, 2) == ownerAddr,
            "QAFriend receives 80 de online notice despite high-charId (50000) watcher in buddylist");

        // Owner's login 80 d7 list must exclude both the deleted buddy and the is_ignored=1 row.
        Check.Equal(0, owner.Received("80 d7").Count, "Login buddy list excludes deleted and is_ignored=1 rows");

        // Adding a deleted character is refused with 0x0e000041.
        owner.SendRpc(BuildBuddyEditRpc(0xd6, prefix + "BuddyDeleted"));
        await owner.WaitForRpcAsync("80 d7 08 00 41 00 00 0e");

        await ProveBuddyListParityAsync(owner, friend, context.Database);

        // Removing QAFriend (80 da) deletes only the is_ignored=0 buddy row and preserves the is_ignored=1 ignore row.
        owner.SendRpc(BuildBuddyEditRpc(0xda, prefix + friend.Handle));
        var removed = await owner.WaitForRpcAsync("80 db 08 00 84 00 00 8e");
        Check.Equal(prefix + friend.Handle, StringAtOffset(removed.Bytes, 2), "80 db carries canonical handle");
        Check.Equal(0L, await context.Database.LongAsync(
            $"SELECT COUNT(*) FROM buddylist WHERE charId={owner.CharId} AND friendId={friend.CharId} AND is_ignored=0"),
            "is_ignored=0 buddy row deleted by 80 da");
        Check.Equal(1L, await context.Database.LongAsync(
            $"SELECT COUNT(*) FROM buddylist WHERE charId={owner.CharId} AND friendId={friend.CharId} AND is_ignored=1"),
            "is_ignored=1 ignore row preserved by 80 da");

        // Owner quits -> FetchPlayersWhoAddedMeToBuddylist must survive charId=50000 and deliver 80 df to QAFriend.
        await QuitAsync(owner);
        await friend.WaitForRpcAsync(
            rpc => offlinePattern.IsMatch(rpc.Bytes) && StringAtOffset(rpc.Bytes, 2) == ownerAddr,
            "QAFriend receives 80 df offline notice despite high-charId (50000) watcher in buddylist");
    }
}
