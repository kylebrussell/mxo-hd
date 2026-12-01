using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using hds;
using hds.world.Structures;
using Xunit;

namespace hds.Tests;

public class TeamLifecycleParityTests
{
    private static WorldClient MakeClient(uint charId, string handle, uint teamId = 0, Mission? activeMission = null)
    {
        var client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        typeof(WorldClient).GetField("<TransportFence>k__BackingField", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, new WorldSendFence());
        typeof(WorldClient).GetField("lastFlushTick", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, long.MaxValue);
        typeof(WorldClient).GetField("lastUsedTime", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, TimeUtils.getUnixTimeUint32());
        typeof(WorldClient).GetField("flushLock", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, new object());
        client.playerData = new ClientData { activeMission = activeMission };
        client.playerData.setCharID(charId);
        client.playerData.setOnWorld(true);
        client.playerData.setUDPSessionEstablished(true);
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.CharacterName.setValue(handle);
        client.playerInstance.MissionTeamID.setValue(teamId);
        client.messageQueue = new MessageQueue();
        client.viewMan = new ViewManager();
        client.Alive = true;
        return client;
    }

    private static List<byte[]> QueuedRpcs(WorldClient client) =>
        client.messageQueue.RPCMessagesQueue.Cast<SequencedMessage>()
            .Select(m => m.content.AsSpan((m.content[0] & 0x80) != 0 ? 2 : 1).ToArray())
            .ToList();

    private static uint OwnTeamId(WorldClient client) =>
        NumericalUtils.ByteArrayToUint32(client.playerInstance.MissionTeamID.getValue(), 1);

    private static byte[] LeftPacket(uint charId) => SocialPackets.LeftGroup(SocialPackets.GroupTeam, charId);
    private static byte[] NewLeaderPacket(uint charId) => SocialPackets.NewLeader(SocialPackets.GroupTeam, charId);
    private static byte[] DisbandPacket() => SocialPackets.GroupDisbanded(SocialPackets.GroupTeam);

    [Fact]
    public void LeaderLeaveOnThreeMemberTeamBroadcastsLeftThenNewLeader()
    {
        var groups = new SocialGroups();
        LiveTeam team = groups.CreateTeam(101, "Alpha");
        groups.AddTeamMember(team.Id, 102, "Bravo");
        groups.AddTeamMember(team.Id, 103, "Charlie");

        var alpha = MakeClient(101, "Alpha", team.Id);
        var bravo = MakeClient(102, "Bravo", team.Id);
        var charlie = MakeClient(103, "Charlie", team.Id);
        var online = new Dictionary<uint, WorldClient> { [101] = alpha, [102] = bravo, [103] = charlie };

        List<uint> before = team.MemberIds();
        uint previousLeader = team.LeaderCharId;
        LiveTeam after = groups.RemoveTeamMember(team.Id, 101);

        SocialHandler.FinalizeTeamDeparture(
            groups, before, previousLeader, 101, after, alpha,
            departedRpc: DisbandPacket(), clearDepartedGroupId: true,
            id => online.TryGetValue(id, out var c) ? c : null);

        Assert.Same(team, groups.FindTeamOf(102));
        Assert.Same(team, groups.FindTeamOf(103));
        Assert.Null(groups.FindTeamOf(101));
        Assert.Equal(102u, team.LeaderCharId);
        Assert.Equal(0u, OwnTeamId(alpha));
        Assert.Equal(team.Id, OwnTeamId(bravo));
        Assert.Equal(team.Id, OwnTeamId(charlie));

        // Self-leaver gets 77 03 (no 72 03 <self>, avoiding client.dll 0x621c254c duplicate disband line);
        // survivors get 72 03 <oldLeader> then 75 03 <newLeader>.
        Assert.Equal(new[] { DisbandPacket() }, QueuedRpcs(alpha));
        Assert.Equal(new[] { LeftPacket(101), NewLeaderPacket(102) }, QueuedRpcs(bravo));
        Assert.Equal(new[] { LeftPacket(101), NewLeaderPacket(102) }, QueuedRpcs(charlie));
    }

