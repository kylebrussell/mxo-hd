using System.Collections.Generic;
using hds;

namespace hds.Tests;

public class ProgressionQaTests
{
    [Theory]
    [InlineData(0, 1, 2, 499)]
    [InlineData(0, 1, 3, 4999)]
    [InlineData(500, 2, 3, 4499)]
    [InlineData(4900, 2, 3, 99)]
    public void NearLevelLeavesOneXpShort(long experience, int level, int target, uint expected)
    {
        Assert.True(ProgressionQa.TryNearLevel(experience, level, target, out uint gain, out string refusal));
        Assert.Null(refusal);
        Assert.Equal(expected, gain);
        Assert.Equal(target - 1, PlayerProgression.LevelForExperience(level, experience + gain));
        Assert.Equal(target, PlayerProgression.LevelForExperience(level, experience + gain + 1));
    }

    [Fact]
    public void NearLevelFiftyFitsTheWireAndColumn()
    {
        Assert.True(ProgressionQa.TryNearLevel(0, 1, 50, out uint gain, out _));
        Assert.Equal(PlayerProgression.ExperienceForLevel(50) - 1, gain);
        Assert.True(gain < int.MaxValue);
    }

    [Theory]
    [InlineData(4999, 2, 3)]
    [InlineData(5000, 3, 3)]
    [InlineData(0, 3, 3)]
    [InlineData(0, 1, 1)]
    [InlineData(0, 1, 51)]
    public void NearLevelNeverLowersOrOvershoots(long experience, int level, int target)
    {
        Assert.False(ProgressionQa.TryNearLevel(experience, level, target, out uint gain, out string refusal));
        Assert.Equal(0u, gain);
        Assert.NotNull(refusal);
    }

    [Fact]
    public void StatusNamesEveryStep()
    {
        var attributes = new Dictionary<byte, ushort> { [CharacterAttributes.Focus] = 9 };
        string line = ProgressionQa.Status(3, 5390, 800, attributes);
        Assert.Contains("Level 3, 5390 XP, next level 4 at 21000 (15610 to go)", line);
        Assert.Contains("Attribute points by level 2", line);
        Assert.Contains("Focus 9", line);
        Assert.Contains("Memory 27", line);
        Assert.Contains("Info 800", line);
        Assert.Contains("next level cap", ProgressionQa.Status(50, PlayerProgression.ExperienceForLevel(50), 0, attributes));
    }
}
