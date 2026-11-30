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
public class LuggableLifecycleParityTests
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
        client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(17000, 495, 6400));
        client.messageQueue = new MessageQueue();
        client.Alive = true;
        return client;
    }

    private static ClientView MakeGroundLuggableView() =>
        new ClientView(47276, 55, 982000000001UL) { spawnId = 7 };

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
    public void GetLuggableTransferRefusalCoversTradeDeadDuelDeathJackoutAndTransitions()
    {
        var client = MakeClient(90001, "LuggableState");
        Assert.Null(DataMining.GetLuggableTransferRefusal(client, isDrop: true, out bool ignore));
        Assert.False(ignore);
        Assert.Null(DataMining.GetLuggableTransferRefusal(client, isDrop: false, out ignore));
        Assert.False(ignore);

        TradeHandler.StartBotTrade(client);
        try
        {
            Assert.Equal("You cannot drop luggables while trading.",
                DataMining.GetLuggableTransferRefusal(client, isDrop: true, out ignore));
            Assert.False(ignore);
            Assert.Equal("You cannot pick up luggables while trading.",
                DataMining.GetLuggableTransferRefusal(client, isDrop: false, out ignore));
            Assert.False(ignore);
        }
        finally
        {
            TradeHandler.Abort(client, "test cleanup");
            var sessions = (System.Collections.IDictionary)SessionsField.GetValue(null)!;
            sessions.Remove(client);
        }

        client.playerData.isDead = true;
        Assert.Equal("You cannot drop luggables right now.",
            DataMining.GetLuggableTransferRefusal(client, isDrop: true, out ignore));
        Assert.Equal("You cannot pick up luggables right now.",
            DataMining.GetLuggableTransferRefusal(client, isDrop: false, out ignore));
        client.playerData.isDead = false;

        client.playerData.duelDeath = true;
        Assert.Equal("You cannot drop luggables right now.",
            DataMining.GetLuggableTransferRefusal(client, isDrop: true, out ignore));
        Assert.Equal("You cannot pick up luggables right now.",
            DataMining.GetLuggableTransferRefusal(client, isDrop: false, out ignore));
        client.playerData.duelDeath = false;

        client.playerData.isJackoutInProgress = true;
        Assert.Equal("You cannot drop luggables right now.",
            DataMining.GetLuggableTransferRefusal(client, isDrop: true, out ignore));
        Assert.Equal("You cannot pick up luggables right now.",
            DataMining.GetLuggableTransferRefusal(client, isDrop: false, out ignore));
        client.playerData.isJackoutInProgress = false;

        client.playerData.worldChangePending = true;
        Assert.Null(DataMining.GetLuggableTransferRefusal(client, isDrop: true, out ignore));
        Assert.True(ignore);
        client.playerData.worldChangePending = false;

        client.playerData.waitForRPCShutDown = true;
        Assert.Null(DataMining.GetLuggableTransferRefusal(client, isDrop: false, out ignore));
        Assert.True(ignore);
        client.playerData.waitForRPCShutDown = false;

        client.playerData.setDistrictId((uint)MxOLocations.LA);
        Assert.Null(DataMining.GetLuggableTransferRefusal(client, isDrop: true, out ignore));
        Assert.True(ignore);
        client.playerData.setDistrictId(1u);

        client.playerData.setOnWorld(false);
        Assert.Null(DataMining.GetLuggableTransferRefusal(client, isDrop: false, out ignore));
        Assert.True(ignore);
        client.playerData.setOnWorld(true);

        Assert.Null(DataMining.GetLuggableTransferRefusal(null, isDrop: true, out ignore));
        Assert.True(ignore);
    }

    [Fact]
    public void ActiveTradeBlocksBothDropAndPickupWithoutTouchingDb()
    {
        var client = MakeClient(90002, "LuggableTrader");
        var view = MakeGroundLuggableView();
        byte[] dropBody = { 0x01, 0x00, 0x01 };

        TradeHandler.StartBotTrade(client);
        try
        {
            DrainRpcs(client);

            DataMining.Drop(client, dropBody);
            var dropRpcs = DrainRpcs(client);
            Assert.Contains("You cannot drop luggables while trading.", ConcatText(dropRpcs));
            Assert.True(ContainsSlotReset(dropRpcs, 1), "Refused drop emits 65 01 00 01 00 00 slot reset");
            Assert.DoesNotContain(dropRpcs, r => r.Length >= 1 && r[0] == 0x5f);

            Assert.True(DataMining.Use(client, view, 4, 7));
            var pickupRpcs = DrainRpcs(client);
            Assert.Contains("You cannot pick up luggables while trading.", ConcatText(pickupRpcs));
            Assert.DoesNotContain(pickupRpcs, r => r.Length >= 1 && r[0] == 0x5e);
        }
        finally
        {
            TradeHandler.Abort(client, "test cleanup");
            var sessions = (System.Collections.IDictionary)SessionsField.GetValue(null)!;
            sessions.Remove(client);
        }
    }

    [Fact]
    public void DeadDuelDeathJackoutAndTransitionStatesGuardDropAndPickup()
    {
        var client = MakeClient(90003, "LuggableGuard");
        var view = MakeGroundLuggableView();
        byte[] dropBody = { 0x01, 0x00, 0x01 };

        client.playerData.isDead = true;
        DataMining.Drop(client, dropBody);
        var deadDrop = DrainRpcs(client);
        Assert.Contains("You cannot drop luggables right now.", ConcatText(deadDrop));
        Assert.True(ContainsSlotReset(deadDrop, 1));
        Assert.True(DataMining.Use(client, view, 4, 7));
        Assert.Contains("You cannot pick up luggables right now.", ConcatText(DrainRpcs(client)));
        client.playerData.isDead = false;

        client.playerData.duelDeath = true;
        DataMining.Drop(client, dropBody);
        Assert.Contains("You cannot drop luggables right now.", ConcatText(DrainRpcs(client)));
        Assert.True(DataMining.Use(client, view, 4, 7));
        Assert.Contains("You cannot pick up luggables right now.", ConcatText(DrainRpcs(client)));
        client.playerData.duelDeath = false;

        client.playerData.isJackoutInProgress = true;
        DataMining.Drop(client, dropBody);
        Assert.Contains("You cannot drop luggables right now.", ConcatText(DrainRpcs(client)));
        Assert.True(DataMining.Use(client, view, 4, 7));
        Assert.Contains("You cannot pick up luggables right now.", ConcatText(DrainRpcs(client)));
        client.playerData.isJackoutInProgress = false;

        client.playerData.worldChangePending = true;
        DataMining.Drop(client, dropBody);
        Assert.True(DataMining.Use(client, view, 4, 7));
        Assert.Empty(DrainRpcs(client));
        client.playerData.worldChangePending = false;

        Assert.False(DataMining.Use(client, null, 4, 7));
        DataMining.Drop(null, dropBody);
    }
}