    [Fact]
    public void NonLeaderLeaveOnThreeMemberTeamSendsOnlyLeftWithoutLeaderChangeOrDisband()
    {
        var groups = new SocialGroups();
        LiveTeam team = groups.CreateTeam(201, "Alpha");
        groups.AddTeamMember(team.Id, 202, "Bravo");
        groups.AddTeamMember(team.Id, 203, "Charlie");

        var alpha = MakeClient(201, "Alpha", team.Id);
        var bravo = MakeClient(202, "Bravo", team.Id);
        var charlie = MakeClient(203, "Charlie", team.Id);
        var online = new Dictionary<uint, WorldClient> { [201] = alpha, [202] = bravo, [203] = charlie };

        List<uint> before = team.MemberIds();
        uint previousLeader = team.LeaderCharId;
        LiveTeam after = groups.RemoveTeamMember(team.Id, 203);

        SocialHandler.FinalizeTeamDeparture(
            groups, before, previousLeader, 203, after, charlie,
            departedRpc: DisbandPacket(), clearDepartedGroupId: true,
            id => online.TryGetValue(id, out var c) ? c : null);

        Assert.Same(team, groups.FindTeamOf(201));
        Assert.Same(team, groups.FindTeamOf(202));
        Assert.Equal(201u, team.LeaderCharId);
        Assert.Equal(0u, OwnTeamId(charlie));

        Assert.Equal(new[] { LeftPacket(203) }, QueuedRpcs(alpha));
        Assert.Equal(new[] { LeftPacket(203) }, QueuedRpcs(bravo));
        Assert.Equal(new[] { DisbandPacket() }, QueuedRpcs(charlie));
    }

    [Theory]
    [InlineData(true)]  // leader leaves a 2-person team -> survivor gets 72 03 then 77 03 (no 75 03); leaver gets 77 03
    [InlineData(false)] // non-leader leaves/disconnects -> leader gets 72 03 then 77 03
    public void TwoMemberTeamAutoDisbandsOnLeaveWhenNoActiveMission(bool leaderLeaves)
    {
        var groups = new SocialGroups();
        LiveTeam team = groups.CreateTeam(301, "Alpha");
        groups.AddTeamMember(team.Id, 302, "Bravo");

        var alpha = MakeClient(301, "Alpha", team.Id);
        var bravo = MakeClient(302, "Bravo", team.Id);
        var online = new Dictionary<uint, WorldClient> { [301] = alpha, [302] = bravo };

        uint departedId = leaderLeaves ? 301u : 302u;
        WorldClient departed = leaderLeaves ? alpha : bravo;
        WorldClient survivor = leaderLeaves ? bravo : alpha;

        List<uint> before = team.MemberIds();
        uint previousLeader = team.LeaderCharId;
        LiveTeam after = groups.RemoveTeamMember(team.Id, departedId);

        SocialHandler.FinalizeTeamDeparture(
            groups, before, previousLeader, departedId, after, departed,
            departedRpc: leaderLeaves ? DisbandPacket() : null, clearDepartedGroupId: leaderLeaves,
            id => online.TryGetValue(id, out var c) ? c : null);

        Assert.Null(groups.FindTeamOf(301));
        Assert.Null(groups.FindTeamOf(302));
        Assert.Equal(0u, OwnTeamId(survivor));
        Assert.Equal(new[] { LeftPacket(departedId), DisbandPacket() }, QueuedRpcs(survivor));
        if (leaderLeaves)
        {
            Assert.Equal(0u, OwnTeamId(departed));
            Assert.Equal(new[] { DisbandPacket() }, QueuedRpcs(departed));
        }
        else
        {
            Assert.Empty(QueuedRpcs(departed));
        }
    }

