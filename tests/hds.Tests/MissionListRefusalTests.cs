using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using hds;
using hds.world.Structures;

namespace hds.Tests;

[Collection("MissionTeamRestore")]
public class MissionListRefusalTests
{
    private static WorldClient Client(uint id, string name, uint district = 1)
    {
        var c = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        c.playerData = new ClientData();
        c.playerData.setCharID(id);
        c.playerData.setDistrictId(district);
        c.playerData.setOnWorld(true);
        c.playerInstance = new PlayerCharacter();
        c.messageQueue = new MessageQueue();
        byte[] bytes = new byte[32];
        Encoding.ASCII.GetBytes(name).CopyTo(bytes, 0);
        c.playerInstance.CharacterName.setValue(bytes);
        c.LivenessClock = () => 1;
        c.Alive = true;
        typeof(WorldClient).GetField("lastFlushTick", BindingFlags.NonPublic | BindingFlags.Instance)!.SetValue(c, long.MaxValue);
        return c;
    }

    [Fact]
    public void BuildListRefusalMatchesClientDll24ByteLayout()
    {
        MissionContact tyndall = MissionContacts.ForOrg(MissionContacts.Zion);
        byte[] busy = MissionListRefusals.BuildListRefusal(MissionListRefusals.Busy, 5, tyndall);

        Assert.Equal(24, busy.Length);
        Assert.Equal(0x80, busy[0]);
        Assert.Equal(0x95, busy[1]);
        Assert.Equal(MissionListRefusals.Busy, BitConverter.ToUInt32(busy, 2));
        Assert.Equal((ushort)5, BitConverter.ToUInt16(busy, 6));
        Assert.Equal((ushort)0, BitConverter.ToUInt16(busy, 8));
        Assert.Equal((byte)0, busy[10]); // org contact previewType
        Assert.Equal(tyndall.org, busy[11]);
        Assert.Equal(tyndall.id, BitConverter.ToUInt32(busy, 12));
        Assert.Equal(tyndall.nameId, BitConverter.ToUInt32(busy, 16));
        Assert.Equal(tyndall.face, BitConverter.ToUInt32(busy, 20));

        // Neighbourhood contact uses previewType=1, org=0, txn=0.
        MissionContact newsie = MissionContacts.ById(47)!;
        byte[] hood = MissionListRefusals.BuildListRefusal(MissionListRefusals.NoWorkRightNow, 0, newsie);
        Assert.Equal(24, hood.Length);
        Assert.Equal(MissionListRefusals.NoWorkRightNow, BitConverter.ToUInt32(hood, 2));
        Assert.Equal((ushort)0, BitConverter.ToUInt16(hood, 6));
        Assert.Equal((byte)1, hood[10]);
        Assert.Equal((byte)0, hood[11]);
        Assert.Equal(47u, BitConverter.ToUInt32(hood, 12));
    }

    [Fact]
    public void BuildAcceptFailedMatches809cNonZeroStatusLayout()
    {
        byte[] failed = MissionListRefusals.BuildAcceptFailed(MissionListRefusals.AcceptFailedStatus, 7);
        Assert.Equal(51, failed.Length);
        Assert.Equal(0x80, failed[0]);
        Assert.Equal(0x9c, failed[1]);
        Assert.Equal(MissionListRefusals.AcceptFailedStatus, BitConverter.ToUInt32(failed, 2));
        Assert.Equal((ushort)7, BitConverter.ToUInt16(failed, 6));
        Assert.Equal((ushort)0x2b, BitConverter.ToUInt16(failed, 8));
    }

