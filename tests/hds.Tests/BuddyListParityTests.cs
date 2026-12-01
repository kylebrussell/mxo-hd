using System;
using System.Reflection;
using System.Runtime.CompilerServices;
using hds;
using Xunit;

namespace hds.Tests;

public class BuddyListParityTests
{
    private static WorldClient MakeClient(uint charId, string handle, bool alive = true, bool onWorld = false,
        bool udpEstablished = true, uint districtId = 1, bool buddyListSent = false,
        bool buddyPresenceAnnounced = false, bool worldChangePending = false, bool shutdown = false,
        bool isBot = false)
    {
        var client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        typeof(WorldClient).GetField("<TransportFence>k__BackingField", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, new WorldSendFence());
        typeof(WorldClient).GetField("<IsBot>k__BackingField", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, isBot);
        typeof(WorldClient).GetField("lastFlushTick", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, long.MaxValue);
        typeof(WorldClient).GetField("lastUsedTime", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, TimeUtils.getUnixTimeUint32());
        client.playerData = new ClientData { isBot = isBot };
        client.playerData.setCharID(charId);
        client.playerData.setOnWorld(onWorld);
        client.playerData.setUDPSessionEstablished(udpEstablished);
        client.playerData.setDistrictId(districtId);
        client.playerData.buddyListSent = buddyListSent;
        client.playerData.buddyPresenceAnnounced = buddyPresenceAnnounced;
        client.playerData.worldChangePending = worldChangePending;
        client.playerData.setRPCShutDown(shutdown);
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.CharacterName.setValue(handle);
        client.messageQueue = new MessageQueue();
        client.viewMan = new ViewManager();
        client.Alive = alive;
        return client;
    }

    [Fact]
    public void ExtractHandleStripsAnyServerPrefixAndWhitespace()
    {
        Assert.Equal("QAFriend", BuddylistHandler.ExtractHandle("SOE+MXO+Recursion+QAFriend"));
        Assert.Equal("QAFriend", BuddylistHandler.ExtractHandle("SOE+MXO+Vector-Hostile+QAFriend"));
        Assert.Equal("qafriend", BuddylistHandler.ExtractHandle("  qafriend\0 "));
        Assert.Equal("", BuddylistHandler.ExtractHandle(""));
        Assert.Equal("", BuddylistHandler.ExtractHandle(null));
    }

    [Fact]
    public void IsOnlineForBuddyIncludesLoadingAreaAndWorldChangeButExcludesPreLoginAndQuitting()
    {
        // In-district player
        Assert.True(BuddylistHandler.IsOnlineForBuddy(MakeClient(10, "MaraPlayer", onWorld: true)));
        // Sitting in Loading Area (getOnWorld() stays false in LA, DistrictIsLA() == true)
        Assert.True(BuddylistHandler.IsOnlineForBuddy(MakeClient(11, "LaPlayer", onWorld: false, districtId: 0x0385)));
        // Mid-hardline world change after initial presence announcement
        Assert.True(BuddylistHandler.IsOnlineForBuddy(MakeClient(12, "HardlinePlayer", onWorld: false,
            buddyPresenceAnnounced: true, worldChangePending: true)));
        // Quitting (ReleaseAfterQuit sets Alive=false before ViewVisibleThread reaps)
        Assert.False(BuddylistHandler.IsOnlineForBuddy(MakeClient(13, "Quitting", alive: false, onWorld: true, buddyPresenceAnnounced: true)));
        Assert.False(BuddylistHandler.IsOnlineForBuddy(MakeClient(14, "ShuttingDown", onWorld: true, buddyPresenceAnnounced: true, shutdown: true)));
        // Pre-login shell (charId=0 or not yet on world / LA / announced)
        Assert.False(BuddylistHandler.IsOnlineForBuddy(MakeClient(0, "Shell", onWorld: false)));
        Assert.False(BuddylistHandler.IsOnlineForBuddy(MakeClient(15, "PreLoad", onWorld: false, udpEstablished: false)));
    }

    [Fact]
    public void CanReceiveBuddyPresenceAllowsLoadingAreaAndDefersDuringWorldChangePending()
    {
        var inDistrict = MakeClient(20, "DistrictWatcher", onWorld: true, buddyListSent: true);
        Assert.True(BuddylistHandler.CanReceiveBuddyPresence(inDistrict));
        Assert.False(BuddylistHandler.ShouldDeferBuddyPresence(inDistrict));

        // Loading Area player with buddy list already sent receives live 80 de / 80 df
        var inLa = MakeClient(21, "LaWatcher", onWorld: false, districtId: 0x0385, buddyListSent: true);
        Assert.True(BuddylistHandler.CanReceiveBuddyPresence(inLa));
        Assert.False(BuddylistHandler.ShouldDeferBuddyPresence(inLa));

        // Mid-world-change watcher defers instead of losing the RPC across ForgetSentRpcs
        var transitioning = MakeClient(22, "TransitionWatcher", onWorld: false, buddyListSent: true, worldChangePending: true);
        Assert.False(BuddylistHandler.CanReceiveBuddyPresence(transitioning));
        Assert.True(BuddylistHandler.ShouldDeferBuddyPresence(transitioning));

        // Bot never receives or defers presence RPCs
        var bot = MakeClient(23, "BotWatcher", onWorld: true, buddyListSent: true, isBot: true);
        Assert.False(BuddylistHandler.CanReceiveBuddyPresence(bot));
        Assert.False(BuddylistHandler.ShouldDeferBuddyPresence(bot));
    }

    [Fact]
    public void DeliverOrDeferPresenceBuffersAcrossWorldResetAndFlushesCleanly()
    {
        var watcher = MakeClient(30, "Watcher", onWorld: false, districtId: 0x0385, buddyListSent: true, worldChangePending: true);
        byte[] offlineRpc = SocialPackets.FriendOffline("SOE+MXO+Recursion+QAFriend");
        byte[] onlineRpc = SocialPackets.FriendOnline("SOE+MXO+Recursion+QAFriend");

        BuddylistHandler.DeliverOrDeferPresence(watcher, offlineRpc);
        BuddylistHandler.DeliverOrDeferPresence(watcher, onlineRpc);

        Assert.NotNull(watcher.playerData.deferredBuddyPresence);
        Assert.Equal(2, watcher.playerData.deferredBuddyPresence.Count);
        Assert.Empty(watcher.messageQueue.RPCMessagesQueue);

        // Simulate 81 08 world reset clearing worldChangePending before flushing deferred notices
        watcher.playerData.worldChangePending = false;
        BuddylistHandler.FlushDeferredPresence(watcher);

        Assert.Null(watcher.playerData.deferredBuddyPresence);
        Assert.Equal(2, watcher.messageQueue.RPCMessagesQueue.Count);
    }

    [Fact]
    public void AnnounceOfflineIfAnnouncedSkipsUnannouncedClients()
    {
        var unannounced = MakeClient(40, "NeverLoaded", onWorld: false, buddyPresenceAnnounced: false);
        // Does not touch Store.dbManager / Store.world when buddyPresenceAnnounced is false.
        BuddylistHandler.AnnounceOfflineIfAnnounced(unannounced);
        Assert.False(unannounced.playerData.buddyPresenceAnnounced);
    }
}