    [Fact]
    public void TwoMemberTeamAutoDisbandsOnBootWhenNoActiveMission()
    {
        var groups = new SocialGroups();
        LiveTeam team = groups.CreateTeam(401, "Leader");
        groups.AddTeamMember(team.Id, 402, "Booted");

        var leader = MakeClient(401, "Leader", team.Id);
        var booted = MakeClient(402, "Booted", team.Id);
        var online = new Dictionary<uint, WorldClient> { [401] = leader, [402] = booted };

        List<uint> before = team.MemberIds();
        uint previousLeader = team.LeaderCharId;
        LiveTeam after = groups.RemoveTeamMember(team.Id, 402);

        SocialHandler.FinalizeTeamDeparture(
            groups, before, previousLeader, 402, after, booted,
            departedRpc: LeftPacket(402), clearDepartedGroupId: true,
            id => online.TryGetValue(id, out var c) ? c : null);

        Assert.Null(groups.FindTeamOf(401));
        Assert.Null(groups.FindTeamOf(402));
        Assert.Equal(0u, OwnTeamId(leader));
        Assert.Equal(0u, OwnTeamId(booted));
        // Booted member gets 72 03 <self> so client.dll prints "You have been booted from your team.";
        // remaining leader gets 72 03 <booted> then 77 03 so the Team Window closes.
        Assert.Equal(new[] { LeftPacket(402) }, QueuedRpcs(booted));
        Assert.Equal(new[] { LeftPacket(402), DisbandPacket() }, QueuedRpcs(leader));
    }

    [Fact]
    public void TwoMemberTeamPreservesSoloMissionTeamWhenSurvivorHoldsActiveMission()
    {
        var groups = new SocialGroups();
        LiveTeam team = groups.CreateTeam(501, "MissionOwner");
        groups.AddTeamMember(team.Id, 502, "Helper");

        var owner = MakeClient(501, "MissionOwner", team.Id, activeMission: new Mission());
        var helper = MakeClient(502, "Helper", team.Id);
        var online = new Dictionary<uint, WorldClient> { [501] = owner, [502] = helper };

        List<uint> before = team.MemberIds();
        uint previousLeader = team.LeaderCharId;
        LiveTeam after = groups.RemoveTeamMember(team.Id, 502);

        SocialHandler.FinalizeTeamDeparture(
            groups, before, previousLeader, 502, after, helper,
            departedRpc: DisbandPacket(), clearDepartedGroupId: true,
            id => online.TryGetValue(id, out var c) ? c : null);

        Assert.Same(team, groups.FindTeamOf(501));
        Assert.Equal(team.Id, OwnTeamId(owner));
        Assert.Equal(new[] { LeftPacket(502) }, QueuedRpcs(owner));
        Assert.Equal(new[] { DisbandPacket() }, QueuedRpcs(helper));
    }

    [Fact]
    public void LeaderLeaveWithMissionHoldingSurvivorPromotesSurvivorInsteadOfDisbanding()
    {
        var groups = new SocialGroups();
        LiveTeam team = groups.CreateTeam(601, "OldLeader");
        groups.AddTeamMember(team.Id, 602, "MissionSurvivor");

        var oldLeader = MakeClient(601, "OldLeader", team.Id);
        var survivor = MakeClient(602, "MissionSurvivor", team.Id, activeMission: new Mission());
        var online = new Dictionary<uint, WorldClient> { [601] = oldLeader, [602] = survivor };

        List<uint> before = team.MemberIds();
        uint previousLeader = team.LeaderCharId;
        LiveTeam after = groups.RemoveTeamMember(team.Id, 601);

        SocialHandler.FinalizeTeamDeparture(
            groups, before, previousLeader, 601, after, oldLeader,
            departedRpc: DisbandPacket(), clearDepartedGroupId: true,
            id => online.TryGetValue(id, out var c) ? c : null);

        Assert.Same(team, groups.FindTeamOf(602));
        Assert.Equal(602u, team.LeaderCharId);
        Assert.Equal(team.Id, OwnTeamId(survivor));
        Assert.Equal(new[] { LeftPacket(601), NewLeaderPacket(602) }, QueuedRpcs(survivor));
        Assert.Equal(new[] { DisbandPacket() }, QueuedRpcs(oldLeader));
    }

    [Fact]
    public void ReleaseTeamRosterInputMatchesClientDllZeroCharIdUnlockContract()
    {
        // client.dll 0x621c2500 clears [UIManager+0x25] via 0x62019fe0 before looking up charId; 0 changes no membership.
        Assert.Equal(new byte[] { 0x72, 0x03, 0x00, 0x00, 0x00, 0x00 }, SocialPackets.ReleaseTeamRosterInput());
    }
}