    [Fact]
    public void CheckBeforeListEnforcesStockPriorityOrder()
    {
        var previousClients = WorldServer.Clients;
        WorldClient leader = Client(92001, "RefusalUnitLeader");
        WorldClient member = Client(92002, "RefusalUnitMember");
        WorldClient solo = Client(92003, "RefusalUnitSolo");
        LiveTeam team = SocialGroups.Instance.CreateTeam(92001, "RefusalUnitLeader");
        SocialGroups.Instance.AddTeamMember(team.Id, 92002, "RefusalUnitMember");
        DateTime now = new DateTime(2026, 12, 1, 12, 0, 0, DateTimeKind.Utc);
        try
        {
            WorldServer.Clients = new Dictionary<string, WorldClient>
            {
                ["leader"] = leader,
                ["member"] = member,
                ["solo"] = solo
            };
            MissionTeamHud.ResetForTests();

            // Idle leader and idle solo are allowed.
            Assert.Equal(0u, MissionListRefusals.CheckBeforeList(leader, now));
            Assert.Equal(0u, MissionListRefusals.CheckBeforeList(solo, now));

            // Non-leader teammate is refused with NotTeamLeader (0x0d000039).
            Assert.Equal(MissionListRefusals.NotTeamLeader, MissionListRefusals.CheckBeforeList(member, now));

            // Pending incoming team invite refuses with PendingTeamInvite (0x0d00003b); non-team or expired invites do not.
            Assert.True(SocialGroups.Instance.AddInvite(new PendingInvite
            {
                GroupType = SocialPackets.GroupCrew,
                InviterCharId = 92001,
                InviterHandle = "RefusalUnitLeader",
                InviteeHandle = "RefusalUnitSolo"
            }, now));
            Assert.Equal(0u, MissionListRefusals.CheckBeforeList(solo, now));
            SocialGroups.Instance.ClearInvitesFor("RefusalUnitSolo", 0);

            Assert.True(SocialGroups.Instance.AddInvite(new PendingInvite
            {
                GroupType = SocialPackets.GroupTeam,
                InviterCharId = 92001,
                InviterHandle = "RefusalUnitLeader",
                InviteeHandle = "RefusalUnitSolo"
            }, now));
            Assert.Equal(MissionListRefusals.PendingTeamInvite, MissionListRefusals.CheckBeforeList(solo, now));
            Assert.Equal(0u, MissionListRefusals.CheckBeforeList(solo, now + SocialGroups.InviteLifetime));

            // Dueling refuses self AND leader when a teammate is dueling.
            member.playerData.duelId = 42;
            Assert.Equal(MissionListRefusals.Dueling, MissionListRefusals.CheckBeforeList(leader, now));
            Assert.Equal(MissionListRefusals.Dueling, MissionListRefusals.CheckBeforeList(member, now));
            member.playerData.duelId = 0;

            // Busy (0x0d000034) MUST take priority over Dueling/NotTeamLeader/PendingTeamInvite
            // because client.dll 0x62211e79 only bypasses its active-mission state gate for 0x0d000034.
            solo.playerData.duelId = 44;
            solo.playerData.activeMission = new Mission { id = 1, title = "Active", district = 1 };
            Assert.Equal(MissionListRefusals.Busy, MissionListRefusals.CheckBeforeList(solo, now));
            solo.playerData.activeMission = null;
            Assert.Equal(MissionListRefusals.Dueling, MissionListRefusals.CheckBeforeList(solo, now));
            solo.playerData.duelId = 0;

            // Non-leader viewing the leader's mission via Team HUD gets Busy (0x0d000034) too.
            Mission leaderMission = new Mission { id = 999, title = "Leader", district = 1 };
            leaderMission.phases.Add(new MissionPhase());
            leader.playerData.activeMission = leaderMission;
            leader.playerData.missionProgress = new MissionProgress(leaderMission);
            MissionTeamHud.Refresh(member);
            Assert.NotNull(MissionTeamHud.For(92002));
            Assert.Equal(MissionListRefusals.Busy, MissionListRefusals.CheckBeforeList(member, now));
        }
        finally
        {
            SocialGroups.Instance.ClearInvitesFor("RefusalUnitSolo", 92001);
            SocialGroups.Instance.RemoveTeamMember(team.Id, 92002);
            SocialGroups.Instance.RemoveTeamMember(team.Id, 92001);
            MissionTeamHud.ResetForTests();
            WorldServer.Clients = previousClients;
        }
    }

    [Fact]
    public void CheckBeforeAcceptRejectsWrongDistrict()
    {
        WorldClient dtPlayer = Client(92010, "DowntownSolo", district: 2);
        Mission slumsMission = new Mission { id = 1201, title = "Welcome to the Matrix", district = 1 };
        Mission dtMission = new Mission { id = 9001, title = "Downtown Job", district = 2 };

        Assert.Equal(MissionListRefusals.NoMissionsInDistrict, MissionListRefusals.CheckBeforeAccept(dtPlayer, slumsMission));
        Assert.Equal(0u, MissionListRefusals.CheckBeforeAccept(dtPlayer, dtMission));
    }
}
