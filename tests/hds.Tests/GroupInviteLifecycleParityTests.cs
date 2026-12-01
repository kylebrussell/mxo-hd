using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using hds;
using hds.shared;
using Xunit;

namespace hds.Tests;

[Collection("DelayedActions")]
public sealed class GroupInviteLifecycleParityTests
{
    private static readonly FieldInfo TradeSessionsField =
        typeof(TradeHandler).GetField("Sessions", BindingFlags.Static | BindingFlags.NonPublic)!;

    private static WorldClient MakeClient(uint charId, string handle, uint districtId = 1)
    {
        var client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        var flags = BindingFlags.Instance | BindingFlags.NonPublic;
        typeof(WorldClient).GetField("lastFlushTick", flags)!.SetValue(client, long.MaxValue);
        typeof(WorldClient).GetField("lastUsedTime", flags)!.SetValue(client, TimeUtils.getUnixTimeUint32());
        typeof(WorldClient).GetField("<TransportFence>k__BackingField", flags)!.SetValue(client, new WorldSendFence());
        client.playerData = new ClientData();
        client.playerData.setCharID(charId);
        client.playerData.setEntityId(0x40000000ul + charId);
        client.playerData.setOnWorld(true);
        client.playerData.setDistrictId(districtId);
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.CharacterName.setValue(handle);
        client.playerInstance.OrganizationID.setValue((byte)1);
        client.messageQueue = new MessageQueue();
        client.Alive = true;
        return client;
    }

    private static byte[] Sized(string s)
    {
        byte[] bytes = Encoding.ASCII.GetBytes(s);
        var buf = new byte[bytes.Length + 3];
        buf[0] = (byte)(bytes.Length + 1);
        buf[1] = (byte)((bytes.Length + 1) >> 8);
        Array.Copy(bytes, 0, buf, 2, bytes.Length);
        return buf;
    }

    private static byte[] BuildGroupInviteBody(byte groupType, string target, string groupName)
    {
        byte[] tgt = Sized(target);
        byte[] grp = Sized(groupName);
        ushort tgtOff = 6;
        ushort grpOff = (ushort)(6 + tgt.Length);
        var body = new List<byte>
        {
            groupType,
            (byte)tgtOff, (byte)(tgtOff >> 8),
            (byte)grpOff, (byte)(grpOff >> 8)
        };
        body.AddRange(tgt);
        body.AddRange(grp);
        return body.ToArray();
    }

    private static List<byte[]> DrainRpcs(WorldClient client)
    {
        var list = new List<byte[]>();
        foreach (object item in client.messageQueue.RPCMessagesQueue)
        {
            if (item is SequencedMessage msg && msg.content != null && msg.content.Length > 1)
            {
                int offset = (msg.content[0] & 0x80) != 0 ? 2 : 1;
                if (msg.content.Length > offset)
                    list.Add(msg.content.AsSpan(offset).ToArray());
            }
        }
        client.messageQueue.RPCMessagesQueue.Clear();
        return list;
    }

    private static string ConcatText(IEnumerable<byte[]> rpcs)
    {
        var sb = new StringBuilder();
        foreach (byte[] rpc in rpcs)
            sb.AppendLine(Encoding.ASCII.GetString(rpc));
        return sb.ToString();
    }

