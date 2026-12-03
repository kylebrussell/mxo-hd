using System.Collections.Generic;
using hds;

namespace hds.Tests;

public class KillSharesTests
{
    private static KillShares.Candidate C(uint id, int level, uint team = 0, bool inRange = true) =>
        new KillShares.Candidate { CharId = id, Level = level, TeamId = team, InRange = inRange };

    private static Dictionary<uint, KillShares.Candidate> All(params KillShares.Candidate[] candidates)
    {
        var all = new Dictionary<uint, KillShares.Candidate>();
        foreach (var c in candidates) all[c.CharId] = c;
        return all;
    }

    [Fact]
    public void SoloKillerGetsTheWholeCapturedReward()
    {
        var awards = KillShares.Plan(new Dictionary<uint, long> { [1] = 120 }, 1, 2, All(C(1, 2)));
        Assert.Equal(391u, awards[1]); // retail's level 2 equal-level kill
        Assert.Single(awards);
    }

    [Fact]
    public void UnattributedHealthStillPaysTheKiller()
    {
        var awards = KillShares.Plan(new Dictionary<uint, long>(), 1, 2, All(C(1, 2)));
        Assert.Equal(391u, awards[1]);
    }

    [Fact]
    public void StrangersSplitByDamage()
    {
        var awards = KillShares.Plan(new Dictionary<uint, long> { [1] = 90, [2] = 30 }, 1, 2, All(C(1, 2), C(2, 2)));
        Assert.Equal(KillExperience.ForKill(2, 2, KillExperience.WeaklingMultiplier, 0.75), awards[1]);
        Assert.Equal(KillExperience.ForKill(2, 2, KillExperience.WeaklingMultiplier, 0.25), awards[2]);
    }

    [Fact]
    public void TeamPoolsDamageAndSplitsTheGroupBonus()
    {
        // Two teammates, one did all the damage: the team's 1.2 is shared, 0.6 of the kill each.
        var awards = KillShares.Plan(new Dictionary<uint, long> { [1] = 120 }, 1, 2, All(C(1, 2, 7), C(2, 2, 7)));
        uint each = KillExperience.ForKill(2, 2, KillExperience.WeaklingMultiplier, 0.6);
        Assert.Equal(235u, each);
        Assert.Equal(each, awards[1]);
        Assert.Equal(each, awards[2]);
    }

    [Fact]
    public void EachTeammateUsesTheirOwnLevel()
    {
        var awards = KillShares.Plan(new Dictionary<uint, long> { [1] = 60, [2] = 60 }, 1, 5, All(C(1, 5, 7), C(2, 3, 7)));
        Assert.Equal(KillExperience.ForKill(5, 5, KillExperience.WeaklingMultiplier, 0.6), awards[1]);
        Assert.Equal(KillExperience.ForKill(5, 3, KillExperience.WeaklingMultiplier, 0.6), awards[2]);
    }

    [Fact]
    public void FullTeamOfSixGetsTwoPointOneShared()
    {
        var team = All(C(1, 10, 7), C(2, 10, 7), C(3, 10, 7), C(4, 10, 7), C(5, 10, 7), C(6, 10, 7));
        var awards = KillShares.Plan(new Dictionary<uint, long> { [1] = 100 }, 1, 10, team);
        Assert.Equal(6, awards.Count);
        Assert.All(awards.Values, a => Assert.Equal(KillExperience.ForKill(10, 10, KillExperience.WeaklingMultiplier, 2.1 / 6), a));
    }

    [Fact]
    public void OutOfRangeTeammateGetsNothingAndTheBonusFollowsRecipients()
    {
        var awards = KillShares.Plan(new Dictionary<uint, long> { [1] = 120 }, 1, 2, All(C(1, 2, 7), C(2, 2, 7, inRange: false)));
        Assert.Single(awards);
        Assert.Equal(391u, awards[1]);
    }

    [Fact]
    public void DamagingTeammateOutOfRangeStillShares()
    {
        var awards = KillShares.Plan(new Dictionary<uint, long> { [1] = 60, [2] = 60 }, 1, 2, All(C(1, 2, 7), C(2, 2, 7, inRange: false)));
        Assert.Equal(2, awards.Count);
    }

    [Fact]
    public void LoggedOffContributorForfeitsTheirShare()
    {
        var awards = KillShares.Plan(new Dictionary<uint, long> { [1] = 60, [9] = 60 }, 1, 2, All(C(1, 2)));
        Assert.Equal(KillExperience.ForKill(2, 2, KillExperience.WeaklingMultiplier, 0.5), awards[1]);
        Assert.False(awards.ContainsKey(9));
    }

    [Fact]
    public void TeamAndStrangerEachKeepTheirShare()
    {
        var awards = KillShares.Plan(new Dictionary<uint, long> { [1] = 60, [3] = 60 }, 1, 2, All(C(1, 2, 7), C(2, 2, 7), C(3, 2)));
        Assert.Equal(KillExperience.ForKill(2, 2, KillExperience.WeaklingMultiplier, 0.5 * 1.2 / 2), awards[1]);
        Assert.Equal(awards[1], awards[2]);
        Assert.Equal(KillExperience.ForKill(2, 2, KillExperience.WeaklingMultiplier, 0.5), awards[3]);
    }
    [Fact]
    public void ALowLevelTeammateOfABossKillerIsHeldToTwoLevels()
    {
        // A level 80-ish friend does all the damage to a level 79 boss; the level 10 teammate shares it.
        var friend = C(1, 50, team: 7);
        var lowbie = C(2, 10, team: 7);
        lowbie.Experience = PlayerProgression.ExperienceForLevel(10);
        friend.Experience = PlayerProgression.ExperienceForLevel(50);
        var damage = new Dictionary<uint, long> { [1] = 4050 };

        var retail = KillShares.Plan(damage, 1, 79, All(friend, lowbie), KillExperience.BossMultiplier);
        Assert.Equal(KillExperience.ForKill(79, 10, KillExperience.BossMultiplier, 0.6), retail[2]);
        var capped = KillShares.Plan(damage, 1, 79, All(friend, lowbie), KillExperience.BossMultiplier, levelCap: 2);
        Assert.Equal((uint)(PlayerProgression.ExperienceForLevel(12) - lowbie.Experience), capped[2]);
        Assert.Equal(retail[1], capped[1]); // the level 50 friend gains no level, so is not held back
    }

    [Fact]
    public void TheCapLeavesOrdinaryTeamKillsAlone()
    {
        var awards = KillShares.Plan(new Dictionary<uint, long> { [1] = 120 }, 1, 2, All(C(1, 2, team: 3), C(2, 2, team: 3)), levelCap: 2);
        Assert.Equal(KillExperience.ForKill(2, 2, KillExperience.WeaklingMultiplier, 0.6), awards[1]);
        Assert.Equal(KillExperience.ForKill(2, 2, KillExperience.WeaklingMultiplier, 0.6), awards[2]);
    }
}
