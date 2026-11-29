using System;
using System.Reflection;
using System.Runtime.CompilerServices;
using hds;
using hds.shared;
using Xunit;

namespace hds.Tests;

public class HardlineTeleportParityTests
{
    private static WorldClient MakePlayer(uint charId, uint districtId = 1u, bool onWorld = true)
    {
        var client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        client.Alive = true;
        client.playerData = new ClientData();
        client.messageQueue = new MessageQueue();
        client.playerData.setCharID(charId);
        client.playerData.setOnWorld(onWorld);
        client.playerData.setDistrictId(districtId);
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.CharacterName.setValue("TeleportTester" + charId);
        client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(7800, 95, 13795));
        typeof(WorldClient).GetField("lastFlushTick", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, Environment.TickCount64);
        typeof(WorldClient).GetField("lastUsedTime", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, TimeUtils.getUnixTimeUint32());
        return client;
    }

    [Fact]
    public void CanStartHardlineTeleport_EnforcesWorldLifePendingAndCombatGuards()
    {
        Assert.False(TeleportHandler.CanStartHardlineTeleport(null));

        var player = MakePlayer(501);
        Assert.True(TeleportHandler.CanStartHardlineTeleport(player));

        player.playerData.setOnWorld(false);
        Assert.False(TeleportHandler.CanStartHardlineTeleport(player));
        player.playerData.setOnWorld(true);

        player.playerData.setDistrictId((uint)MxOLocations.LA);
        Assert.False(TeleportHandler.CanStartHardlineTeleport(player));
        player.playerData.setDistrictId(1u);

        player.playerData.isDead = true;
        Assert.False(TeleportHandler.CanStartHardlineTeleport(player));
        player.playerData.isDead = false;

        player.playerData.duelDeath = true;
        Assert.False(TeleportHandler.CanStartHardlineTeleport(player));
        player.playerData.duelDeath = false;

        player.playerData.worldChangePending = true;
        Assert.False(TeleportHandler.CanStartHardlineTeleport(player));
        player.playerData.worldChangePending = false;

        player.playerData.setRPCShutDown(true);
        Assert.False(TeleportHandler.CanStartHardlineTeleport(player));
        player.playerData.setRPCShutDown(false);

        var combat = CombatManager.GetHandler(player);
        combat.isCombatRunning = true;
        Assert.False(TeleportHandler.CanStartHardlineTeleport(player));
        combat.isCombatRunning = false;

        Assert.True(TeleportHandler.CanStartHardlineTeleport(player));
    }

    [Fact]
    public void ProcessHardlineTeleport_RejectsInvalidStatesWithoutQueueingResetOrModal()
    {
        var previous = Store.currentClient;
        try
        {
            var handler = new TeleportHandler();
            var player = MakePlayer(502);
            Store.currentClient = player;

            byte[] validSized = new byte[16];
            BitConverter.GetBytes(49u).CopyTo(validSized, 0);
            BitConverter.GetBytes(1u).CopyTo(validSized, 4);
            BitConverter.GetBytes(7u).CopyTo(validSized, 8);
            BitConverter.GetBytes(2u).CopyTo(validSized, 12);

            player.playerData.isDead = true;
            handler.processHardlineTeleport(ref validSized);
            Assert.Empty(player.messageQueue.RPCMessagesQueue);
            Assert.False(player.playerData.worldChangePending);
            player.playerData.isDead = false;

            player.playerData.worldChangePending = true;
            handler.processHardlineTeleport(ref validSized);
            Assert.Empty(player.messageQueue.RPCMessagesQueue);
            player.playerData.worldChangePending = false;

            byte[] shortPacket = new byte[8];
            handler.processHardlineTeleport(ref shortPacket);
            Assert.Empty(player.messageQueue.RPCMessagesQueue);
            Assert.False(player.playerData.worldChangePending);
        }
        finally
        {
            Store.currentClient = previous;
        }
    }

    [Fact]
    public void ProcessLoadingAreaHardline_RejectsNonLaPendingAndShortPackets()
    {
        var previous = Store.currentClient;
        try
        {
            var handler = new TeleportHandler();
            var player = MakePlayer(503, districtId: 1u);
            Store.currentClient = player;

            byte[] pick = new byte[8];
            BitConverter.GetBytes(1u).CopyTo(pick, 0);
            BitConverter.GetBytes(49u).CopyTo(pick, 4);

            // Not in LA -> ignored.
            handler.ProcessLoadingAreaHardline(ref pick);
            Assert.Empty(player.messageQueue.RPCMessagesQueue);
            Assert.False(player.playerData.worldChangePending);

            // In LA but already pending -> ignored.
            player.playerData.setDistrictId((uint)MxOLocations.LA);
            player.playerData.worldChangePending = true;
            handler.ProcessLoadingAreaHardline(ref pick);
            Assert.Empty(player.messageQueue.RPCMessagesQueue);

            // Short packet -> ignored.
            player.playerData.worldChangePending = false;
            byte[] shortPacket = new byte[4];
            handler.ProcessLoadingAreaHardline(ref shortPacket);
            Assert.Empty(player.messageQueue.RPCMessagesQueue);
            Assert.False(player.playerData.worldChangePending);
        }
        finally
        {
            Store.currentClient = previous;
        }
    }
}
