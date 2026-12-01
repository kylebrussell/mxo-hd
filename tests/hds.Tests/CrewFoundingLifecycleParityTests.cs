using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using hds;
using hds.shared;
using Xunit;

namespace hds.Tests;

[Collection("DelayedActions")]
public class CrewFoundingLifecycleParityTests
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

    private static byte[] BuildCreateCrewBody(string invitee, string crewName, byte org = 1)
    {
        byte[] inv = Sized(invitee);
        byte[] name = Sized(crewName);
        ushort invOff = 7;
        ushort nameOff = (ushort)(7 + inv.Length);
        var body = new List<byte>
        {
            (byte)invOff, (byte)(invOff >> 8),
            (byte)nameOff, (byte)(nameOff >> 8),
            org
        };
        body.AddRange(inv);
        body.AddRange(name);
        return body.ToArray();
    }

    private static byte[] BuildFoundFactionBody(string factionName, string invitee)
    {
        byte[] name = Sized(factionName);
        byte[] inv = Sized(invitee);
        ushort nameOff = 5;
        ushort invOff = (ushort)(5 + name.Length);
        var body = new List<byte>
        {
            (byte)invOff, (byte)(invOff >> 8),
            (byte)nameOff, (byte)(nameOff >> 8)
        };
        body.AddRange(name);
        body.AddRange(inv);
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
        foreach (var rpc in rpcs)
            sb.Append(Encoding.Latin1.GetString(rpc));
        return sb.ToString();
    }

    [Fact]
    public void GetCrewAndFactionFoundingRefusal_CoversTradeDeadDuelDeathJackoutAndTransitions()
    {
        var client = MakeClient(94401, "FoundGuard");
        Assert.Null(SocialHandler.GetCrewFoundingRefusal(client, out bool ignore));
        Assert.False(ignore);
        Assert.Null(FCHandler.GetFactionFoundingRefusal(client, out ignore));
        Assert.False(ignore);

        TradeHandler.StartBotTrade(client);
        try
        {
            Assert.Equal("You cannot create a crew while trading.",
                SocialHandler.GetCrewFoundingRefusal(client, out ignore));
            Assert.False(ignore);
            Assert.Equal("You cannot create a faction while trading.",
                FCHandler.GetFactionFoundingRefusal(client, out ignore));
            Assert.False(ignore);
        }
        finally
        {
            TradeHandler.Abort(client, "test cleanup");
            ((System.Collections.IDictionary)TradeSessionsField.GetValue(null)!).Remove(client);
        }

        client.playerData.isDead = true;
        Assert.Equal("You cannot create a crew right now.", SocialHandler.GetCrewFoundingRefusal(client, out _));
        Assert.Equal("You cannot create a faction right now.", FCHandler.GetFactionFoundingRefusal(client, out _));
        client.playerData.isDead = false;

        client.playerData.duelDeath = true;
        Assert.Equal("You cannot create a crew right now.", SocialHandler.GetCrewFoundingRefusal(client, out _));
        Assert.Equal("You cannot create a faction right now.", FCHandler.GetFactionFoundingRefusal(client, out _));
        client.playerData.duelDeath = false;

        client.playerData.isJackoutInProgress = true;
        Assert.Equal("You cannot create a crew right now.", SocialHandler.GetCrewFoundingRefusal(client, out _));
        Assert.Equal("You cannot create a faction right now.", FCHandler.GetFactionFoundingRefusal(client, out _));
        client.playerData.isJackoutInProgress = false;

        client.playerData.worldChangePending = true;
        Assert.Null(SocialHandler.GetCrewFoundingRefusal(client, out ignore));
        Assert.True(ignore);
        Assert.Null(FCHandler.GetFactionFoundingRefusal(client, out ignore));
        Assert.True(ignore);
        client.playerData.worldChangePending = false;
    }

    [Fact]
    public void ProcessCreateCrewAndFoundFaction_WhileTradingRefuseWithStockErrorPacketsBeforeDb()
    {
        var previousClient = Store.currentClient;
        var client = MakeClient(94402, "TradeFounder");
        TradeHandler.StartBotTrade(client);
        DrainRpcs(client);
        try
        {
            // Crew creation (80 84) while trading emits neutral 80 85 status=0x0d00001f + notice without touching Store.dbManager.
            SocialHandler.ProcessCreateCrew(client, BuildCreateCrewBody("QAFriend", "QABlockedCrew"));
            var crewRpcs = DrainRpcs(client);
            Assert.Contains(crewRpcs, r => r.Length >= 13 && r[0] == 0x80 && r[1] == 0x85 &&
                BitConverter.ToUInt32(r, 2) == 0u && BitConverter.ToUInt32(r, 9) == SocialPackets.CrewCreateInProgress);
            Assert.Contains("You cannot create a crew while trading.", ConcatText(crewRpcs));

            // Faction creation (7a) while trading emits 7b error + notice without touching Store.dbManager.
            Store.currentClient = client;
            byte[] facBody = BuildFoundFactionBody("QABlockedFac", "QAOther");
            new FCHandler().ProcessInvitePlayerToNewFaction(ref facBody);
            var facRpcs = DrainRpcs(client);
            Assert.Contains(facRpcs, r => r.Length >= 7 && r[0] == 0x7b && BitConverter.ToUInt32(r, 3) == 1u);
            Assert.Contains("You cannot create a faction while trading.", ConcatText(facRpcs));
        }
        finally
        {
            Store.currentClient = previousClient;
            TradeHandler.Abort(client, "test cleanup");
            ((System.Collections.IDictionary)TradeSessionsField.GetValue(null)!).Remove(client);
        }
    }
}
