using hds;
namespace hds.Tests;

/// <summary>Generated Machines hostiles wear looks retail used for machine programs in the cities. The ZeroOne robot
/// 8f080058 is only ever spawned in district 15 (medium02) in retail data, and the stock client draws nothing for it on
/// a Slums mission floor (native, 101213 phase 2: "Not a valid target.").</summary>
public class MissionEnemyLookTests
{
    static string Repo()
    {
        string? dir = AppContext.BaseDirectory;
        while (dir != null && !File.Exists(Path.Combine(dir, "hds.sln"))) dir = Path.GetDirectoryName(dir);
        return dir ?? throw new DirectoryNotFoundException("repository root");
    }

    [Fact]
    public void MachinesWearRetailCityMachineProgramLooks()
    {
        var looks = MissionStaging.EnemyLooks("Machines");
        Assert.Equal(new[] { "6801004e", "3600004e" }, looks);
        Assert.DoesNotContain("8f080058", looks);
        // Every look is one retail spawned in a city district (1 Slums, 2 Downtown, 3 International).
        var city = File.ReadLines(Path.Combine(Repo(), "data", "mob_parsed.csv"))
            .Select(line => line.Split(';')).Where(f => f.Length > 6 && f[0] is "1" or "2" or "3")
            .Select(f => f[6].ToLowerInvariant()).ToHashSet();
        Assert.All(looks, look => Assert.Contains(look, city));
        Assert.Contains("Accelerated Machine", File.ReadLines(Path.Combine(Repo(), "data", "mob_parsed.csv"))
            .Where(l => l.Contains(";6801004e;", StringComparison.OrdinalIgnoreCase)).Select(l => l.Split(';')[2]));
    }

    [Fact]
    public void TheRobotLookIsRetailsDistrict15Only()
    {
        var robot = File.ReadLines(Path.Combine(Repo(), "data", "mob_parsed.csv")).Select(l => l.Split(';'))
            .Where(f => f.Length > 6 && f[6].Equals("8f080058", StringComparison.OrdinalIgnoreCase)).ToArray();
        Assert.NotEmpty(robot);
        Assert.All(robot, f => Assert.Equal("15", f[0]));
    }
}
