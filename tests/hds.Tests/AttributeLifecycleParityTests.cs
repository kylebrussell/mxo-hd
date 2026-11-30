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
public class AttributeLifecycleParityTests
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

    private static byte[] MakeRaiseFocusBody() =>
        new byte[] { 0x04, 0x00, 0x01, 0x00, 0x00, 0x4e, 0x00, 0x00, 0x00, 0x01 };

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

    private static bool ContainsAllocationFailure(IEnumerable<byte[]> rpcs)
    {
        byte[] expected = { 0x80, 0xb6, 0x08, 0x00, 0x0c, 0x00, 0x00, 0x18, 0x00, 0x00 };
        return rpcs.Any(r => r.SequenceEqual(expected));
    }

    [Fact]
    public void GetAllocationRefusalCoversTradeDeadDuelDeathJackoutAndTransitions()
    {
        var client = MakeClient(93001, "AttrState");
        Assert.Null(AttributeAllocation.GetAllocationRefusal(client, out bool ignore));
        Assert.False(ignore);

        TradeHandler.StartBotTrade(client);
        try
        {
            Assert.Equal("You cannot allocate attributes while trading.",
                AttributeAllocation.GetAllocationRefusal(client, out ignore));
            Assert.False(ignore);
        }
        finally
        {
            TradeHandler.Abort(client, "test cleanup");
            var sessions = (System.Collections.IDictionary)SessionsField.GetValue(null)!;
            sessions.Remove(client);
        }

        client.playerData.isDead = true;
        Assert.Equal("You cannot allocate attributes right now.",
            AttributeAllocation.GetAllocationRefusal(client, out ignore));
        Assert.False(ignore);
        client.playerData.isDead = false;

        client.playerData.duelDeath = true;
        Assert.Equal("You cannot allocate attributes right now.",
            AttributeAllocation.GetAllocationRefusal(client, out ignore));
        Assert.False(ignore);
        client.playerData.duelDeath = false;

        client.playerData.isJackoutInProgress = true;
        Assert.Equal("You cannot allocate attributes right now.",
            AttributeAllocation.GetAllocationRefusal(client, out ignore));
        Assert.False(ignore);
        client.playerData.isJackoutInProgress = false;

        client.playerData.worldChangePending = true;
        Assert.Null(AttributeAllocation.GetAllocationRefusal(client, out ignore));
        Assert.True(ignore);
        client.playerData.worldChangePending = false;

        client.playerData.waitForRPCShutDown = true;
        Assert.Null(AttributeAllocation.GetAllocationRefusal(client, out ignore));
        Assert.True(ignore);
        client.playerData.waitForRPCShutDown = false;

        client.playerData.setOnWorld(false);
        Assert.Null(AttributeAllocation.GetAllocationRefusal(client, out ignore));
        Assert.True(ignore);
        client.playerData.setOnWorld(true);

        Assert.Null(AttributeAllocation.GetAllocationRefusal(null, out ignore));
        Assert.True(ignore);
    }

    [Fact]
    public void ActiveTradeBlocksAttributeAllocationWithFailureStatusWithoutTouchingDb()
    {
        var client = MakeClient(93002, "AttrTrader");
        byte[] body = MakeRaiseFocusBody();

        TradeHandler.StartBotTrade(client);
        try
        {
            DrainRpcs(client);

            AttributeAllocation.Handle(client, body);
            var rpcs = DrainRpcs(client);
            Assert.Contains("You cannot allocate attributes while trading.", ConcatText(rpcs));
            Assert.True(ContainsAllocationFailure(rpcs), "Refused allocation emits 80 b6 failure status");
        }
        finally
        {
            TradeHandler.Abort(client, "test cleanup");
            var sessions = (System.Collections.IDictionary)SessionsField.GetValue(null)!;
            sessions.Remove(client);
        }
    }

    [Fact]
    public void DeadDuelDeathJackoutAndTransitionStatesGuardAttributeAllocation()
    {
        var client = MakeClient(93003, "AttrGuard");
        byte[] body = MakeRaiseFocusBody();

        client.playerData.isDead = true;
        AttributeAllocation.Handle(client, body);
        var deadRpcs = DrainRpcs(client);
        Assert.Contains("You cannot allocate attributes right now.", ConcatText(deadRpcs));
        Assert.True(ContainsAllocationFailure(deadRpcs));
        client.playerData.isDead = false;

        client.playerData.duelDeath = true;
        AttributeAllocation.Handle(client, body);
        var duelRpcs = DrainRpcs(client);
        Assert.Contains("You cannot allocate attributes right now.", ConcatText(duelRpcs));
        Assert.True(ContainsAllocationFailure(duelRpcs));
        client.playerData.duelDeath = false;

        client.playerData.isJackoutInProgress = true;
        AttributeAllocation.Handle(client, body);
        var jackoutRpcs = DrainRpcs(client);
        Assert.Contains("You cannot allocate attributes right now.", ConcatText(jackoutRpcs));
        Assert.True(ContainsAllocationFailure(jackoutRpcs));
        client.playerData.isJackoutInProgress = false;

        client.playerData.worldChangePending = true;
        AttributeAllocation.Handle(client, body);
        Assert.Empty(DrainRpcs(client));
        client.playerData.worldChangePending = false;

        AttributeAllocation.Handle(null, body);
    }
}
