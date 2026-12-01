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
public sealed class FactionCaptainSyncParityTests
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
    public void FactionCrewCaptain_MatchesClientDll42ByteLayout()
    {
        // Stock client.dll 0x621ba500 reads crewId at +1, captainCharId at +5, 32-byte NUL handle at +9, online at +41 (0x29).
        byte[] packet = SocialPackets.FactionCrewCaptain(9751u, 110u, "CSR_Tester", online: true);
        Assert.Equal(42, packet.Length);
        Assert.Equal((byte)0x7e, packet[0]);
        Assert.Equal(9751u, BitConverter.ToUInt32(packet, 1));
        Assert.Equal(110u, BitConverter.ToUInt32(packet, 5));
        Assert.Equal("CSR_Tester", ReadAsciiZ(packet, 9, 32));
        Assert.Equal((byte)0, packet[40]);
        Assert.Equal((byte)1, packet[41]);
    }

    [Fact]
    public void NotifyFactionCrewCaptainChanged_Broadcasts7eToOwnCrewAndPeerCrewsWithZero7c()
    {
        var oldCaptain = MakeClient(97501, "OldCap", crewId: 9751, factionId: 9759);
        var newCaptain = MakeClient(97502, "NewCap", crewId: 9751, factionId: 9759);
        var peerCaptain = MakeClient(97503, "PeerCap", crewId: 9752, factionId: 9759);

        SocialHandler.NotifyFactionCrewCaptainChanged(
            crewId: 9751u,
            captainCharId: 97502u,
            captainHandle: "NewCap",
            captainOnline: true,
            factionMembers: new[] { oldCaptain, newCaptain, peerCaptain });

        foreach (WorldClient member in new[] { oldCaptain, newCaptain, peerCaptain })
        {
            var rpcs = DrainRpcs(member);
            Assert.Single(rpcs);
            byte[] rpc = rpcs[0];
            Assert.Equal(42, rpc.Length);
            Assert.Equal((byte)0x7e, rpc[0]);
            Assert.Equal(9751u, BitConverter.ToUInt32(rpc, 1));
            Assert.Equal(97502u, BitConverter.ToUInt32(rpc, 5));
            Assert.Equal("NewCap", ReadAsciiZ(rpc, 9, 32));
            Assert.Equal((byte)1, rpc[41]);
        }
    }
}
