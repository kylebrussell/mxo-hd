using System.Xml.Linq;
using HeadlessClient;
namespace hds.Tests;

public class MissionSweepBudgetTests
{
    private static XElement Mission(int phases, string extra = "") =>
        XElement.Parse("<mission id=\"1\">" + string.Concat(Enumerable.Repeat("<phase/>", phases)) + extra + "</mission>");

    [Theory]
    [InlineData(1, 240)]
    [InlineData(4, 240)]
    [InlineData(5, 300)]
    [InlineData(6, 360)]
    public void FourPhasesKeepTheOldBudgetAndLongerMissionsGetAMinuteEach(int phases, int seconds) =>
        Assert.Equal(TimeSpan.FromSeconds(seconds), Scenarios.SweepBudget(Mission(phases)));

    [Fact]
    public void HoldOutsAndTheLongestArrivalStillAdd()
    {
        var mission = Mission(5, "<phase><objective type=\"Survive\" seconds=\"30\"/><objective type=\"Survive\" seconds=\"15\"/>" +
            "<npc spawnDelay=\"20\"/><wave spawnDelay=\"44\"/></phase>");
        Assert.Equal(TimeSpan.FromSeconds(6 * 60 + 45 + 44), Scenarios.SweepBudget(mission));
    }

    [Fact]
    public void TheCatalogBudgetsMatchTheirPhaseCounts()
    {
        string root = AppContext.BaseDirectory;
        while (!File.Exists(Path.Combine(root, "hds.sln"))) root = Path.GetDirectoryName(root)!;
        foreach (string file in Directory.GetFiles(Path.Combine(root, "data", "missions"), "*.xml"))
        {
            var mission = XElement.Load(file);
            int phases = mission.Elements("phase").Count();
            Assert.True(Scenarios.SweepBudget(mission) >= TimeSpan.FromSeconds(Math.Max(4, phases) * 60), file);
        }
    }
}
