using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using hds;
using hds.shared;
using Xunit;

namespace hds.Tests;

[Collection("DelayedActions")]
public class TradeLifecycleParityTests
{
    private static WorldClient MakePlayer(uint charId, double x = 17000, double y = 495, double z = 2300, uint districtId = 1u, bool alive = true, bool onWorld = true)
    {
        var client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        client.Alive = alive;
        client.playerData = new ClientData();
        client.messageQueue = new MessageQueue();
        client.playerData.setCharID(charId);
        client.playerData.setOnWorld(onWorld);
        client.playerData.setDistrictId(districtId);
        client.playerData.setInfo(500);
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.CharacterName.setValue("TradeUser" + charId);
        client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(x, y, z));
        // This client has no transport. Keep RPCs queued for assertions even if the test is descheduled.
        typeof(WorldClient).GetField("lastFlushTick", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, long.MaxValue);
        typeof(WorldClient).GetField("lastUsedTime", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, TimeUtils.getUnixTimeUint32());
        return client;
    }

    private static void RegisterActiveSession(WorldClient requester, WorldClient target)
    {
        var sessionsField = typeof(TradeHandler).GetField("Sessions", BindingFlags.Static | BindingFlags.NonPublic)!;
        var countField = typeof(TradeHandler).GetField("activeSessionCount", BindingFlags.Static | BindingFlags.NonPublic)!;
        var lockField = typeof(TradeHandler).GetField("TradeLock", BindingFlags.Static | BindingFlags.NonPublic)!;
        object sync = lockField.GetValue(null)!;
        var sessions = (Dictionary<WorldClient, TradeSession>)sessionsField.GetValue(null)!;
        lock (sync)
        {
            var session = new TradeSession(requester, target);
            sessions[requester] = session;
            sessions[target] = session;
            countField.SetValue(null, sessions.Count);
        }
    }

    private static bool HasStatusAborted(WorldClient client)
    {
        byte[] expected = TradePackets.BuildStatus(TradePackets.StatusAborted);
        foreach (object item in client.messageQueue.RPCMessagesQueue)
        {
            byte[] content = ((SequencedMessage)item).content;
            if (content.Length == expected.Length + 1 && content.AsSpan(1).SequenceEqual(expected))
                return true;
        }
        return false;
    }

    [Fact]
    public void OnPositionChanged_AbortsForBothParticipantsWhenMovingBeyondMaxDistance()
    {
        var a = MakePlayer(601, x: 17000);
        var b = MakePlayer(602, x: 17120);
        RegisterActiveSession(a, b);
        try
        {
            // Moving within 30 m keeps trade active.
            b.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(18500, 495, 2300));
            TradeHandler.OnPositionChanged(b);
            Assert.False(HasStatusAborted(a));
            Assert.False(HasStatusAborted(b));

            // Moving 40 m away (> 30 m MaxDistanceMetres) aborts for BOTH sides.
            b.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(21100, 495, 2300));
            TradeHandler.OnPositionChanged(b);
            Assert.True(HasStatusAborted(a));
            Assert.True(HasStatusAborted(b));
        }
        finally
        {
            TradeHandler.Abort(a);
            TradeHandler.Abort(b);
        }
    }

    [Fact]
    public void Abort_NotifiesBothConnectedParticipantsAndSkipsDisconnectedSide()
    {
        // Both connected (e.g., combat start or duel defeat): both get 81 87 StatusAborted.
        var a = MakePlayer(603);
        var b = MakePlayer(604);
        RegisterActiveSession(a, b);
        TradeHandler.Abort(a, "Trade cancelled: a participant entered combat.");
        Assert.True(HasStatusAborted(a));
        Assert.True(HasStatusAborted(b));

        // Disconnected leaver: only connected partner gets 81 87 StatusAborted.
        var c = MakePlayer(605, alive: false, onWorld: false);
        var d = MakePlayer(606);
        RegisterActiveSession(c, d);
        TradeHandler.Abort(c);
        Assert.False(HasStatusAborted(c));
        Assert.True(HasStatusAborted(d));
    }

    [Fact]
    public void ProcessAction_AbortsWhenParticipantIsDeadInCombatOrOutOfRange()
    {
        var previous = Store.currentClient;
        try
        {
            var a = MakePlayer(607, x: 17000);
            var b = MakePlayer(608, x: 17120);
            RegisterActiveSession(a, b);
            b.playerData.duelDeath = true;

            Store.currentClient = a;
            byte[] accept = new byte[8];
            accept[0] = TradeRequests.ActionAccept;
            new TradeHandler().ProcessAction(ref accept);

            Assert.True(HasStatusAborted(a));
            Assert.True(HasStatusAborted(b));
        }
        finally
        {
            Store.currentClient = previous;
        }
    }
}
