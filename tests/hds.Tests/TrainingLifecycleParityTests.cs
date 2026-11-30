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
public class TrainingLifecycleParityTests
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

    private static byte[] MakeUpgradeBody(ushort ability, ushort slot, byte levels = 1)
    {
        byte[] body = new byte[5];
        BitConverter.GetBytes(ability).CopyTo(body, 0);
        BitConverter.GetBytes(slot).CopyTo(body, 2);
        body[4] = levels;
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

    private static bool ContainsTrainingFailure(IEnumerable<byte[]> rpcs, ushort ability)
    {
        byte[] expected = ServerPackets.BuildAbilityUpgraded(ability, 0, AbilityTraining.FailureStatus);
        return rpcs.Any(r => r.SequenceEqual(expected));
    }

    [Fact]
    public void GetTrainingRefusalCoversTradeDeadDuelDeathJackoutAndTransitions()
    {
        var client = MakeClient(92001, "TrainState");
        Assert.Null(AbilityTraining.GetTrainingRefusal(client, out bool ignore));
        Assert.False(ignore);

        TradeHandler.StartBotTrade(client);
        try
        {
            Assert.Equal("You cannot train abilities while trading.",
                AbilityTraining.GetTrainingRefusal(client, out ignore));
            Assert.False(ignore);
        }
        finally
        {
            TradeHandler.Abort(client, "test cleanup");
            var sessions = (System.Collections.IDictionary)SessionsField.GetValue(null)!;
            sessions.Remove(client);
        }

        client.playerData.isDead = true;
        Assert.Equal("You cannot train abilities right now.",
            AbilityTraining.GetTrainingRefusal(client, out ignore));
        Assert.False(ignore);
        client.playerData.isDead = false;

        client.playerData.duelDeath = true;
        Assert.Equal("You cannot train abilities right now.",
            AbilityTraining.GetTrainingRefusal(client, out ignore));
        Assert.False(ignore);
        client.playerData.duelDeath = false;

        client.playerData.isJackoutInProgress = true;
        Assert.Equal("You cannot train abilities right now.",
            AbilityTraining.GetTrainingRefusal(client, out ignore));
        Assert.False(ignore);
        client.playerData.isJackoutInProgress = false;

        client.playerData.worldChangePending = true;
        Assert.Null(AbilityTraining.GetTrainingRefusal(client, out ignore));
        Assert.True(ignore);
        client.playerData.worldChangePending = false;

        client.playerData.waitForRPCShutDown = true;
        Assert.Null(AbilityTraining.GetTrainingRefusal(client, out ignore));
        Assert.True(ignore);
        client.playerData.waitForRPCShutDown = false;

        client.playerData.setOnWorld(false);
        Assert.Null(AbilityTraining.GetTrainingRefusal(client, out ignore));
        Assert.True(ignore);
        client.playerData.setOnWorld(true);

        Assert.Null(AbilityTraining.GetTrainingRefusal(null, out ignore));
        Assert.True(ignore);
    }

    [Fact]
    public void ActiveTradeBlocksAbilityTrainingWithFailureStatusWithoutTouchingDb()
    {
        var client = MakeClient(92002, "TrainTrader");
        byte[] body = MakeUpgradeBody(52, 308, 1);

        TradeHandler.StartBotTrade(client);
        try
        {
            DrainRpcs(client);

            AbilityTraining.Handle(client, body);
            var rpcs = DrainRpcs(client);
            Assert.Contains("You cannot train abilities while trading.", ConcatText(rpcs));
            Assert.True(ContainsTrainingFailure(rpcs, 52), "Refused training emits 80 b8 failure status");
            Assert.DoesNotContain(rpcs, r => r.Length >= 2 && r[0] == 0x80 && (r[1] == 0xe4 || r[1] == 0xe7));
        }
        finally
        {
            TradeHandler.Abort(client, "test cleanup");
            var sessions = (System.Collections.IDictionary)SessionsField.GetValue(null)!;
            sessions.Remove(client);
        }
    }

    [Fact]
    public void DeadDuelDeathJackoutAndTransitionStatesGuardAbilityTraining()
    {
        var client = MakeClient(92003, "TrainGuard");
        byte[] body = MakeUpgradeBody(52, 308, 1);

        client.playerData.isDead = true;
        AbilityTraining.Handle(client, body);
        var deadRpcs = DrainRpcs(client);
        Assert.Contains("You cannot train abilities right now.", ConcatText(deadRpcs));
        Assert.True(ContainsTrainingFailure(deadRpcs, 52));
        client.playerData.isDead = false;

        client.playerData.duelDeath = true;
        AbilityTraining.Handle(client, body);
        var duelRpcs = DrainRpcs(client);
        Assert.Contains("You cannot train abilities right now.", ConcatText(duelRpcs));
        Assert.True(ContainsTrainingFailure(duelRpcs, 52));
        client.playerData.duelDeath = false;

        client.playerData.isJackoutInProgress = true;
        AbilityTraining.Handle(client, body);
        var jackoutRpcs = DrainRpcs(client);
        Assert.Contains("You cannot train abilities right now.", ConcatText(jackoutRpcs));
        Assert.True(ContainsTrainingFailure(jackoutRpcs, 52));
        client.playerData.isJackoutInProgress = false;

        client.playerData.worldChangePending = true;
        AbilityTraining.Handle(client, body);
        Assert.Empty(DrainRpcs(client));
        client.playerData.worldChangePending = false;

        AbilityTraining.Handle(null, body);
    }
}
