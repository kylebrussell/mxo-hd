using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const int EmoteLifecycleOwnerX = 17000;
    public const int EmoteLifecycleFriendX = 17120;
    public const int EmoteLifecycleIgnoreX = 17000;
    public const int EmoteLifecycleY = 495;
    public const int EmoteLifecycleZ = 2300;
    public const int EmoteLifecycleIgnoreZ = 2420;

    public static async Task<object> HelperAcceptHugAsync(HeadlessPlayer actor, string requesterHandle)
    {
        var requester = await actor.WaitForViewNamedAsync(requesterHandle);
        await actor.WaitForRpcAsync($"31 {HugId} {HandleOf(requester)}");
        actor.SendRpc($"32 01 {HugId} {HandleOf(requester)} 00 00 00 00 00");
        return new { actor = actor.Handle, acceptedHugFrom = requesterHandle };
    }

    public static async Task<object> HelperIgnorePlayerAsync(HeadlessPlayer actor, string targetHandle)
    {
        actor.SkipReceived();
        actor.SendRpc(new byte[] { 0x80, 0xe0, 4, 0 }.Concat(Sized(targetHandle)).ToArray());
        await actor.WaitForRpcAsync("80 e1 08 00 84 00 00 8e");
        return new { actor = actor.Handle, ignored = targetHandle };
    }

    public static async Task ProveEmoteLifecycleParityAsync(HeadlessPlayer owner, HeadlessPlayer friend, HeadlessPlayer ignorer)
    {
        var friendView = await owner.WaitForViewNamedAsync(friend.Handle);
        var ignorerView = await owner.WaitForViewNamedAsync(ignorer.Handle);

        // 1. Active trade refuses /hug with ResultCannotPerform (32 04) and sends zero 31 popup to friend.
        owner.SkipReceived();
        await HelperOpenTradeAsync(friend, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        int friendRequestsBefore = friend.Received("31").Count;
        owner.SkipReceived();
        owner.SendRpc(EmoteRecord(Hug, HandleBytes(friendView)));
        await owner.WaitForRpcAsync($"32 04 {HugId} {HandleOf(friendView)} 00 00 00 00 01");
        Check.Equal(friendRequestsBefore, friend.Received("31").Count, "Trading target receives no 31 emote popup");

        // Cancel the trade.
        owner.SkipReceived();
        await HelperCancelTradeAsync(friend);
        await owner.WaitForRpcAsync("81 87");

        // 2. Ignored target refuses /hug immediately with ResultIgnoring (32 07) and sends zero 31 popup to ignorer.
        int ignorerRequestsBefore = ignorer.Received("31").Count;
        owner.SkipReceived();
        owner.SendRpc(EmoteRecord(Hug, HandleBytes(ignorerView)));
        await owner.WaitForRpcAsync($"32 07 {HugId} {HandleOf(ignorerView)} 00 00 00 00 01");
        Check.Equal(ignorerRequestsBefore, ignorer.Received("31").Count, "Ignoring target receives no 31 emote popup");

        // 3. Pending request where trade opens before accept: friend's accept (32 01) converts to ResultCannotPerform (32 04).
        owner.SkipReceived();
        friend.SkipReceived();
        owner.SendRpc(EmoteRecord(Hug, HandleBytes(friendView)));
        await owner.WaitForViewUpdateAsync(2, $"01 28 ?? 01 00 25 c9 00 00 10 {HandleOf(friendView)}");
        await friend.WaitForRpcAsync($"31 {HugId}");

        await HelperOpenTradeAsync(friend, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");
        owner.SkipReceived();
        var ownerViewForFriend = await friend.WaitForViewNamedAsync(owner.Handle);
        friend.SendRpc($"32 01 {HugId} {HandleOf(ownerViewForFriend)} 00 00 00 00 00");
        await owner.WaitForRpcAsync($"32 04 {HugId} {HandleOf(friendView)} 00 00 00 00 01");

        owner.SkipReceived();
        await HelperCancelTradeAsync(friend);
        await owner.WaitForRpcAsync("81 87");

        // 4. Control: with clear state, /hug to friend succeeds cleanly (31 -> 32 01 + accepted animation).
        owner.SkipReceived();
        friend.SkipReceived();
        owner.SendRpc(EmoteRecord(Hug, HandleBytes(friendView)));
        await owner.WaitForViewUpdateAsync(2, $"01 28 ?? 01 00 25 c9 00 00 10 {HandleOf(friendView)}");
        await HelperAcceptHugAsync(friend, owner.Handle);
        await owner.WaitForRpcAsync($"32 01 {HugId} {HandleOf(friendView)} 00 00 00 00 01");
        await owner.WaitForViewUpdateAsync(2, $"01 28 ?? 02 00 25 ca 00 00 10 {HandleOf(friendView)}");
    }

    private static async Task EmoteLifecycleParity(ScenarioContext context)
    {
        var owner = await context.AddPlayerAsync(new CharacterSeed("EmoteOwner")
        {
            X = EmoteLifecycleOwnerX, Y = EmoteLifecycleY, Z = EmoteLifecycleZ, Info = 500
        });
        var friend = await context.AddPlayerAsync(new CharacterSeed("QAFriend")
        {
            X = EmoteLifecycleFriendX, Y = EmoteLifecycleY, Z = EmoteLifecycleZ, Info = 500
        });
        var ignorer = await context.AddPlayerAsync(new CharacterSeed("QAOther")
        {
            X = EmoteLifecycleIgnoreX, Y = EmoteLifecycleY, Z = EmoteLifecycleIgnoreZ, Info = 500
        });

        await friend.EnterWorldAsync();
        await ignorer.EnterWorldAsync();
        await HelperIgnorePlayerAsync(ignorer, owner.Handle);
        await owner.EnterWorldAsync();

        await ProveEmoteLifecycleParityAsync(owner, friend, ignorer);
    }
}
