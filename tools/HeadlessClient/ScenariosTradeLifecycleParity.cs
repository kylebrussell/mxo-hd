namespace HeadlessClient;

public static partial class Scenarios
{
    private const string TradeStatusAbortedPattern = "81 87 23 00 00 0e";
    private const string TradeStatusCancelledPattern = "81 87 1b 00 00 8e";

    private static byte[] TradeMovePacket(float x, float y, float z) =>
        WireFormat.FromHex("02 00 01 08")
            .Concat(BitConverter.GetBytes(x))
            .Concat(BitConverter.GetBytes(y))
            .Concat(BitConverter.GetBytes(z))
            .ToArray();

    public static async Task<object> HelperOpenTradeAsync(HeadlessPlayer actor, string targetHandle, uint infoAmount = 50u)
    {
        var target = await actor.WaitForViewNamedAsync(targetHandle);
        actor.SkipReceived();
        actor.SendRpc($"81 82 {Le(target.ViewId)} {target.SpawnId:x2} 00 01 {Le(infoAmount)} 6b 00");
        await actor.WaitForRpcAsync("81 83 0f 00 00 00 00 00");
        return new { actor = actor.Handle, target = targetHandle, opened = true, info = infoAmount };
    }

    public static async Task<object> HelperWalkAwayAbortTradeAsync(HeadlessPlayer actor, float farX, float y, float z)
    {
        actor.SkipReceived();
        actor.World.SendViewList(TradeMovePacket(farX, y, z));
        await actor.WaitForTextAsync("too far apart");
        await actor.WaitForRpcAsync(TradeStatusAbortedPattern);
        return new { actor = actor.Handle, movedToX = farX, aborted = true };
    }

    public static async Task<object> HelperReturnAndReopenTradeAsync(HeadlessPlayer actor, string targetHandle, float x, float y, float z, uint infoAmount = 50u)
    {
        actor.World.SendViewList(TradeMovePacket(x, y, z));
        await Task.Delay(250);
        return await HelperOpenTradeAsync(actor, targetHandle, infoAmount);
    }

    public static async Task<object> HelperVerifyTradeCancelledAsync(HeadlessPlayer actor)
    {
        await actor.WaitForRpcAsync(TradeStatusCancelledPattern);
        return new { actor = actor.Handle, cancelled = true };
    }

    public static async Task ProveTradeLifecycleParityAsync(HeadlessPlayer owner, HeadlessPlayer partner)
    {
        // 1. Partner opens a secure trade with owner (50 info) -> owner receives 81 84.
        owner.SkipReceived();
        await HelperOpenTradeAsync(partner, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        // 2. Partner walks 40 m away (> 30 m MaxDistanceMetres) -> BOTH receive 81 87 StatusAborted + chat notice.
        owner.SkipReceived();
        await HelperWalkAwayAbortTradeAsync(partner, 21120f, 495f, 2300f);
        await owner.WaitForTextAsync("too far apart");
        await owner.WaitForRpcAsync(TradeStatusAbortedPattern);

        // 3. Partner returns and re-opens trade -> proves aborted session was completely cleared on both sides.
        owner.SkipReceived();
        await HelperReturnAndReopenTradeAsync(partner, owner.Handle, 17120f, 495f, 2300f, 50u);
        await owner.WaitForRpcAsync("81 84");

        // 4. Owner cancels -> both receive 81 87 StatusCancelled.
        partner.SkipReceived();
        owner.SkipReceived();
        owner.SendRpc("81 85 03 00 00 00 00 00 6b 00");
        await owner.WaitForRpcAsync(TradeStatusCancelledPattern);
        await HelperVerifyTradeCancelledAsync(partner);

        Check.Equal(0, owner.World.Problems.Count, "Owner trade lifecycle framing clean");
        Check.Equal(0, partner.World.Problems.Count, "Partner trade lifecycle framing clean");
    }

    private static async Task TradeLifecycleParity(ScenarioContext context)
    {
        var partner = await context.AddPlayerAsync(new CharacterSeed("QAFriend") { X = 17120, Y = 495, Z = 2300, Info = 500 });
        var owner = await context.AddPlayerAsync(new CharacterSeed("TradeOwner") { X = 17000, Y = 495, Z = 2300, Info = 500 });
        await partner.EnterWorldAsync();
        await owner.EnterWorldAsync();
        await ProveTradeLifecycleParityAsync(owner, partner);
    }
}
