using hds;

namespace hds.Tests;

public class ExperienceCapTests
{
    [Theory]
    [InlineData(0L, 500u, 500L, 500u)]
    [InlineData(2147483000L, 1000u, 2147483647L, 647u)]
    [InlineData(2147483647L, 19200u, 2147483647L, 0u)]
    [InlineData(296082500L, 19200u, 296101700L, 19200u)]
    public void TotalStopsAtTheSignedColumn(long current, uint amount, long total, uint credited)
    {
        Assert.Equal(total, PlayerRewards.CappedTotal(current, amount, out uint actual));
        Assert.Equal(credited, actual);
    }

    [Fact]
    public void LegacyTotalAboveTheCapIsKeptAndEarnsNothing()
    {
        Assert.Equal(3000000000L, PlayerRewards.CappedTotal(3000000000L, 10u, out uint credited));
        Assert.Equal(0u, credited);
    }
}
