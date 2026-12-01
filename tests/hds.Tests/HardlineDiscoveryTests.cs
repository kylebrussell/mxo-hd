using hds;

namespace hds.Tests;

public class HardlineDiscoveryTests
{
    // Retail's captured reason 0x1b gains (docs/PROGRESSION-PARITY.md 1.5)
    [Theory]
    [InlineData(1, 129, 2, 1567u)] // luizoe Unknown 17:30:04
    [InlineData(1, 49, 2, 2432u)]  // luizoe Unknown 17:33:20, crashover2k 020
    [InlineData(1, 146, 2, 2432u)] // luizoe Recursion 19:48:08
    [InlineData(1, 152, 3, 4358u)] // luizoe Unknown 17:38:41
    public void MatchesEveryCapturedLevelTwoAndThreeDiscovery(byte construct, ushort hardline, int level, uint expected)
    {
        Assert.Equal(expected, HardlineDiscovery.Experience(level, HardlineDiscovery.TaskLevel(construct, hardline)));
    }

    [Fact]
    public void LevelFourAchanIsTheKnownMiss()
    {
        // Retail paid 6,000 (luizoe Recursion 19:54:50); no whole task level gives it.
        Assert.Equal(5857u, HardlineDiscovery.Experience(4, HardlineDiscovery.TaskLevel(1, 128)));
    }

    [Fact]
    public void ResolvesTheInternalMapToItsConstruct()
    {
        Assert.Equal(4358u, HardlineDiscovery.For(1, 152, 3));
        Assert.Equal(0u, HardlineDiscovery.For(999, 1, 3));
    }

    [Fact]
    public void FallsWithLevelAndStaysPositive()
    {
        uint previous = uint.MaxValue;
        for (int level = 2; level <= 50; level++)
        {
            uint experience = HardlineDiscovery.Experience(level, HardlineDiscovery.DefaultTaskLevel);
            Assert.True(experience > 0);
            if (level > 20) Assert.True(experience <= previous);
            previous = experience;
        }
    }
}
