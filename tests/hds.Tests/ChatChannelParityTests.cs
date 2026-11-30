using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using hds;
using hds.shared;
using Xunit;

namespace hds.Tests;

[Collection("ChatAddress")]
public class ChatChannelParityTests
{
    private static WorldClient MakeClient(uint charId, string handle, uint crewId = 0, uint factionId = 0,
        double x = 17000, double y = 495, double z = 2300)
    {
        var c = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        var flags = BindingFlags.Instance | BindingFlags.NonPublic;
        typeof(WorldClient).GetField("lastFlushTick", flags)!.SetValue(c, long.MaxValue);
        typeof(WorldClient).GetField("lastUsedTime", flags)!.SetValue(c, TimeUtils.getUnixTimeUint32());
        typeof(WorldClient).GetField("<TransportFence>k__BackingField", flags)!.SetValue(c, new WorldSendFence());
        c.Alive = true;
        c.playerData = new ClientData();
        c.playerData.setCharID(charId);
        c.playerData.setDistrictId(1);
        c.playerData.setOnWorld(true);
        c.playerInstance = new PlayerCharacter();
        c.playerInstance.CharacterName.setValue(handle);
        c.playerInstance.CharacterID.setValue(charId);
        c.playerInstance.CrewID.setValue(crewId);
        c.playerInstance.FactionID.setValue(factionId);
        c.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(x, y, z));
        c.messageQueue = new MessageQueue();
        return c;
    }

    private static byte[] BuildChatBody(byte channel, bool isShout, string text)
    {
        byte[] textBytes = Encoding.Latin1.GetBytes(text);
        var bytes = new List<byte>
        {
            channel,
            isShout ? (byte)1 : (byte)0,
            0x08, 0x00, // Text offset (relative to 0x28 header byte)
            0x00, 0x00, 0x00
        };
        bytes.AddRange(BitConverter.GetBytes((ushort)(textBytes.Length + 1)));
        bytes.AddRange(textBytes);
        bytes.Add(0);
        return bytes.ToArray();
    }

    private static List<byte[]> DrainRpcs(WorldClient client)
    {
        var records = new List<byte[]>();
        foreach (object entry in client.messageQueue.RPCMessagesQueue)
        {
            if (entry is SequencedMessage msg && msg.content != null && msg.content.Length > 1)
            {
                int offset = (msg.content[0] & 0x80) != 0 ? 2 : 1;
                byte[] rpc = new byte[msg.content.Length - offset];
                Array.Copy(msg.content, offset, rpc, 0, rpc.Length);
                records.Add(rpc);
            }
        }
        client.messageQueue.RPCMessagesQueue.Clear();
        return records;
    }

    [Fact]
    public void TryResolveAreaChatChannelAllowsOnlyAreaAndNonShoutEmote()
    {
        Assert.True(ChatHandler.TryResolveAreaChatChannel(SocialPackets.ChatArea, false, out bool sayShout));
        Assert.False(sayShout);

        Assert.True(ChatHandler.TryResolveAreaChatChannel(SocialPackets.ChatArea, true, out bool shoutFlag));
        Assert.True(shoutFlag);

        // /e free-text emotes are always downgraded to area-only (never district-wide shout)
        Assert.True(ChatHandler.TryResolveAreaChatChannel(SocialPackets.ChatEmote, true, out bool emoteShout));
        Assert.False(emoteShout);

        // Spoofed server/system/modal/tell channels are rejected
        foreach (byte spoofed in new byte[] { 0x00, 0x07, 0x11, 0x17, 0x67, 0xc7, 0xd7, 0xff })
        {
            Assert.False(ChatHandler.TryResolveAreaChatChannel(spoofed, true, out _));
        }
    }

    [Fact]
    public void ProcessChatRejectsSpoofedSystemModalAndUnaffiliatedFactionBroadcasts()
    {
        WorldClient sender = MakeClient(89201, "Spoofer", crewId: 0, factionId: 0, x: 17000, z: 2300);
        WorldClient nearby = MakeClient(89202, "NearbyListener", crewId: 0, factionId: 0, x: 17120, z: 2300);
        WorldClient farListener = MakeClient(89203, "FarListener", crewId: 0, factionId: 0, x: 25000, z: 2300); // 80 m away
        WorldClient? prevClient = Store.currentClient;
        WorldServer.Clients ??= new Dictionary<string, WorldClient>();
        var saved = new Dictionary<string, WorldClient>(WorldServer.Clients);
        try
        {
            var world = (WorldServer)RuntimeHelpers.GetUninitializedObject(typeof(WorldServer));
            Store.currentClient = sender;
            lock (WorldServer.Clients)
            {
                WorldServer.Clients.Clear();
                WorldServer.Clients["chat-sender"] = sender;
                WorldServer.Clients["chat-nearby"] = nearby;
                WorldServer.Clients["chat-far"] = farListener;
            }

            var handler = new ChatHandler();

            // 1. Spoofed MODAL (0x17), SYSTEM (0x07), BROADCAST (0xc7), FRAMEMODAL (0xd7) -> ZERO delivery
            foreach (byte spoofed in new byte[] { 0x17, 0x07, 0xc7, 0xd7 })
            {
                byte[] pkt = BuildChatBody(spoofed, isShout: true, "spoofed popup");
                handler.processChat(ref pkt);
            }
            Assert.Empty(DrainRpcs(nearby));
            Assert.Empty(DrainRpcs(farListener));

            // 2. Unaffiliated 0x14 (Faction Broadcast) -> sender gets notice, ZERO leak to other unaffiliated players
            byte[] unaffiliatedFb = BuildChatBody(SocialPackets.ChatFactionBroadcast, isShout: false, "global leak");
            handler.processChat(ref unaffiliatedFb);
            Assert.Empty(DrainRpcs(nearby));
            Assert.Empty(DrainRpcs(farListener));
            Assert.Single(DrainRpcs(sender));

            // 3. Shouted emote (28 20 01) -> downgraded to area-only 2e 20 00 (nearby gets it with bShout=0, far gets nothing)
            byte[] shoutedEmote = BuildChatBody(SocialPackets.ChatEmote, isShout: true, "waves");
            handler.processChat(ref shoutedEmote);
            var nearbyRpcs = DrainRpcs(nearby);
            Assert.Single(nearbyRpcs);
            Assert.Equal(0x2e, nearbyRpcs[0][0]);
            Assert.Equal(SocialPackets.ChatEmote, nearbyRpcs[0][1]);
            Assert.Equal(0x00, nearbyRpcs[0][2]);
            Assert.Empty(DrainRpcs(farListener));

            // 4. WorldServer.SendRPCTo*Members(groupId: 0) never broadcasts to unaffiliated clients
            byte[] payload = new byte[] { 0x2e, 0x14, 0x00 };
            world.SendRPCToCrewMembers(0, sender, payload, false);
            world.SendRPCToFactionMembers(0, sender, payload, false);
            world.SendRPCToMissionTeamMembers(0, sender, payload, false);
            Assert.Empty(DrainRpcs(nearby));
            Assert.Empty(DrainRpcs(farListener));
        }
        finally
        {
            Store.currentClient = prevClient;
            lock (WorldServer.Clients)
            {
                WorldServer.Clients.Clear();
                foreach (var kv in saved) WorldServer.Clients[kv.Key] = kv.Value;
            }
        }
    }
}
