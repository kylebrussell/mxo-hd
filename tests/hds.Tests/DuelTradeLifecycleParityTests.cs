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
public class DuelTradeLifecycleParityTests
{
    private static readonly FieldInfo TradeSessionsField =
        typeof(TradeHandler).GetField("Sessions", BindingFlags.Static | BindingFlags.NonPublic)!;
    private static readonly FieldInfo DuelsField =
        typeof(DuelHandler).GetField("Duels", BindingFlags.Static | BindingFlags.NonPublic)!;
    private static readonly MethodInfo ValidateActiveSessionMethod =
        typeof(TradeHandler).GetMethod("ValidateActiveSession", BindingFlags.Static | BindingFlags.NonPublic)!;

    private static WorldClient MakeClient(uint charId, string handle, double x = 17000, uint districtId = 1)
    {
        var client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        var flags = BindingFlags.Instance | BindingFlags.NonPublic;
        typeof(WorldClient).GetField("lastFlushTick", flags)!.SetValue(client, long.MaxValue);
        typeof(WorldClient).GetField("lastUsedTime", flags)!.SetValue(client, TimeUtils.getUnixTimeUint32());
        typeof(WorldClient).GetField("<TransportFence>k__BackingField", flags)!.SetValue(client, new WorldSendFence());
        client.playerData = new ClientData();
        client.playerData.setCharID(charId);
        client.playerData.setEntityId(0x20000000ul + charId);
        client.playerData.setOnWorld(true);
        client.playerData.setDistrictId(districtId);
        client.playerData.isBot = true;
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.CharacterName.setValue(handle);
        client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(x, 495, 2300));
        client.viewMan = new ViewManager();
        client.messageQueue = new MessageQueue();
        client.Alive = true;
        return client;
    }

    [Fact]
    public void IsClientAvailableForDuel_RejectsActiveTradeAndJackout()
    {
        var client = MakeClient(94201, "DuelAvail");
        Assert.True(DuelHandler.IsClientAvailableForDuel(client));

        // Active emergency jackout makes player unavailable for duel.
        client.playerData.isJackoutInProgress = true;
        Assert.False(DuelHandler.IsClientAvailableForDuel(client));
        client.playerData.isJackoutInProgress = false;
        Assert.True(DuelHandler.IsClientAvailableForDuel(client));

        // Active Secure Trade makes player unavailable for duel.
        TradeHandler.StartBotTrade(client);
        try
        {
            Assert.False(DuelHandler.IsClientAvailableForDuel(client));
        }
        finally
        {
            TradeHandler.Abort(client, "test cleanup");
            ((System.Collections.IDictionary)TradeSessionsField.GetValue(null)!).Remove(client);
        }

        Assert.True(DuelHandler.IsClientAvailableForDuel(client));
    }

    [Fact]
    public void ValidateActiveTradeSession_AbortsOnActiveDuelOrJackout()
    {
        var alice = MakeClient(94211, "TradeValAlice", 17000);
        var bob = MakeClient(94212, "TradeValBob", 17120);

        Assert.Null(ValidateActiveSessionMethod.Invoke(null, new object[] { alice, bob }));

        // Active jackout on either side cancels active trade.
        bob.playerData.isJackoutInProgress = true;
        Assert.Equal("Trade cancelled: a participant is jacking out.",
            ValidateActiveSessionMethod.Invoke(null, new object[] { alice, bob }));
        bob.playerData.isJackoutInProgress = false;

        // Active duel (even before combat swings begin) cancels active trade as in-combat.
        var duels = (System.Collections.IDictionary)DuelsField.GetValue(null)!;
        var duel = new DuelHandler.Duel { Challenger = alice, Accepter = bob, ChallengerId = 0x2000, AccepterId = 0x2001 };
        duels[alice] = duel;
        duels[bob] = duel;
        try
        {
            Assert.Equal("Trade cancelled: a participant entered combat.",
                ValidateActiveSessionMethod.Invoke(null, new object[] { alice, bob }));
        }
        finally
        {
            duels.Remove(alice);
            duels.Remove(bob);
        }

        Assert.Null(ValidateActiveSessionMethod.Invoke(null, new object[] { alice, bob }));
    }
}
