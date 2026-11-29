using System;
using hds;
using Xunit;

namespace hds.Tests;

public class GroupOnlineStatusTests
{
    [Fact]
    public void GroupMemberOnline_MatchesClientDllSevenByteLayout()
    {
        // client.dll ctor 0x621368dc / handler 0x621c09f0:
        // [0]=0x76, [1]=GroupType (1=Faction, 2=Crew), [2..5]=MemberID (u32 LE), [6]=Online (0|1)
        byte[] crewOnline = SocialPackets.GroupMemberOnline(SocialPackets.GroupCrew, 0x00001234, online: true);
        Assert.Equal(new byte[] { 0x76, 0x02, 0x34, 0x12, 0x00, 0x00, 0x01 }, crewOnline);

        byte[] crewOffline = SocialPackets.GroupMemberOnline(SocialPackets.GroupCrew, 0x00001234, online: false);
        Assert.Equal(new byte[] { 0x76, 0x02, 0x34, 0x12, 0x00, 0x00, 0x00 }, crewOffline);

        byte[] factionOnline = SocialPackets.GroupMemberOnline(SocialPackets.GroupFaction, 9262, online: true);
        Assert.Equal(new byte[] { 0x76, 0x01, 0x2e, 0x24, 0x00, 0x00, 0x01 }, factionOnline);

        byte[] factionOffline = SocialPackets.GroupMemberOnline(SocialPackets.GroupFaction, 9262, online: false);
        Assert.Equal(new byte[] { 0x76, 0x01, 0x2e, 0x24, 0x00, 0x00, 0x00 }, factionOffline);
    }
}
