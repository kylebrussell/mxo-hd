using System.IO;
using System.Linq;
using hds;

namespace hds.Tests;

public class NpcRankTests
{
    [Theory]
    [InlineData((byte)3, 67)]
    [InlineData((byte)0, 67)] // unknown: ComputeExperience's default weakling
    [InlineData((byte)2, 135)]
    [InlineData((byte)1, 135)] // OURS: boss takes the tough multiplier, BossKillMultiplier is unrecovered
    public void RankPicksTheMultiplier(byte rank, int multiplier)
    {
        Assert.Equal(multiplier, KillExperience.RankMultiplier(rank));
    }

    [Theory]
    [InlineData(1, 2, (byte)2, 675u)]  // luizoe: tough, NPC level 1, player level 2
    [InlineData(4, 3, (byte)2, 1847u)] // captured: tough, NPC one level above a level 3 player
    [InlineData(1, 2, (byte)3, 335u)]  // Chopper Runner at level 2
    public void CapturedRewardsByRank(int npcLevel, int playerLevel, byte rank, uint expected)
    {
        Assert.Equal(expected, KillExperience.ForKill(npcLevel, playerLevel, KillExperience.RankMultiplier(rank)));
    }

    [Fact]
    public void SpawnDataCarriesTheCapturedRanks()
    {
        string dir = AppContext.BaseDirectory;
        while (!File.Exists(Path.Combine(dir, "data", "mob_parsed.csv"))) dir = Path.GetDirectoryName(dir)!;
        var rows = File.ReadLines(Path.Combine(dir, "data", "mob_parsed.csv")).Skip(1).Select(l => l.Split(';')).Where(r => r.Length > 17).ToList();
        Assert.All(rows.Where(r => r[2] == "Chopper Runner"), r => Assert.Equal("3", r[17]));
        Assert.All(rows.Where(r => r[2] == "Chopper Jumper"), r => Assert.Equal("2", r[17]));
        Assert.All(rows.Where(r => r[2] == "A.S.P. Major"), r => Assert.Equal("1", r[17]));
    }

    [Theory]
    [InlineData(new[] { "?progression", "kill" }, 7, 7, (byte)3, true)]
    [InlineData(new[] { "?progression", "kill", "1", "2" }, 7, 1, (byte)2, true)]
    [InlineData(new[] { "?progression", "kill", "1", "4" }, 7, 1, (byte)3, false)]
    [InlineData(new[] { "?progression", "kill", "0" }, 7, 0, (byte)3, false)]
    public void KillArguments(string[] words, int level, int npcLevel, byte rank, bool ok)
    {
        Assert.Equal(ok, ProgressionQa.TryKillArguments(words, level, out int parsedLevel, out byte parsedRank));
        if (ok)
        {
            Assert.Equal(npcLevel, parsedLevel);
            Assert.Equal(rank, parsedRank);
        }
    }
}
