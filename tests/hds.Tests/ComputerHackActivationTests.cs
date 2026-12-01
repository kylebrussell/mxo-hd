using hds;
namespace hds.Tests;

public class ComputerHackActivationTests
{
    [Theory]
    // Server choice, no retail measurement: clamp(10 - skill x 0.75 / 10, 2, 20).
    [InlineData(0, 10.0)]
    [InlineData(8, 9.4)]      // Hacker rank 2 (643 = 4 x rank)
    [InlineData(76, 4.3)]     // Hacker rank 19
    [InlineData(200, 2.0)]    // rank 50 clamps to the stored minimum
    [InlineData(-5, 10.0)]
    public void DurationFollowsTheDeclaredServerChoice(int skill, double seconds)
        => Assert.Equal(seconds, ComputerHackActivation.Duration(skill), 6);

    [Fact]
    public void StartPacketFillsTheClientSettledEightyAcFields()
    {
        // 6217591f: Ability u32 +2, GameObjectId u32 +6, UsableIndex u32 +10, CastingTime f32 +14.
        byte[] packet = ComputerHackActivation.StartPacket(9.4f);
        Assert.Equal(18, packet.Length);
        Assert.Equal(new byte[] { 0x80, 0xac }, packet[..2]);
        Assert.Equal(52u, BitConverter.ToUInt32(packet, 2));
        Assert.Equal(0u, BitConverter.ToUInt32(packet, 6));
        Assert.Equal(4u, BitConverter.ToUInt32(packet, 10));
        Assert.Equal(9.4f, BitConverter.ToSingle(packet, 14));
    }

    [Fact]
    public void CancelUsesTheNativeEightyAdReasons()
    {
        Assert.Equal(new byte[] { 0x80, 0xad, 0x34, 0, 0, 0, 1 },
            AbilityCastInterrupts.CancelPacket(ComputerHackActivation.HackerAbility, ComputerHackActivation.CancelMovement));
        Assert.Equal(3, ComputerHackActivation.CancelCombat);
        Assert.Equal(4, ComputerHackActivation.CancelInteract);
    }

    [Fact]
    public void StoredComputerHackUsableConstantsAreInOnePlace()
    {
        Assert.Equal((10.0, 2.0, 20.0, 0.75), (ComputerHackActivation.BaseSeconds, ComputerHackActivation.MinSeconds,
            ComputerHackActivation.MaxSeconds, ComputerHackActivation.ModMult));
        Assert.Equal(643, ComputerHackActivation.ComputerHacking);
        Assert.Equal(4, ComputerHackActivation.HackUse);
    }
}
