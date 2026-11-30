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
public class LoadoutLifecycleParityTests
{
    private static readonly FieldInfo SessionsField =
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
        client.playerData.setOnWorld(true);
        client.playerData.setDistrictId(districtId);
        client.playerData.isBot = true;
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.CharacterName.setValue(handle);
        client.messageQueue = new MessageQueue();
        client.Alive = true;
        return client;
    }

    private static byte[] MakeLoadRequest(ushort ability, ushort slot, ushort level, bool unload)
    {
        byte[] body = new byte[19];
        body[unload ? 4 : 6] = 10;
        body[8] = 1;
        body[11] = (byte)slot;
        body[12] = (byte)(slot >> 8);
        body[13] = (byte)ability;
        body[14] = (byte)(ability >> 8);
        body[17] = (byte)level;
        body[18] = (byte)(level >> 8);
        return body;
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

    private static bool ContainsCursorRelease(IEnumerable<byte[]> rpcs)
    {
        byte[] expected = CentralStorage.BuildCursorRelease();
        return rpcs.Any(r => r.SequenceEqual(expected));
    }

    [Fact]
    public void GetLoadoutRefusalCoversTradeDeadDuelDeathJackoutAndTransitions()
    {
        var client = MakeClient(94001, "LoadoutState");
        Assert.Null(PlayerHandler.GetLoadoutRefusal(client, out bool ignore));
        Assert.False(ignore);

        TradeHandler.StartBotTrade(client);
        try
        {
            Assert.Equal("You cannot change loaded abilities while trading.",
                PlayerHandler.GetLoadoutRefusal(client, out ignore));
            Assert.False(ignore);
        }
        finally
        {
            TradeHandler.Abort(client, "test cleanup");
            var sessions = (System.Collections.IDictionary)SessionsField.GetValue(null)!;
            sessions.Remove(client);
        }

        client.playerData.isDead = true;
        Assert.Equal("You cannot change loaded abilities right now.",
            PlayerHandler.GetLoadoutRefusal(client, out ignore));
        Assert.False(ignore);
        client.playerData.isDead = false;

        client.playerData.duelDeath = true;
        Assert.Equal("You cannot change loaded abilities right now.",
            PlayerHandler.GetLoadoutRefusal(client, out ignore));
        Assert.False(ignore);
        client.playerData.duelDeath = false;

        client.playerData.isJackoutInProgress = true;
        Assert.Equal("You cannot change loaded abilities right now.",
            PlayerHandler.GetLoadoutRefusal(client, out ignore));
        Assert.False(ignore);
        client.playerData.isJackoutInProgress = false;

        client.playerData.worldChangePending = true;
        Assert.Null(PlayerHandler.GetLoadoutRefusal(client, out ignore));
        Assert.True(ignore);
        client.playerData.worldChangePending = false;

        client.playerData.waitForRPCShutDown = true;
        Assert.Null(PlayerHandler.GetLoadoutRefusal(client, out ignore));
        Assert.True(ignore);
        client.playerData.waitForRPCShutDown = false;

        client.playerData.setOnWorld(false);
        Assert.Null(PlayerHandler.GetLoadoutRefusal(client, out ignore));
        Assert.True(ignore);
        client.playerData.setOnWorld(true);

        Assert.Null(PlayerHandler.GetLoadoutRefusal(null, out ignore));
        Assert.True(ignore);
    }

    [Fact]
    public void ActiveTradeBlocksBothLoadAndUnloadWithoutTouchingDb()
    {
        var prevClient = Store.currentClient;
        var client = MakeClient(94002, "LoadoutTrader");
        byte[] loadReq = MakeLoadRequest(37, 305, 14, unload: false);
        byte[] unloadReq = MakeLoadRequest(37, 305, 14, unload: true);

        Store.currentClient = client;
        TradeHandler.StartBotTrade(client);
        try
        {
            DrainRpcs(client);
            var handler = new PlayerHandler();

            handler.ProcessLoadAbility(ref loadReq);
            var loadRpcs = DrainRpcs(client);
            Assert.Contains("You cannot change loaded abilities while trading.", ConcatText(loadRpcs));
            Assert.True(ContainsCursorRelease(loadRpcs), "Refused load emits 5f 08 02 00 cursor release");
            Assert.DoesNotContain(loadRpcs, r => r.Length >= 2 && r[0] == 0x80 && (r[1] == 0xb2 || r[1] == 0xb3));

            handler.ProcessLoadAbility(ref unloadReq);
            var unloadRpcs = DrainRpcs(client);
            Assert.Contains("You cannot change loaded abilities while trading.", ConcatText(unloadRpcs));
            Assert.True(ContainsCursorRelease(unloadRpcs), "Refused unload emits 5f 08 02 00 cursor release");
            Assert.DoesNotContain(unloadRpcs, r => r.Length >= 2 && r[0] == 0x80 && (r[1] == 0xb2 || r[1] == 0xb3));
        }
        finally
        {
            TradeHandler.Abort(client, "test cleanup");
            var sessions = (System.Collections.IDictionary)SessionsField.GetValue(null)!;
            sessions.Remove(client);
            Store.currentClient = prevClient;
        }
    }

    [Fact]
    public void DeadDuelDeathJackoutAndTransitionStatesGuardLoadout()
    {
        var prevClient = Store.currentClient;
        var client = MakeClient(94003, "LoadoutGuard");
        byte[] loadReq = MakeLoadRequest(37, 305, 14, unload: false);

        Store.currentClient = client;
        var handler = new PlayerHandler();
        try
        {
            client.playerData.isDead = true;
            handler.ProcessLoadAbility(ref loadReq);
            var deadRpcs = DrainRpcs(client);
            Assert.Contains("You cannot change loaded abilities right now.", ConcatText(deadRpcs));
            Assert.True(ContainsCursorRelease(deadRpcs));
            client.playerData.isDead = false;

            client.playerData.duelDeath = true;
            handler.ProcessLoadAbility(ref loadReq);
            Assert.Contains("You cannot change loaded abilities right now.", ConcatText(DrainRpcs(client)));
            client.playerData.duelDeath = false;

            client.playerData.isJackoutInProgress = true;
            handler.ProcessLoadAbility(ref loadReq);
            Assert.Contains("You cannot change loaded abilities right now.", ConcatText(DrainRpcs(client)));
            client.playerData.isJackoutInProgress = false;

            client.playerData.worldChangePending = true;
            handler.ProcessLoadAbility(ref loadReq);
            Assert.Empty(DrainRpcs(client));
            client.playerData.worldChangePending = false;

            Store.currentClient = null;
            handler.ProcessLoadAbility(ref loadReq);
        }
        finally
        {
            Store.currentClient = prevClient;
        }
    }
}
