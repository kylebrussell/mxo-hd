using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using hds;
using hds.shared;
using hds.world.Structures;
using Xunit;

namespace hds.Tests;

[Collection("DelayedActions")]
public sealed class CrewFoundingRosterParityTests
{
    private static WorldClient MakeClient(uint charId, string handle)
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
        client.playerData.setDistrictId(1);
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.CharacterName.setValue(handle);
        client.playerInstance.OrganizationID.setValue((byte)1);
        client.playerInstance.CrewID.setValue(0u);
        client.playerInstance.FactionID.setValue(0u);
        client.messageQueue = new MessageQueue();
        client.Alive = true;
        return client;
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

    [Fact]
    public void NotifyCrewFoundingToFounder_FromCrewCreation_Sends8085And7002Without8086()
    {
        var founder = MakeClient(95101, "FounderCap");
        var invitee = MakeClient(95102, "JoinedFriend");
        var invite = new PendingInvite
        {
            GroupType = SocialPackets.GroupCrew,
            InviterCharId = 95101,
            InviterHandle = "FounderCap",
            InviteeHandle = "JoinedFriend",
            GroupName = "QARosterCrew",
            Org = 1,
            FromCrewCreation = true,
        };

        DrainRpcs(founder);
        SocialHandler.NotifyCrewFoundingToFounder(founder, invitee, invite, 777u, 0u);
        var rpcs = DrainRpcs(founder);

        // 1. Own view updates CrewID to 777.
        Assert.Equal(777u, BitConverter.ToUInt32(founder.playerInstance.CrewID.getValue(), 0));

        // 2. Receives 80 85 (CrewCreated, ResultOk) with crewId=777, org=1, name="QARosterCrew".
        int createdIndex = rpcs.FindIndex(r => r.Length >= 13 && r[0] == 0x80 && r[1] == 0x85);
        Assert.True(createdIndex >= 0, "Founder must receive 80 85 CrewCreated");
        byte[] created = rpcs[createdIndex];
        Assert.Equal(777u, BitConverter.ToUInt32(created, 2));
        Assert.Equal((byte)1, created[8]);
        Assert.Equal(SocialPackets.ResultOk, BitConverter.ToUInt32(created, 9));
        Assert.Contains("QARosterCrew", Encoding.ASCII.GetString(created));

        // 3. Receives 70 02 (JoinedGroup, GroupCrew) for the joining invitee right after 80 85.
        int joinedIndex = rpcs.FindIndex(r => r.Length >= 9 && r[0] == 0x70 && r[1] == SocialPackets.GroupCrew);
        Assert.True(joinedIndex > createdIndex, "Founder must receive 70 02 JoinedGroup after 80 85");
        byte[] joined = rpcs[joinedIndex];
        Assert.Equal(95102u, BitConverter.ToUInt32(joined, 2));
        Assert.Equal((ushort)9, BitConverter.ToUInt16(joined, 6));
        Assert.Equal((byte)0, joined[8]);
        Assert.Contains("JoinedFriend", Encoding.ASCII.GetString(joined));

        // 4. Must NOT send 80 86 (SERVER_CREW_MEMBERS_LIST), which causes stock ViewCrew::AddMember
        // (0x621a9820 -> 0x6208f0f0) to append a duplicate founder row after 80 85 already opened ViewCrew.
        Assert.DoesNotContain(rpcs, r => r.Length >= 2 && r[0] == 0x80 && r[1] == 0x86);
    }
}
