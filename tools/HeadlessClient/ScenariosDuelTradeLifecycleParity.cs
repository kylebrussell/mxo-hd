using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const int DuelTradeOwnerX = 17000;
    public const int DuelTradeFriendX = 17120;
    public const int DuelTradeY = 495;
    public const int DuelTradeZ = 2300;

    public static async Task<object> HelperAcceptDuelAsync(HeadlessPlayer actor, string challengerHandle)
    {
        uint challenger = await RemoteHandleOfAsync(actor, challengerHandle);
        await actor.WaitForRpcAsync($"51 {Le(challenger)}");
        actor.SendRpc(BuildDuelResponseRpc(challenger, accepts: true));
        await actor.WaitForRpcAsync($"55 {Le(challenger)}");
        return new { actor = actor.Handle, acceptedDuelFrom = challengerHandle };
    }

    public static async Task<object> HelperTradeRefusedDuringDuelAsync(HeadlessPlayer actor, string targetHandle)
    {
        uint target = await RemoteHandleOfAsync(actor, targetHandle);
        actor.SkipReceived();
        actor.SendRpc($"81 82 {Le(target)} 01 {Le(50u)} 6b 00");
        // TradePackets.BuildRequestResult(name, TradePackets.RequestInCombat = 0x18000006): 81 83 <nameOff:0f 00> <06 00 00 18>
        await actor.WaitForRpcAsync("81 83 0f 00 06 00 00 18");
        return new { actor = actor.Handle, target = targetHandle, refusedInCombat = true };
    }

    public static async Task ProveDuelTradeLifecycleParityAsync(HeadlessPlayer owner, HeadlessPlayer friend)
    {
        uint friendForOwner = await RemoteHandleOfAsync(owner, friend.Handle);
        uint ownerForFriend = await RemoteHandleOfAsync(friend, owner.Handle);

        // 1. Active Secure Trade blocks /duel challenge (53 01 FailUnavailable) with zero 51 popup sent to friend.
        owner.SkipReceived();
        await HelperOpenTradeAsync(friend, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        int friendChallengesBefore = friend.Received("51").Count;
        owner.SkipReceived();
        owner.SendRpc(BuildDuelChallengeRpc(friendForOwner));
        await owner.WaitForRpcAsync($"53 01 00 {Le(friendForOwner)}");
        Check.Equal(friendChallengesBefore, friend.Received("51").Count, "Trading target receives no 51 duel popup");

        // Cancel trade.
        owner.SkipReceived();
        await HelperCancelTradeAsync(friend);
        await owner.WaitForRpcAsync("81 87");

        // 2. Pending duel challenge where trade opens before accept: friend's accept (52 01) converts to 53 01 FailUnavailable.
        owner.SkipReceived();
        friend.SkipReceived();
        owner.SendRpc(BuildDuelChallengeRpc(friendForOwner));
        await owner.WaitForRpcAsync($"54 {Le(friendForOwner)}");
        await friend.WaitForRpcAsync($"51 {Le(ownerForFriend)}");

        await HelperOpenTradeAsync(friend, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        int ownerBeginsBefore = owner.Received("55").Count;
        owner.SkipReceived();
        friend.SkipReceived();
        friend.SendRpc(BuildDuelResponseRpc(ownerForFriend, accepts: true));
        await owner.WaitForRpcAsync($"53 01 00 {Le(friendForOwner)}");
        await friend.WaitForRpcAsync($"53 01 00 {Le(ownerForFriend)}");
        Check.Equal(ownerBeginsBefore, owner.Received("55").Count, "Trade-blocked duel accept must not emit 55 DuelBegin");

        owner.SkipReceived();
        await HelperCancelTradeAsync(friend);
        await owner.WaitForRpcAsync("81 87");

        // 3. With clear state, /duel succeeds -> active duel (even before combat swings) blocks Secure Trade (81 83 RequestInCombat).
        owner.SkipReceived();
        friend.SkipReceived();
        owner.SendRpc(BuildDuelChallengeRpc(friendForOwner));
        await owner.WaitForRpcAsync($"54 {Le(friendForOwner)}");
        await HelperAcceptDuelAsync(friend, owner.Handle);
        await owner.WaitForRpcAsync($"55 {Le(friendForOwner)}");

        int ownerOffersBefore = owner.Received("81 84").Count;
        int friendOffersBefore = friend.Received("81 84").Count;
        owner.SkipReceived();
        owner.SendRpc($"81 82 {Le(friendForOwner)} 01 {Le(50u)} 6b 00");
        await owner.WaitForRpcAsync("81 83 0f 00 06 00 00 18");
        await HelperTradeRefusedDuringDuelAsync(friend, owner.Handle);
        Check.Equal(ownerOffersBefore, owner.Received("81 84").Count, "Dueling target receives no 81 84 trade offer");
        Check.Equal(friendOffersBefore, friend.Received("81 84").Count, "Dueling partner receives no 81 84 trade offer");

        // 4. Control: /duel stop ends the duel -> Secure Trade opens cleanly again and cancels cleanly.
        owner.SkipReceived();
        friend.SkipReceived();
        owner.SendRpc("50 00 00 00 00");
        await owner.WaitForRpcAsync($"56 02 00 {Le(friendForOwner)}");
        await friend.WaitForRpcAsync($"56 02 01 {Le(ownerForFriend)}");

        owner.SkipReceived();
        await HelperOpenTradeAsync(friend, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");
        owner.SkipReceived();
        await HelperCancelTradeAsync(friend);
        await owner.WaitForRpcAsync("81 87");
    }

    private static async Task DuelTradeLifecycleParity(ScenarioContext context)
    {
        var owner = await context.AddPlayerAsync(new CharacterSeed("DuelTradeOwner")
        {
            X = DuelTradeOwnerX, Y = DuelTradeY, Z = DuelTradeZ, Info = 500
        });
        var friend = await context.AddPlayerAsync(new CharacterSeed("QAFriend")
        {
            X = DuelTradeFriendX, Y = DuelTradeY, Z = DuelTradeZ, Info = 500
        });
        await owner.EnterWorldAsync();
        await friend.EnterWorldAsync();
        await ProveDuelTradeLifecycleParityAsync(owner, friend);
    }
}
