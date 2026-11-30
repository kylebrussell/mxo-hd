using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const int JackoutLifecycleOwnerX = 17000;
    public const int JackoutLifecycleFriendX = 17120;
    public const int JackoutLifecycleY = 495;
    public const int JackoutLifecycleZ = 2300;

    public static async Task<object> HelperVerifyJackoutAbortedTradeAsync(HeadlessPlayer partner, string actorHandle)
    {
        var actorView = await partner.WaitForViewNamedAsync(actorHandle);
        await partner.WaitForTextAsync("Trade cancelled: your partner is jacking out.");
        await partner.WaitForRpcAsync("81 87 23 00 00 0e");
        byte[] anim = await partner.WaitForViewUpdateAsync(actorView.ViewId, JackoutWatcherAnimPattern);
        return new { partner = partner.Handle, actor = actorHandle, tradeAborted = true, watcherKneelBytes = anim.Length };
    }

    public static async Task ProveJackoutLifecycleParityAsync(HeadlessPlayer owner, HeadlessPlayer partner)
    {
        var ownerView = await partner.WaitForViewNamedAsync(owner.Handle);

        // 1. Owner sits (/sit -> 34 0a) and opens a Secure Trade with partner.
        owner.SkipReceived();
        owner.SendRpc("34 0a");
        await owner.WaitForViewUpdateAsync(2, "03 28 ?? 40 0a 00 00 10");

        owner.SkipReceived();
        await HelperOpenTradeAsync(partner, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        // 2. Owner initiates emergency jackout (80 fc 02):
        //    - Secure Trade closes on BOTH sides (owner gets StatusCancelled 81 87 1b 00 00 8e + "you are jacking out.",
        //      partner gets StatusAborted 81 87 23 00 00 0e + "your partner is jacking out.")
        //    - Sitting stance clears (03 28 .. 40 00 00 00 10)
        //    - Emergency jackout kneel + countdown starts (34-byte own view + 2e 07 0x2e000023 + watcher kneel)
        owner.SkipReceived();
        partner.SkipReceived();
        owner.SendRpc("80 fc 02");

        await owner.WaitForTextAsync("Trade cancelled: you are jacking out.");
        await owner.WaitForRpcAsync("81 87 1b 00 00 8e");
        await owner.WaitForViewUpdateAsync(2, "03 28 ?? 40 00 00 00 10");
        byte[] ownStart = await owner.WaitForViewUpdateAsync(2, JackoutStartOwnViewPattern);
        Check.That(ownStart.Length >= 34, "Emergency jackout start own-view contains 34-byte retail kneel record");
        await owner.WaitForRpcAsync(JackoutStartRpcPattern);

        await HelperVerifyJackoutAbortedTradeAsync(partner, owner.Handle);

        // 3. Moving cancels emergency jackout cleanly.
        owner.SkipReceived();
        owner.World.SendViewList(MovePacket(JackoutLifecycleOwnerX + 60f, JackoutLifecycleY, JackoutLifecycleZ));
        await owner.WaitForViewUpdateAsync(2, JackoutCancelOwnViewPattern);
        await owner.WaitForRpcAsync(JackoutCancelRpcPattern);

        // 4. Control: Secure Trade reopens cleanly after cancelling jackout and cancels cleanly.
        owner.SkipReceived();
        await HelperOpenTradeAsync(partner, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");
        owner.SkipReceived();
        await HelperCancelTradeAsync(partner);
        await owner.WaitForRpcAsync("81 87");

        Check.Equal(0, owner.World.Problems.Count + partner.World.Problems.Count, "No protocol problems in jackout lifecycle parity");
    }

    private static async Task JackoutLifecycleParity(ScenarioContext context)
    {
        var owner = await context.AddPlayerAsync(new CharacterSeed("JackoutLifeOwner")
        {
            X = JackoutLifecycleOwnerX, Y = JackoutLifecycleY, Z = JackoutLifecycleZ, Info = 500
        });
        var partner = await context.AddPlayerAsync(new CharacterSeed("QAFriend")
        {
            X = JackoutLifecycleFriendX, Y = JackoutLifecycleY, Z = JackoutLifecycleZ, Info = 500
        });
        await partner.EnterWorldAsync();
        await owner.EnterWorldAsync();
        await ProveJackoutLifecycleParityAsync(owner, partner);
    }
}
