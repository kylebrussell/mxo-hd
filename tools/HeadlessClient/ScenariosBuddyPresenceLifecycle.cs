using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    private static bool IsMaraCentralFixtureBooth(ViewCreation view) =>
        view.Attributes.TryGetValue("Position", out var position) &&
        Math.Abs(BitConverter.ToDouble(position) - 17000) < 10 &&
        Math.Abs(BitConverter.ToDouble(position, 16) - 2300) < 300;

    public static async Task EnterLoadingAreaViaMaraCentralBoothAsync(HeadlessPlayer player)
    {
        await player.WaitUntilAsync(() => player.ViewsOfGoid(HardlineBooths.PhoneBoothType).Any(IsMaraCentralFixtureBooth),
            $"{player.Handle} sees Mara Central booth 152", TimeSpan.FromSeconds(10));
        var booth = player.ViewsOfGoid(HardlineBooths.PhoneBoothType).Last(IsMaraCentralFixtureBooth);

        player.SkipReceived();
        player.SendRpc($"80 c7 {MissionNpcId(booth)} 05 00");
        await player.WaitForRpcAsync("80 fb");
        player.SendRpc("80 fc 01");
        await player.WaitForRpcAsync("80 fd 00 00 00 00 01 00");
        player.SendRpc("80 fe 01");
        await player.WaitForRpcAsync("81 07");
        player.SendRpc("81 08 00 00 00 00");
        await player.WaitForLoadingAreaAsync();
        player.World.SendRpcs(WireFormat.FromHex($"6c {Le(1u)} {Le(0u)}"), WireFormat.FromHex("05"));
        await player.WaitForRpcAsync($"6d {Le(1u)}");
    }

    public static async Task ReturnFromLoadingAreaToMaraCentralAsync(HeadlessPlayer player)
    {
        long laLife = player.World.CurrentOwnViewLife().Life;
        player.SkipReceived();
        player.SendRpc($"80 ff {Le(1u)} {Le(152u)}");
        await player.WaitForRpcAsync("81 07");
        player.SendRpc("81 08 00 00 00 00");
        await player.WaitForRpcAsync($"06 0e 00 {Le(1u)}");
        player.SendRpc("05");
        await player.WaitUntilAsync(() =>
        {
            var life = player.World.CurrentOwnViewLife();
            return life.Life != laLife && life.OwnViewReady;
        }, $"{player.Handle} returns from LA to Mara Central", TimeSpan.FromSeconds(20));
        player.SendRpc("0c 01");
    }

    public static async Task ProveBuddyPresenceLifecycleAsync(
        HeadlessPlayer owner,
        HeadlessPlayer maraFriend,
        HeadlessPlayer laFriend,
        string offlineHandle,
        ServerAddress address,
        ThrowawayDatabase db,
        Dictionary<string, HeadlessPlayer>? helpers = null)
    {
        string prefix = await BuddyAddressPrefixAsync(db);
        string maraAddr = prefix + maraFriend.Handle;
        string laAddr = prefix + laFriend.Handle;
        string offlineAddr = prefix + offlineHandle;
        var onlineListed = BytePattern.Parse("80 d7 08 00 3b 00 00 8e");
        var offlineListed = BytePattern.Parse("80 d7 08 00 3c 00 00 8e");
        var friendOnline = BytePattern.Parse("80 de 05 00 00");
        var friendOffline = BytePattern.Parse("80 df 04 00");

        // 1. Initial login sends 80 d7 ONCE per buddy (not duplicated on CLIENT_SPAWN_READY) and
        //    marks BOTH MaraCentral friend AND Loading-Area friend online (3b), while offline buddy is 3c.
        await owner.WaitUntilAsync(() => owner.Received("80 d7").Count >= 3, "initial 80 d7 buddy list", TimeSpan.FromSeconds(10));
        await Task.Delay(300);
        var initialD7 = owner.Received("80 d7");
        Check.Equal(3, initialD7.Count, "80 d7 buddy list sent exactly once per buddy on login");
        Check.That(initialD7.Any(r => onlineListed.IsMatch(r.Bytes) && StringAtOffset(r.Bytes, 2) == maraAddr),
            "In-district buddy listed online (3b)");
        Check.That(initialD7.Any(r => onlineListed.IsMatch(r.Bytes) && StringAtOffset(r.Bytes, 2) == laAddr),
            "Loading Area buddy listed online (3b), not falsely offline (3c)");
        Check.That(initialD7.Any(r => offlineListed.IsMatch(r.Bytes) && StringAtOffset(r.Bytes, 2) == offlineAddr),
            "Offline buddy listed offline (3c)");

        // 2. Mara friend round-trips through Loading Area -> ZERO spurious 80 de or 80 df on owner,
        //    and ZERO re-sent 80 d7 on Mara friend.
        int ownerBeforeFriendLa = owner.World.RpcSnapshot().Count;
        int friendBeforeLa = maraFriend.World.RpcSnapshot().Count;
        await EnterLoadingAreaViaMaraCentralBoothAsync(maraFriend);
        await ReturnFromLoadingAreaToMaraCentralAsync(maraFriend);
        await Task.Delay(300);
        var ownerDuringFriendLa = owner.World.RpcSnapshot().Skip(ownerBeforeFriendLa).ToArray();
        var friendDuringLa = maraFriend.World.RpcSnapshot().Skip(friendBeforeLa).ToArray();
        Check.That(!ownerDuringFriendLa.Any(r => friendOnline.IsMatch(r.Bytes) || friendOffline.IsMatch(r.Bytes)),
            "Friend LA round-trip emits no spurious 80 de or 80 df notices to watcher");
        Check.That(!friendDuringLa.Any(r => BytePattern.Parse("80 d7").IsMatch(r.Bytes)),
            "Friend LA round-trip does not re-send 80 d7 buddy list");

        // 3. Owner enters Loading Area -> ZERO re-sent 80 d7 on owner and ZERO spurious 80 de on Mara friend.
        int ownerBeforeOwnerLa = owner.World.RpcSnapshot().Count;
        int friendBeforeOwnerLa = maraFriend.World.RpcSnapshot().Count;
        await EnterLoadingAreaViaMaraCentralBoothAsync(owner);
        await Task.Delay(300);
        Check.That(!owner.World.RpcSnapshot().Skip(ownerBeforeOwnerLa).Any(r => BytePattern.Parse("80 d7").IsMatch(r.Bytes)),
            "Owner entering Loading Area does not re-send 80 d7");
        Check.That(!maraFriend.World.RpcSnapshot().Skip(friendBeforeOwnerLa).Any(r => friendOnline.IsMatch(r.Bytes)),
            "Owner entering Loading Area does not re-announce 80 de to friend");

        // 4. While owner sits in Loading Area, Mara friend logs out -> owner receives live 80 df in LA!
        owner.SkipReceived();
        string friendUser = await db.ScalarAsync(
            $"SELECT username FROM users JOIN characters USING (userId) WHERE charId={maraFriend.CharId}");
        string friendHandle = maraFriend.Handle;
        await QuitAsync(maraFriend);
        await owner.WaitForRpcAsync(
            r => friendOffline.IsMatch(r.Bytes) && StringAtOffset(r.Bytes, 2) == maraAddr,
            "Owner in Loading Area receives live 80 df when friend logs out");

        // 5. Still in Loading Area, Mara friend logs back in -> owner receives live 80 de in LA!
        owner.SkipReceived();
        var returnedFriend = await HeadlessPlayer.LoginAsync(address, friendUser, friendHandle);
        if (helpers != null) helpers[friendHandle] = returnedFriend;
        await returnedFriend.EnterWorldAsync();
        await owner.WaitForRpcAsync(
            r => friendOnline.IsMatch(r.Bytes) && StringAtOffset(r.Bytes, 2) == maraAddr,
            "Owner in Loading Area receives live 80 de when friend logs back in");

        // 6. Owner returns from Loading Area to Mara Central -> ZERO re-sent 80 d7, ZERO spurious 80 de on friend.
        int ownerBeforeReturn = owner.World.RpcSnapshot().Count;
        int friendBeforeReturn = returnedFriend.World.RpcSnapshot().Count;
        await ReturnFromLoadingAreaToMaraCentralAsync(owner);
        await Task.Delay(300);
        Check.That(!owner.World.RpcSnapshot().Skip(ownerBeforeReturn).Any(r => BytePattern.Parse("80 d7").IsMatch(r.Bytes)),
            "Owner returning from LA to Mara does not re-send 80 d7");
        Check.That(!returnedFriend.World.RpcSnapshot().Skip(friendBeforeReturn).Any(r => friendOnline.IsMatch(r.Bytes)),
            "Owner returning from LA to Mara does not re-announce 80 de");

        // 7. Loading Area buddy logs out directly from LA -> owner in Mara receives live 80 df!
        owner.SkipReceived();
        await QuitAsync(laFriend);
        await owner.WaitForRpcAsync(
            r => friendOffline.IsMatch(r.Bytes) && StringAtOffset(r.Bytes, 2) == laAddr,
            "Owner receives live 80 df when Loading Area buddy quits");

        Check.Equal(0, owner.World.Problems.Count, "Owner buddy presence lifecycle framing clean");
        Check.Equal(0, returnedFriend.World.Problems.Count, "Friend buddy presence lifecycle framing clean");
        if (helpers == null) returnedFriend.Dispose();
    }

    private static async Task BuddyPresenceLifecycle(ScenarioContext context)
    {
        var ownerSeed = await context.AddPlayerAsync(new CharacterSeed("BuddyLifeOwner") { X = 17000, Y = 495, Z = 2300 });
        var maraFriend = await context.AddPlayerAsync(new CharacterSeed("QAFriend") { X = 17120, Y = 495, Z = 2300 });
        var laFriend = await context.AddPlayerAsync(new CharacterSeed("QAOther") { X = 17000, Y = 495, Z = 2300 });
        var offlineSeed = await context.AddPlayerAsync(new CharacterSeed("QAFar") { X = 17240, Y = 495, Z = 2300 });
        var addLaTarget = await context.AddPlayerAsync(new CharacterSeed("QALaAdd") { X = 17000, Y = 495, Z = 2300 });

        await ownerSeed.EnterWorldAsync();
        await offlineSeed.EnterWorldAsync();
        await QuitAsync(ownerSeed);
        await QuitAsync(offlineSeed);

        await context.Database.ExecuteAsync($"""
            DELETE FROM buddylist WHERE charId IN ({ownerSeed.CharId},{maraFriend.CharId});
            INSERT INTO buddylist (charId, friendId, is_ignored) VALUES
                ({ownerSeed.CharId}, {maraFriend.CharId}, 0),
                ({ownerSeed.CharId}, {laFriend.CharId}, 0),
                ({ownerSeed.CharId}, {offlineSeed.CharId}, 0),
                ({maraFriend.CharId}, {ownerSeed.CharId}, 0);
            """);

        await maraFriend.EnterWorldAsync();
        await laFriend.EnterWorldAsync();
        await EnterLoadingAreaViaMaraCentralBoothAsync(laFriend);
        await addLaTarget.EnterWorldAsync();
        await EnterLoadingAreaViaMaraCentralBoothAsync(addLaTarget);

        string ownerUser = await context.Database.ScalarAsync(
            $"SELECT username FROM users JOIN characters USING (userId) WHERE charId={ownerSeed.CharId}");
        using var owner = await HeadlessPlayer.LoginAsync(context.Server.Address, ownerUser, ownerSeed.Handle);
        await owner.EnterWorldAsync();

        await ProveBuddyPresenceLifecycleAsync(owner, maraFriend, laFriend, offlineSeed.Handle, context.Server.Address, context.Database);

        // 8. Adding a buddy who is sitting in the Loading Area returns 80 d7 84 + immediate 80 de online notice!
        string prefix = await BuddyAddressPrefixAsync(context.Database);
        string addLaAddr = prefix + addLaTarget.Handle;
        var friendOnline = BytePattern.Parse("80 de 05 00 00");
        owner.SkipReceived();
        owner.SendRpc(BuildBuddyEditRpc(0xd6, addLaAddr));
        await owner.WaitForRpcAsync("80 d7 08 00 84 00 00 8e");
        await owner.WaitForRpcAsync(
            r => friendOnline.IsMatch(r.Bytes) && StringAtOffset(r.Bytes, 2) == addLaAddr,
            "Adding a buddy sitting in Loading Area immediately delivers 80 de online notice");

        await QuitAsync(addLaTarget);
    }
}
