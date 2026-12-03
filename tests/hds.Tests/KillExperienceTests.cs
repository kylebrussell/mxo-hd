using hds;

namespace hds.Tests;

public class KillExperienceTests
{
    /// <summary>Every kill reward (80 e6 .. 01) in the captures, as the player level and the NPC's level relative to it.</summary>
    [Theory]
    [InlineData(2, -1, KillExperience.WeaklingMultiplier, 335u)] // luizoe Cpy_of_recursion, eight times
    [InlineData(2, 0, KillExperience.WeaklingMultiplier, 391u)]  // Recursion, Unknown, Recursion_Char, crashover2k
    [InlineData(2, 1, KillExperience.WeaklingMultiplier, 458u)]  // Recursion
    [InlineData(2, 2, KillExperience.WeaklingMultiplier, 536u)]  // Recursion
    [InlineData(3, 0, KillExperience.WeaklingMultiplier, 783u)]  // Unknown, Recursion_Char
    [InlineData(3, 1, KillExperience.WeaklingMultiplier, 917u)]  // Recursion_Char
    [InlineData(4, 2, KillExperience.WeaklingMultiplier, 1609u)] // Recursion
    [InlineData(2, -1, KillExperience.ToughMultiplier, 675u)]    // Cpy_of_recursion
    [InlineData(2, 1, KillExperience.ToughMultiplier, 923u)]     // Unknown
    [InlineData(3, 1, KillExperience.ToughMultiplier, 1847u)]    // Recursion, Unknown
    public void RetailKillRewardsFitTheScriptsFormula(int playerLevel, int levelsAbove, int multiplier, uint expected)
    {
        Assert.Equal(expected, KillExperience.ForKill(playerLevel + levelsAbove, playerLevel, multiplier));
    }

    [Fact]
    public void LevelOneCountsAsLevelTwo()
    {
        Assert.Equal(KillExperience.ForKill(2, 2), KillExperience.ForKill(1, 1));
    }

    [Fact]
    public void LowerNpcsGiveLessAndShareScales()
    {
        Assert.True(KillExperience.ForKill(40, 50) < KillExperience.ForKill(50, 50));
        Assert.InRange(KillExperience.ForKill(50, 50, damageShare: 0.5), KillExperience.ForKill(50, 50) / 2 - 1, KillExperience.ForKill(50, 50) / 2 + 1);
    }

    [Fact]
    public void PocketChangeIsFiveTimesTheLevelTimesAHundredSidedRoll()
    {
        var rng = new Random(4);
        bool sawZero = false, sawTop = false;
        for (int i = 0; i < 5000; i++)
        {
            uint info = KillExperience.PocketChange(rng, 52);
            Assert.Equal(0u, info % 260); // retail's Corrupted: 780, 1040, ... 24,700
            Assert.InRange(info, 0u, 260u * 99);
            sawZero |= info == 0;
            sawTop |= info == 260u * 99;
        }
        Assert.True(sawZero && sawTop);
        Assert.Equal(0u, KillExperience.PocketChange(rng, 0));
    }

    [Theory]
    [InlineData(1, 1.0)]
    [InlineData(2, 1.2)]
    [InlineData(6, 2.1)]
    [InlineData(7, 1.0)]
    public void GroupBonusIsRetailsTable(int players, double bonus)
    {
        Assert.Equal(bonus, KillExperience.GroupBonus(players));
    }
    [Fact]
    public void LevelCapIsOffInDevAndTwoInProduction()
    {
        Assert.Equal(0, KillExperience.ParseLevelCap(null, production: false));
        Assert.Equal(KillExperience.ProductionLevelCap, KillExperience.ParseLevelCap(null, production: true));
        Assert.Equal(2, KillExperience.ParseLevelCap(" ", production: true));
        Assert.Equal(0, KillExperience.ParseLevelCap("off", production: true));
        Assert.Equal(0, KillExperience.ParseLevelCap("0", production: true));
        Assert.Equal(3, KillExperience.ParseLevelCap("3", production: false));
        Assert.Equal(KillExperience.ProductionLevelCap, KillExperience.ParseLevelCap("-1", production: true));
        Assert.Equal(0, KillExperience.ParseLevelCap("lots", production: false));
    }

    [Fact]
    public void ALevel79BossNoLongerTakesLevelTenToFifty()
    {
        uint raw = KillExperience.ForKill(79, 10, KillExperience.BossMultiplier);
        Assert.Equal(358_722_675u, raw); // 135 x 3^10 x 45, PR1688
        Assert.Equal(PlayerProgression.MaxLevel, PlayerProgression.LevelForExperience(10, PlayerProgression.ExperienceForLevel(10) + raw));

        long start = PlayerProgression.ExperienceForLevel(10) + 1234;
        uint held = KillExperience.Bounded(raw, 10, start, 2);
        Assert.Equal((uint)(PlayerProgression.ExperienceForLevel(12) - start), held);
        Assert.Equal(12, PlayerProgression.LevelForExperience(10, start + held));
        Assert.Equal(raw, KillExperience.Bounded(raw, 10, start, 0)); // off: retail's formula untouched
    }

    [Fact]
    public void OrdinaryKillsAreNeverHeldBack()
    {
        // Every level from 2 (the tutorial's level 1 kills pay nothing) below the cap, at the very start of the level (the
        // least room), NPCs from 10 below to 15 above.
        for (int level = 2; level < PlayerProgression.MaxLevel; level++)
        {
            long experience = PlayerProgression.ExperienceForLevel(level);
            for (int npc = Math.Max(1, level - 10); npc <= level + 15; npc++)
            foreach (int rank in new[] { KillExperience.WeaklingMultiplier, KillExperience.ToughMultiplier, KillExperience.BossMultiplier })
            {
                uint raw = KillExperience.ForKill(npc, level, rank);
                Assert.Equal(raw, KillExperience.Bounded(raw, level, experience, KillExperience.ProductionLevelCap));
            }
        }
    }

    [Fact]
    public void TheCapStopsAtTheLevelCapAndLeavesLevelFiftyAlone()
    {
        long at48 = PlayerProgression.ExperienceForLevel(48);
        Assert.Equal((uint)(PlayerProgression.ExperienceForLevel(50) - at48), KillExperience.Bounded(uint.MaxValue, 48, at48, 5));
        uint atFifty = KillExperience.ForKill(79, 50, KillExperience.BossMultiplier);
        Assert.Equal(atFifty, KillExperience.Bounded(atFifty, 50, PlayerProgression.ExperienceForLevel(50), 2));
    }
}
