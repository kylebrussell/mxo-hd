using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.CompilerServices;
using hds;
using hds.shared;
using Xunit;

namespace hds.Tests;

[Collection("DelayedActions")]
public sealed class CrewFirstMateSyncParityTests
{
    private static WorldClient MakeClient(uint charId, string handle, uint crewId)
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
    public void FirstMateZero_MatchesClientDll8087ClearLayout()
    {
        // Stock client.dll 0x6217927b -> 0x621a4800 -> 0x621a9bb0 reads u32 firstMateCharId at +2.
        // Zero clears CrewManager.firstMateCharId (0x629e9cd4), strips " - FM" via ViewCrew::OnFirstMateChanged (0x6208edd0),
        // and skips chat because FindMember(0) returns NULL (0x621a9cd8).
        byte[] packet = SocialPackets.FirstMate(0);
        Assert.Equal(new byte[] { 0x80, 0x87, 0x00, 0x00, 0x00, 0x00 }, packet);
    }

    [Fact]
    public void NotifyCrewFirstMateCleared_Broadcasts8087ZeroToAllPassedMembers()
    {
        var captain = MakeClient(97601, "Cap", crewId: 9761);
        var formerMate = MakeClient(97602, "Mate", crewId: 9761);
        var member = MakeClient(97603, "Member", crewId: 9761);

        SocialHandler.NotifyCrewFirstMateCleared(new[] { captain, formerMate, member });

        foreach (WorldClient client in new[] { captain, formerMate, member })
        {
            var rpcs = DrainRpcs(client);
            Assert.Single(rpcs);
            Assert.Equal(new byte[] { 0x80, 0x87, 0x00, 0x00, 0x00, 0x00 }, rpcs[0]);
        }
    }
}
