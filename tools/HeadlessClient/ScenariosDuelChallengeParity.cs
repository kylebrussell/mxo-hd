using System.Buffers.Binary;

namespace HeadlessClient;

public static partial class Scenarios
{
    public static async Task<object> HelperDuelChallengeAndMoveFarAsync(
        HeadlessPlayer challenger, string targetHandle, float farX, float farY, float farZ)
    {
        uint target = await RemoteHandleOfAsync(challenger, targetHandle);
        challenger.SkipReceived();
        challenger.SendRpc(BuildDuelChallengeRpc(target));
        await challenger.WaitForRpcAsync($"54 {Le(target)}");
        challenger.World.SendViewList(BuildPositionUpdate(farX, farY, farZ));
        await Task.Delay(TimeSpan.FromMilliseconds(350));
        return new { challenger = challenger.Handle, target = targetHandle, movedTo = new { x = farX, y = farY, z = farZ } };
    }

    public static async Task<object> HelperDuelReturnAndChallengeAsync(
        HeadlessPlayer challenger, string targetHandle, float nearX, float nearY, float nearZ)
    {
        challenger.World.SendViewList(BuildPositionUpdate(nearX, nearY, nearZ));
        await Task.Delay(TimeSpan.FromMilliseconds(350));
        uint target = await RemoteHandleOfAsync(challenger, targetHandle);
        challenger.SkipReceived();
        challenger.SendRpc(BuildDuelChallengeRpc(target));
        await challenger.WaitForRpcAsync($"54 {Le(target)}");
        return new { challenger = challenger.Handle, target = targetHandle, positionedAt = new { x = nearX, y = nearY, z = nearZ } };
    }

    public static async Task<object> HelperDuelMoveAsync(HeadlessPlayer actor, float x, float y, float z, string label)
    {
        actor.World.SendViewList(BuildPositionUpdate(x, y, z));
        await Task.Delay(TimeSpan.FromMilliseconds(350));
        return new { actor = actor.Handle, step = label, x, y, z };
    }

    private static byte[] BuildPositionUpdate(float x, float y, float z)
    {
        var bytes = new List<byte>(WireFormat.FromHex("02 00 01 08"));
        bytes.AddRange(BitConverter.GetBytes(x));
        bytes.AddRange(BitConverter.GetBytes(y));
        bytes.AddRange(BitConverter.GetBytes(z));
        bytes.AddRange(new byte[] { 0, 0 });
        return bytes.ToArray();
    }

    private static byte[] BuildDuelResponseRpc(uint challengerHandle, bool accepts, byte reason = 0) =>
        new byte[] { 0x52 }
            .Concat(BitConverter.GetBytes(challengerHandle))
            .Append((byte)(accepts ? 1 : 0))
            .Append(reason)
            .ToArray();

    public static async Task ProveDuelChallengeParityAsync(HeadlessPlayer csr, HeadlessPlayer friend, float nearX = 17120, float farX = 17000, float y = 495, float nearZ = 2300, float farZ = 6400)
    {
        ViewCreation friendView = await csr.WaitForViewNamedAsync(friend.Handle);
        ViewCreation csrView = await friend.WaitForViewNamedAsync(csr.Handle);
        uint friendForCsr = (uint)friendView.ViewId | ((uint)friendView.SpawnId << 16);
        uint csrForFriend = (uint)csrView.ViewId | ((uint)csrView.SpawnId << 16);

        // 1. Friend challenges CSR, then moves 41 m south (still within 50 m view radius, > 30 m ChallengeMetres).
        //    Mismatched handle in 52 is ignored/refused without consuming the real pending challenge;
        //    accepting with the real handle is refused with 53 02 00 (FailTooFar) and NO 55 DuelBegin.
        csr.SkipReceived();
        await HelperDuelChallengeAndMoveFarAsync(friend, csr.Handle, farX, y, farZ);
        await csr.WaitForRpcAsync($"51 {Le(friendForCsr)}");

        int csrBeginBefore = csr.Received("55").Count;
        csr.SendRpc(BuildDuelResponseRpc(friendForCsr + 1, accepts: true));
        await csr.WaitForRpcAsync("53 01 00");

        csr.SkipReceived();
        friend.SkipReceived();
        csr.SendRpc(BuildDuelResponseRpc(friendForCsr, accepts: true));
        await csr.WaitForRpcAsync("53 02 00");
        await friend.WaitForRpcAsync("53 02 00");
        Check.Equal(csrBeginBefore, csr.Received("55").Count, "Out-of-range accept must not emit 55 DuelBegin");

        // 2. Friend returns to 1.2 m away, CSR sits (/sit -> 34 0a), Friend challenges again, CSR accepts:
        //    duel start automatically clears CSR's sit stance (stance 00) and starts the duel (55 + paired DuelIDs).
        await HelperDuelMoveAsync(friend, nearX, y, nearZ, "return-near");
        csr.SkipReceived();
        csr.SendRpc("34 0a");
        await csr.WaitForViewUpdateAsync(2, "03 28 ?? 40 0a", TimeSpan.FromSeconds(10));

        csr.SkipReceived();
        friend.SkipReceived();
        await HelperDuelReturnAndChallengeAsync(friend, csr.Handle, nearX, y, nearZ);
        await csr.WaitForRpcAsync($"51 {Le(friendForCsr)}");

        csr.SendRpc(BuildDuelResponseRpc(friendForCsr, accepts: true));
        await csr.WaitForRpcAsync($"55 {Le(friendForCsr)}");
        await friend.WaitForRpcAsync($"55 {Le(csrForFriend)}");
        await csr.WaitForViewUpdateAsync(2, "03 28 ?? 40 00", TimeSpan.FromSeconds(10));

        // 3. CSR surrenders cleanly with /duel stop (50 00 00 00 00) -> 56 02 and DuelID cleared to 0.
        csr.SkipReceived();
        friend.SkipReceived();
        csr.SendRpc("50 00 00 00 00");
        await csr.WaitForRpcAsync($"56 02 00 {Le(friendForCsr)}");
        await friend.WaitForRpcAsync($"56 02 01 {Le(csrForFriend)}");
        await csr.WaitForViewUpdateAsync(2, OwnDuelIdZero);
        Check.Equal(0, csr.World.Problems.Count + friend.World.Problems.Count, "No protocol problems in duel challenge parity");
    }

    private static async Task DuelChallengeParity(ScenarioContext context)
    {
        var csr = await context.AddPlayerAsync(new CharacterSeed("DuelParityCsr") { X = 17000, Z = 2300 });
        var friend = await context.AddPlayerAsync(new CharacterSeed("QAFriend") { X = 17120, Z = 2300 });
        await csr.EnterWorldAsync();
        await friend.EnterWorldAsync();
        await ProveDuelChallengeParityAsync(csr, friend);
    }
}