    [Fact]
    public void GetGroupInviteAndAcceptRefusal_CoversTeamCrewAndFactionStates()
    {
        var inviter = MakeClient(95201, "InviteCap");
        var invitee = MakeClient(95202, "InviteTarget");

        // Healthy in-world clients pass for Team, Crew, and Faction.
        Assert.Null(SocialHandler.GetGroupInviteRefusal(inviter, invitee, SocialPackets.GroupTeam, out bool ignore));
        Assert.False(ignore);
        Assert.Null(SocialHandler.GetGroupInviteRefusal(inviter, invitee, SocialPackets.GroupCrew, out ignore));
        Assert.False(ignore);
        Assert.Null(SocialHandler.GetGroupInviteRefusal(inviter, invitee, SocialPackets.GroupFaction, out ignore));
        Assert.False(ignore);
        Assert.Null(SocialHandler.GetGroupAcceptRefusal(inviter, invitee, SocialPackets.GroupTeam, out ignore));
        Assert.False(ignore);
        Assert.Null(SocialHandler.GetGroupAcceptRefusal(inviter, invitee, SocialPackets.GroupCrew, out ignore));
        Assert.False(ignore);
        Assert.Null(SocialHandler.GetGroupAcceptRefusal(inviter, invitee, SocialPackets.GroupFaction, out ignore));
        Assert.False(ignore);

        // Dead inviter refused for Team, Crew, and Faction.
        inviter.playerData.isDead = true;
        Assert.Equal("You cannot send a mission team invitation right now.",
            SocialHandler.GetGroupInviteRefusal(inviter, invitee, SocialPackets.GroupTeam, out _));
        Assert.Equal("The mission team invitation cannot be accepted right now.",
            SocialHandler.GetGroupAcceptRefusal(inviter, invitee, SocialPackets.GroupTeam, out _));
        Assert.Equal("You cannot send a crew invitation right now.",
            SocialHandler.GetGroupInviteRefusal(inviter, invitee, SocialPackets.GroupCrew, out _));
        Assert.Equal("You cannot send a faction invitation right now.",
            SocialHandler.GetGroupInviteRefusal(inviter, invitee, SocialPackets.GroupFaction, out _));
        Assert.Equal("The crew invitation cannot be accepted right now.",
            SocialHandler.GetGroupAcceptRefusal(inviter, invitee, SocialPackets.GroupCrew, out _));
        Assert.Equal("The faction invitation cannot be accepted right now.",
            SocialHandler.GetGroupAcceptRefusal(inviter, invitee, SocialPackets.GroupFaction, out _));
        inviter.playerData.isDead = false;

        // Duel-defeated / jacking out invitee refused.
        invitee.playerData.duelDeath = true;
        Assert.Equal("That player cannot accept a mission team invitation right now.",
            SocialHandler.GetGroupInviteRefusal(inviter, invitee, SocialPackets.GroupTeam, out _));
        Assert.Equal("You cannot join a mission team right now.",
            SocialHandler.GetGroupAcceptRefusal(inviter, invitee, SocialPackets.GroupTeam, out _));
        Assert.Equal("That player cannot accept a crew invitation right now.",
            SocialHandler.GetGroupInviteRefusal(inviter, invitee, SocialPackets.GroupCrew, out _));
        Assert.Equal("You cannot join a crew right now.",
            SocialHandler.GetGroupAcceptRefusal(inviter, invitee, SocialPackets.GroupCrew, out _));
        invitee.playerData.duelDeath = false;

        invitee.playerData.isJackoutInProgress = true;
        Assert.Equal("That player cannot accept a faction invitation right now.",
            SocialHandler.GetGroupInviteRefusal(inviter, invitee, SocialPackets.GroupFaction, out _));
        Assert.Equal("You cannot join a faction right now.",
            SocialHandler.GetGroupAcceptRefusal(inviter, invitee, SocialPackets.GroupFaction, out _));
        invitee.playerData.isJackoutInProgress = false;

        // World change / Loading Area silently ignored for sender/accepter.
        inviter.playerData.worldChangePending = true;
        Assert.Null(SocialHandler.GetGroupInviteRefusal(inviter, invitee, SocialPackets.GroupCrew, out ignore));
        Assert.True(ignore);
        inviter.playerData.worldChangePending = false;

        invitee.playerData.setDistrictId((uint)MxOLocations.LA); // Loading Area
        Assert.Null(SocialHandler.GetGroupAcceptRefusal(inviter, invitee, SocialPackets.GroupFaction, out ignore));
        Assert.True(ignore);
        Assert.Equal("That player cannot accept a faction invitation right now.",
            SocialHandler.GetGroupInviteRefusal(inviter, invitee, SocialPackets.GroupFaction, out _));
        Assert.Equal(SocialPackets.TeamNotAllowed, SocialHandler.LifecycleRefusalCode(SocialPackets.GroupTeam));
        Assert.Equal(SocialPackets.CrewPreviousRequestInProgress, SocialHandler.LifecycleRefusalCode(SocialPackets.GroupCrew));
        Assert.Equal(SocialPackets.FactionPreviousRequestInProgress, SocialHandler.LifecycleRefusalCode(SocialPackets.GroupFaction));
    }

    [Fact]
    public void ProcessGroupInvite_WhileTradingRefusesCrewAndFactionWith6fAndNoticeBeforeDb()
    {
        var previousClient = Store.currentClient;
        var inviter = MakeClient(95203, "TradeInviter");
        TradeHandler.StartBotTrade(inviter);
        DrainRpcs(inviter);
        try
        {
            Store.currentClient = inviter;

            // Crew invite (6e 02) while trading -> neutral 6f 02 status=0x0d00001f + broadcast notice without touching DB.
            byte[] crewInvite = BuildGroupInviteBody(SocialPackets.GroupCrew, "QAFriend", "QACsrCrew");
            new SocialHandler().ProcessGroupInvite(ref crewInvite);
            var crewRpcs = DrainRpcs(inviter);
            Assert.Contains(crewRpcs, r => r.Length >= 8 && r[0] == 0x6f && r[1] == SocialPackets.GroupCrew &&
                BitConverter.ToUInt32(r, 4) == SocialPackets.CrewPreviousRequestInProgress);
            Assert.Contains("You cannot invite players to a crew while trading.", ConcatText(crewRpcs));

            // Faction invite (6e 01) while trading -> neutral 6f 01 status=0x0d00000c + broadcast notice without touching DB.
            byte[] facInvite = BuildGroupInviteBody(SocialPackets.GroupFaction, "QAOther", "QACsrFaction");
            new SocialHandler().ProcessGroupInvite(ref facInvite);
            var facRpcs = DrainRpcs(inviter);
            Assert.Contains(facRpcs, r => r.Length >= 8 && r[0] == 0x6f && r[1] == SocialPackets.GroupFaction &&
                BitConverter.ToUInt32(r, 4) == SocialPackets.FactionPreviousRequestInProgress);
            Assert.Contains("You cannot invite players to a faction while trading.", ConcatText(facRpcs));
        }
        finally
        {
            Store.currentClient = previousClient;
            TradeHandler.Abort(inviter, "test cleanup");
            ((System.Collections.IDictionary)TradeSessionsField.GetValue(null)!).Remove(inviter);
        }
    }
}
