using System.Collections.Generic;
using hds;
using hds.world.Structures;
using Xunit;

namespace hds.Tests;

public class CrewInviteAuthorityTests
{
    [Fact]
    public void CanInviteToCrew_AllowsCaptainAndFirstMateAndRejectsPlainMemberOrMissingCrew()
    {
        var crew = new Crew { crewId = 42, crewName = "TestCrew", characterMasterName = "CaptainA", org = 1 };
        var members = new List<CrewMember>
        {
            new CrewMember { charId = 10, handle = "CaptainA", isCaptain = true, isFirstMate = false },
            new CrewMember { charId = 11, handle = "FirstMateB", isCaptain = false, isFirstMate = true },
            new CrewMember { charId = 12, handle = "MemberC", isCaptain = false, isFirstMate = false }
        };

        Assert.False(SocialHandler.CanInviteToCrew(10, "CaptainA", null, members));
        Assert.True(SocialHandler.CanInviteToCrew(10, "CaptainA", crew, members));
        Assert.True(SocialHandler.CanInviteToCrew(10, "captaina", crew, null));
        Assert.True(SocialHandler.CanInviteToCrew(11, "FirstMateB", crew, members));
        Assert.False(SocialHandler.CanInviteToCrew(12, "MemberC", crew, members));
        Assert.False(SocialHandler.CanInviteToCrew(99, "OutsiderD", crew, members));
    }

    [Fact]
    public void NormalizeCrewOrg_PreservesValidOrganizationsAndFallsBackCleanly()
    {
        Assert.Equal((byte)1, SocialHandler.NormalizeCrewOrg(1, 2));
        Assert.Equal((byte)2, SocialHandler.NormalizeCrewOrg(2, 1));
        Assert.Equal((byte)3, SocialHandler.NormalizeCrewOrg(3, 1));
        Assert.Equal((byte)2, SocialHandler.NormalizeCrewOrg(0, 2));
        Assert.Equal((byte)3, SocialHandler.NormalizeCrewOrg(99, 3));
        Assert.Equal((byte)1, SocialHandler.NormalizeCrewOrg(0, 0));
    }
}
