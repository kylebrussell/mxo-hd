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
public class StackLifecycleParityTests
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

    private static bool ContainsSlotReset(IEnumerable<byte[]> rpcs, ushort slot)
    {
        byte[] expected = ServerPackets.BuildInventoryItemMove(slot, slot);
        return rpcs.Any(r => r.SequenceEqual(expected));
    }

    [Fact]
    public void GetStackMutationRefusalCoversTradeDeadDuelDeathJackoutAndTransitions()
    {
        var client = MakeClient(91001, "StackState");
        Assert.Null(StackHandler.GetStackMutationRefusal(client, isSplit: true, out bool ignore));
        Assert.False(ignore);
        Assert.Null(StackHandler.GetStackMutationRefusal(client, isSplit: false, out ignore));
        Assert.False(ignore);

        TradeHandler.StartBotTrade(client);
        try
        {
            Assert.Equal("You cannot split stacks while trading.",
                StackHandler.GetStackMutationRefusal(client, isSplit: true, out ignore));
            Assert.False(ignore);
            Assert.Equal("You cannot merge stacks while trading.",
                StackHandler.GetStackMutationRefusal(client, isSplit: false, out ignore));
            Assert.False(ignore);
        }
        finally
        {
            TradeHandler.Abort(client, "test cleanup");
            var sessions = (System.Collections.IDictionary)SessionsField.GetValue(null)!;
            sessions.Remove(client);
        }

        client.playerData.isDead = true;
        Assert.Equal("You cannot split stacks right now.",
            StackHandler.GetStackMutationRefusal(client, isSplit: true, out ignore));
        Assert.Equal("You cannot merge stacks right now.",
            StackHandler.GetStackMutationRefusal(client, isSplit: false, out ignore));
        client.playerData.isDead = false;

        client.playerData.duelDeath = true;
        Assert.Equal("You cannot split stacks right now.",
            StackHandler.GetStackMutationRefusal(client, isSplit: true, out ignore));
        Assert.Equal("You cannot merge stacks right now.",
            StackHandler.GetStackMutationRefusal(client, isSplit: false, out ignore));
        client.playerData.duelDeath = false;

        client.playerData.isJackoutInProgress = true;
        Assert.Equal("You cannot split stacks right now.",
            StackHandler.GetStackMutationRefusal(client, isSplit: true, out ignore));
        Assert.Equal("You cannot merge stacks right now.",
            StackHandler.GetStackMutationRefusal(client, isSplit: false, out ignore));
        client.playerData.isJackoutInProgress = false;

        client.playerData.worldChangePending = true;
        Assert.Null(StackHandler.GetStackMutationRefusal(client, isSplit: true, out ignore));
        Assert.True(ignore);
        client.playerData.worldChangePending = false;

        client.playerData.waitForRPCShutDown = true;
        Assert.Null(StackHandler.GetStackMutationRefusal(client, isSplit: false, out ignore));
        Assert.True(ignore);
        client.playerData.waitForRPCShutDown = false;

        client.playerData.setOnWorld(false);
        Assert.Null(StackHandler.GetStackMutationRefusal(client, isSplit: true, out ignore));
        Assert.True(ignore);
        client.playerData.setOnWorld(true);

        Assert.Null(StackHandler.GetStackMutationRefusal(null, isSplit: true, out ignore));
        Assert.True(ignore);
    }

    [Fact]
    public void ActiveTradeBlocksBothSplitAndMergeWithSlotResetWithoutTouchingDb()
    {
        var client = MakeClient(91002, "StackTrader");
        byte[] splitBody = { 0x01, 0x02, 0x04, 0x00, 0x00, 0x00, 0x00 };
        byte[] mergeBody = { 0x02, 0x00, 0x01, 0x00, 0x00 };

        TradeHandler.StartBotTrade(client);
        try
        {
            DrainRpcs(client);

            StackHandler.ProcessSplit(client, splitBody);
            var splitRpcs = DrainRpcs(client);
            Assert.Contains("You cannot split stacks while trading.", ConcatText(splitRpcs));
            Assert.True(ContainsSlotReset(splitRpcs, 1), "Refused split resets source slot 1");
            Assert.DoesNotContain(splitRpcs, r => r.Length >= 1 && r[0] is 0x5e or 0x5f or 0x69);

            StackHandler.ProcessMerge(client, mergeBody);
            var mergeRpcs = DrainRpcs(client);
            Assert.Contains("You cannot merge stacks while trading.", ConcatText(mergeRpcs));
            Assert.True(ContainsSlotReset(mergeRpcs, 2), "Refused merge resets source slot 2");
            Assert.DoesNotContain(mergeRpcs, r => r.Length >= 1 && r[0] is 0x5e or 0x5f or 0x69);
        }
        finally
        {
            TradeHandler.Abort(client, "test cleanup");
            var sessions = (System.Collections.IDictionary)SessionsField.GetValue(null)!;
            sessions.Remove(client);
        }
    }

    [Fact]
    public void DeadDuelDeathJackoutAndTransitionStatesGuardSplitAndMerge()
    {
        var client = MakeClient(91003, "StackGuard");
        byte[] splitBody = { 0x01, 0x02, 0x04, 0x00, 0x00, 0x00, 0x00 };
        byte[] mergeBody = { 0x02, 0x00, 0x01, 0x00, 0x00 };

        client.playerData.isDead = true;
        StackHandler.ProcessSplit(client, splitBody);
        var deadSplit = DrainRpcs(client);
        Assert.Contains("You cannot split stacks right now.", ConcatText(deadSplit));
        Assert.True(ContainsSlotReset(deadSplit, 1));
        StackHandler.ProcessMerge(client, mergeBody);
        var deadMerge = DrainRpcs(client);
        Assert.Contains("You cannot merge stacks right now.", ConcatText(deadMerge));
        Assert.True(ContainsSlotReset(deadMerge, 2));
        client.playerData.isDead = false;

        client.playerData.duelDeath = true;
        StackHandler.ProcessSplit(client, splitBody);
        Assert.Contains("You cannot split stacks right now.", ConcatText(DrainRpcs(client)));
        StackHandler.ProcessMerge(client, mergeBody);
        Assert.Contains("You cannot merge stacks right now.", ConcatText(DrainRpcs(client)));
        client.playerData.duelDeath = false;

        client.playerData.isJackoutInProgress = true;
        StackHandler.ProcessSplit(client, splitBody);
        Assert.Contains("You cannot split stacks right now.", ConcatText(DrainRpcs(client)));
        StackHandler.ProcessMerge(client, mergeBody);
        Assert.Contains("You cannot merge stacks right now.", ConcatText(DrainRpcs(client)));
        client.playerData.isJackoutInProgress = false;

        client.playerData.worldChangePending = true;
        StackHandler.ProcessSplit(client, splitBody);
        StackHandler.ProcessMerge(client, mergeBody);
        Assert.Empty(DrainRpcs(client));
        client.playerData.worldChangePending = false;

        StackHandler.ProcessSplit(null, splitBody);
        StackHandler.ProcessMerge(null, mergeBody);
    }
}
