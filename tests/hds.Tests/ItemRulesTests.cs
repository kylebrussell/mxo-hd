using hds;
namespace hds.Tests;

public class ItemRulesTests
{
    [Theory]
    [InlineData(45877u, true)]  // TrainingMissionTicket (ticket vendor 1263536001)
    [InlineData(42988u, true)]  // MissionArchiveTicketZion1_1_1
    [InlineData(7332u, false)]  // Code Bit 1
    [InlineData(2504u, false)]  // Wooden Stake
    public void SingletonFollowsTheGobFlag(uint goid, bool singleton) => Assert.Equal(singleton, ItemRules.IsSingleton(goid));

    [Fact]
    public void RefusalsAreTheClientsOwnStrings()
    {
        // stringtable_client 0x80000088, 0x80000087, 0x80000089.
        Assert.Equal("You already have one of that Singleton item.", ItemRules.AlreadyHaveSingleton);
        Assert.Equal("Your trade partner already has a singleton that you are trading to them.", ItemRules.PartnerHasSingleton);
        Assert.Equal("Collector trade failed because it would give you a duplicate Singleton.", ItemRules.CollectorDuplicateSingleton);
    }
}
