using System.Buffers.Binary;
using hds;

namespace HeadlessClient;

public static partial class Scenarios
{
    public const int JumpLifeOwnerX = 17000;
    public const int JumpLifeFriendX = 17120;
    public const int JumpLifeY = 495;
    public const int JumpLifeZ = 2300;
    public const int JumpLifeFarZ = 6400; // 41 m south of Z=2300 (beyond 30 m trade distance)

    private static byte[] BuildJumpStartRpc(double x, double y, double z, float peak = 197f, byte isHyperJump = 1, uint sample = 1)
    {
        var b = new byte[41];
        b[0] = 0x80;
        b[1] = 0xc2;
        BitConverter.GetBytes(x).CopyTo(b, 2);
        BitConverter.GetBytes(y).CopyTo(b, 10);
        BitConverter.GetBytes(z).CopyTo(b, 18);
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(26), 0xffff);
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(28), 0xfffe);
        BinaryPrimitives.WriteUInt16LittleEndian(b.AsSpan(30), 0xfffd);
        BitConverter.GetBytes(peak).CopyTo(b, 32);
        b[36] = isHyperJump;
        BinaryPrimitives.WriteUInt32LittleEndian(b.AsSpan(37), sample);
        return b;
    }

    public static async Task<object> HelperVerifyJumpAbortedTradeAsync(HeadlessPlayer partner)
    {
        await partner.WaitForTextAsync("Trade cancelled: you are too far apart.");
        await partner.WaitForRpcAsync("81 87 23 00 00 0e");
        return new { partner = partner.Handle, tradeAbortedByJump = true };
    }

    public static async Task ProveJumpLifecycleParityAsync(HeadlessPlayer owner, HeadlessPlayer partner)
    {
        // 1. Jumping while in emergency jackout cancels jackout cleanly (AbandonedState=0 + 2e 07 0x2e000025).
        owner.SkipReceived();
        owner.SendRpc("80 fc 02");
        await owner.WaitForRpcAsync(JackoutStartRpcPattern);

        owner.SkipReceived();
        owner.SendRpc(BuildJumpStartRpc(JumpLifeOwnerX + 80, JumpLifeY, JumpLifeZ, peak: 120f, isHyperJump: 0, sample: 11));
        await owner.WaitForViewUpdateAsync(2, JackoutCancelOwnViewPattern);
        await owner.WaitForRpcAsync(JackoutCancelRpcPattern);

        // Return to origin.
        owner.World.SendViewList(MovePacket(JumpLifeOwnerX, JumpLifeY, JumpLifeZ));
        await Task.Delay(200);

        // 2. Open Secure Trade, then Hyper-Jump 41 m south (beyond 30 m trade range) ->
        //    ProcessJump calls TradeHandler.OnPositionChanged and aborts trade on BOTH sides!
        owner.SkipReceived();
        await HelperOpenTradeAsync(partner, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");

        owner.SkipReceived();
        partner.SkipReceived();
        owner.SendRpc(BuildJumpStartRpc(JumpLifeOwnerX, JumpLifeY, JumpLifeFarZ, peak: 197f, isHyperJump: 1, sample: 22));
        await owner.WaitForRpcAsync("80 c3 16 00 00 00");
        await owner.WaitForTextAsync("Trade cancelled: you are too far apart.");
        await owner.WaitForRpcAsync("81 87 23 00 00 0e");
        await HelperVerifyJumpAbortedTradeAsync(partner);

        // 3. Control: return within range -> Secure Trade opens cleanly again and cancels cleanly.
        owner.World.SendViewList(MovePacket(JumpLifeOwnerX, JumpLifeY, JumpLifeZ));
        await Task.Delay(250);
        owner.SkipReceived();
        await HelperOpenTradeAsync(partner, owner.Handle, 50u);
        await owner.WaitForRpcAsync("81 84");
        owner.SkipReceived();
        await HelperCancelTradeAsync(partner);
        await owner.WaitForRpcAsync("81 87");

        Check.Equal(0, owner.World.Problems.Count + partner.World.Problems.Count, "No protocol problems in jump lifecycle parity");
    }

    private static async Task JumpLifecycleParity(ScenarioContext context)
    {
        var owner = await context.AddPlayerAsync(new CharacterSeed("JumpLifeOwner")
        {
            Level = 10,
            Experience = (int)PlayerProgression.ExperienceForLevel(10),
            X = JumpLifeOwnerX,
            Y = JumpLifeY,
            Z = JumpLifeZ,
            Info = 500,
            InnerStrength = 100,
            MaxInnerStrength = 100,
            OwnedLoadedAbilities = new (ushort, ushort)[] { (2, 10), (184, 1), (11, 10) }
        });
        var partner = await context.AddPlayerAsync(new CharacterSeed("QAFriend")
        {
            X = JumpLifeFriendX,
            Y = JumpLifeY,
            Z = JumpLifeZ,
            Info = 500
        });
        await partner.EnterWorldAsync();
        await owner.EnterWorldAsync();
        await ProveJumpLifecycleParityAsync(owner, partner);
    }
}
