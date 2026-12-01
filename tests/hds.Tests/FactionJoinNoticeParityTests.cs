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
public sealed class FactionJoinNoticeParityTests
{
    private static WorldClient MakeClient(uint charId, string handle, uint crewId, uint factionId)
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
        client.playerInstance.CrewID.setValue(crewId);
        client.playerInstance.FactionID.setValue(factionId);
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

    private static string ReadAsciiZ(byte[] buf, int offset, int maxLen)
    {
        int end = offset;
        while (end < offset + maxLen && buf[end] != 0) end++;
        return Encoding.ASCII.GetString(buf, offset, end - offset);
    }

    [Fact]
    public void FactionCrewAdded_MatchesClientDll82ByteLayoutAndClampsStrings()
    {
        byte[] packet = SocialPackets.FactionCrewAdded(
            crewId: 0x00002581u,
            crewName: "QAPeerCrew",
            captainCharId: 0x00001234u,
            captainHandle: "QAOther",
            online: true,
            rank: 5);

        // Stock client.dll 0x62136f20 allocates 0x52 (82) bytes and 0x621b9480 reads fields at these exact offsets.
        Assert.Equal(82, packet.Length);
        Assert.Equal((byte)0x7d, packet[0]);
        Assert.Equal(0x00002581u, BitConverter.ToUInt32(packet, 1));
        Assert.Equal("QAPeerCrew", ReadAsciiZ(packet, 5, 39));
        Assert.Equal((byte)0, packet[43]); // 0x2b forced NUL
        Assert.Equal(0x00001234u, BitConverter.ToUInt32(packet, 44)); // 0x2c
        Assert.Equal("QAOther", ReadAsciiZ(packet, 48, 32)); // 0x30..0x4f
        Assert.Equal((byte)0, packet[79]); // 0x4f forced NUL
        Assert.Equal((byte)1, packet[80]); // 0x50 online
        Assert.Equal((byte)5, packet[81]); // 0x51 rank

        // Overlong strings clamp with guaranteed trailing NUL terminators at 0x2b and 0x4f.
        byte[] clamped = SocialPackets.FactionCrewAdded(
            crewId: 42u,
            crewName: new string('C', 50),
            captainCharId: 7u,
            captainHandle: new string('H', 40),
            online: false,
            rank: 1);
        Assert.Equal(82, clamped.Length);
        Assert.Equal(new string('C', 38), ReadAsciiZ(clamped, 5, 39));
        Assert.Equal((byte)0, clamped[43]);
        Assert.Equal(new string('H', 31), ReadAsciiZ(clamped, 48, 32));
        Assert.Equal((byte)0, clamped[79]);
        Assert.Equal((byte)0, clamped[80]);
        Assert.Equal((byte)1, clamped[81]);
    }

    [Fact]
    public void NotifyFactionCrewJoined_Sends7dToExistingMembersAndFull7cOnlyToJoiningCrew()
    {
        var leader = MakeClient(97001, "FacLeader", crewId: 9701, factionId: 9799);
        var existingPeer = MakeClient(97002, "FacMember", crewId: 9702, factionId: 9799);
        var joiningCaptain = MakeClient(97003, "JoinCap", crewId: 9703, factionId: 0);
        var joiningMember = MakeClient(97004, "JoinMate", crewId: 9703, factionId: 0);

        var joinedCrew = new Crew
        {
            crewId = 9703,
            crewName = "QAPeerCrew",
            masterPlayerCharId = 97003,
            characterMasterName = "JoinCap",
            factionId = 9799,
            factionRank = 5
        };

        var fullInfoRecipients = new List<(WorldClient Client, uint FactionId)>();
        SocialHandler.NotifyFactionCrewJoined(
            joiningCaptain,
            factionId: 9799,
            joinedCrewId: 9703,
            joinedCrew: joinedCrew,
            joiningCrewMembers: new[] { joiningCaptain, joiningMember },
            existingFactionMembers: new[] { leader, existingPeer },
            sendFullFactionInfo: (client, facId) => fullInfoRecipients.Add((client, facId)));

        // Joining crew gets FactionID update + full 7c (mode 1+2), zero 7d.
        Assert.Equal(2, fullInfoRecipients.Count);
        Assert.Contains(fullInfoRecipients, x => ReferenceEquals(x.Client, joiningCaptain) && x.FactionId == 9799u);
        Assert.Contains(fullInfoRecipients, x => ReferenceEquals(x.Client, joiningMember) && x.FactionId == 9799u);
        Assert.Equal(9799u, NumericalUtils.ByteArrayToUint32(joiningCaptain.playerInstance.FactionID.getValue(), 1));
        Assert.Equal(9799u, NumericalUtils.ByteArrayToUint32(joiningMember.playerInstance.FactionID.getValue(), 1));
        Assert.Empty(DrainRpcs(joiningCaptain));
        Assert.Empty(DrainRpcs(joiningMember));

        // Existing faction members get ONLY incremental 7d (82 bytes) for the joining crew — never full 7c!
        foreach (WorldClient existing in new[] { leader, existingPeer })
        {
            var rpcs = DrainRpcs(existing);
            Assert.Single(rpcs);
            byte[] rpc = rpcs[0];
            Assert.Equal(82, rpc.Length);
            Assert.Equal((byte)0x7d, rpc[0]);
            Assert.Equal(9703u, BitConverter.ToUInt32(rpc, 1));
            Assert.Equal("QAPeerCrew", ReadAsciiZ(rpc, 5, 39));
            Assert.Equal(97003u, BitConverter.ToUInt32(rpc, 44));
            Assert.Equal("JoinCap", ReadAsciiZ(rpc, 48, 32));
            Assert.Equal((byte)1, rpc[80]);
            Assert.Equal((byte)5, rpc[81]);
        }
    }
}
