using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using hds;
using hds.shared;
using hds.world.Structures;
using Xunit;

namespace hds.Tests;

public class TeamInviteRefusalParityTests
{
    private static WorldClient MakeClient(uint charId, string handle)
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
        client.playerData = new ClientData();
        client.playerData.setCharID(charId);
        client.playerData.setOnWorld(true);
        client.playerData.setUDPSessionEstablished(true);
        client.playerData.setDistrictId(1);
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.CharacterName.setValue(handle);
        client.messageQueue = new MessageQueue();
        client.viewMan = new ViewManager();
        client.Alive = true;
        return client;
    }

    private static List<byte[]> DrainRpcs(WorldClient client)
    {
        var list = client.messageQueue.RPCMessagesQueue.Cast<SequencedMessage>()
            .Select(m => m.content.AsSpan((m.content[0] & 0x80) != 0 ? 2 : 1).ToArray())
            .ToList();
        client.messageQueue.RPCMessagesQueue.Clear();
        return list;
    }

    private static string ConcatText(IEnumerable<byte[]> rpcs) =>
        string.Join("\n", rpcs.Select(r => Encoding.ASCII.GetString(r)));

    [Fact]
    public void TeamNotAllowedAndHostileConstantsMatchClientDllStatusSwitch()
    {
        // client.dll 0x62212350 (TeamManager::GetInviteError) maps 0x0d000038 -> 0x80000003
        // ("%s is not allowed to join mission teams.") and 0x0d00003f -> 0x5a000012 ("You can not invite hostile players.").
        Assert.Equal(0x0d000038u, SocialPackets.TeamNotAllowed);
        Assert.Equal(0x0d00003fu, SocialPackets.TeamHostilePlayer);
        Assert.Equal(SocialPackets.TeamNotAllowed, SocialHandler.LifecycleRefusalCode(SocialPackets.GroupTeam));
    }

    [Fact]
    public void ProcessGroupInvite_WhileTradingRefusesTeamWithTeamNotAllowedAndNoPhantomTeam()
    {
        var previousClient = Store.currentClient;
        var inviter = MakeClient(96101, "TeamTradeInviter");
        TradeHandler.StartBotTrade(inviter);
        DrainRpcs(inviter);
        try
        {
            Store.currentClient = inviter;
            byte[] invite = SocialRequests.BuildGroupInvite(SocialPackets.GroupTeam, "QAFriend", "");
            new SocialHandler().ProcessGroupInvite(ref invite);
            var rpcs = DrainRpcs(inviter);

            Assert.Contains(rpcs, r => r.Length >= 8 && r[0] == 0x6f && r[1] == SocialPackets.GroupTeam &&
                BitConverter.ToUInt32(r, 4) == SocialPackets.TeamNotAllowed);
            Assert.Contains("You cannot invite players to a mission team while trading.", ConcatText(rpcs));
            Assert.DoesNotContain(rpcs, r => r.Length >= 2 && r[0] == 0x80 && r[1] == 0x8d);
            Assert.Null(SocialGroups.Instance.FindTeamOf(96101));
        }
        finally
        {
            TradeHandler.Abort(inviter, "test cleanup");
            Store.currentClient = previousClient;
        }
    }

    [Fact]
    public void ProcessMissionTeamInvite_WhileTradingRefusesWithTeamNotAllowedAndNoPhantomTeam()
    {
        var previousClient = Store.currentClient;
        var inviter = MakeClient(96102, "SlashTradeInviter");
        TradeHandler.StartBotTrade(inviter);
        DrainRpcs(inviter);
        try
        {
            Store.currentClient = inviter;
            byte[] name = Encoding.ASCII.GetBytes("QAFriend");
            var body = new List<byte> { 0x07, 0x00, 0x00, 0x00, 0x04 };
            body.AddRange(BitConverter.GetBytes((ushort)(name.Length + 1)));
            body.AddRange(name);
            body.Add(0);
            byte[] rpc = body.ToArray();

            new SocialHandler().ProcessMissionTeamInvite(ref rpc);
            var rpcs = DrainRpcs(inviter);

            Assert.Contains(rpcs, r => r.Length >= 8 && r[0] == 0x6f && r[1] == SocialPackets.GroupTeam &&
                BitConverter.ToUInt32(r, 4) == SocialPackets.TeamNotAllowed);
            Assert.Contains("You cannot invite players to a mission team while trading.", ConcatText(rpcs));
            Assert.DoesNotContain(rpcs, r => r.Length >= 2 && r[0] == 0x80 && r[1] == 0x8d);
            Assert.Null(SocialGroups.Instance.FindTeamOf(96102));
        }
        finally
        {
            TradeHandler.Abort(inviter, "test cleanup");
            Store.currentClient = previousClient;
        }
    }

    [Fact]
    public void ClearInvitesForRemovesPendingInvitesTargetingOrSentByDisconnectingPlayer()
    {
        var groups = new SocialGroups();
        DateTime now = new DateTime(2026, 12, 1, 12, 0, 0, DateTimeKind.Utc);

        Assert.True(groups.AddInvite(new PendingInvite
        {
            GroupType = SocialPackets.GroupTeam,
            InviterCharId = 10,
            InviterHandle = "Alice",
            InviteeHandle = "Bob"
        }, now));
        Assert.True(groups.AddInvite(new PendingInvite
        {
            GroupType = SocialPackets.GroupTeam,
            InviterCharId = 20,
            InviterHandle = "Bob",
            InviteeHandle = "Charlie"
        }, now));
        Assert.True(groups.AddInvite(new PendingInvite
        {
            GroupType = SocialPackets.GroupTeam,
            InviterCharId = 30,
            InviterHandle = "Delta",
            InviteeHandle = "Echo"
        }, now));

        // Disconnecting Bob clears both the invite Bob received (from Alice) and the invite Bob sent (to Charlie),
        // leaving unrelated invites (Delta -> Echo) intact.
        var removed = groups.ClearInvitesFor("Bob", 20);
        Assert.Equal(2, removed.Count);
        Assert.Null(groups.TakeInvite("Bob", SocialPackets.GroupTeam, "Alice", now));
        Assert.Null(groups.TakeInvite("Charlie", SocialPackets.GroupTeam, "Bob", now));
        Assert.NotNull(groups.TakeInvite("Echo", SocialPackets.GroupTeam, "Delta", now));

        // Immediately after disconnect cleanup, Bob can receive a fresh invite without waiting 60 seconds.
        Assert.True(groups.AddInvite(new PendingInvite
        {
            GroupType = SocialPackets.GroupTeam,
            InviterCharId = 40,
            InviterHandle = "Foxtrot",
            InviteeHandle = "Bob"
        }, now));
    }
}
