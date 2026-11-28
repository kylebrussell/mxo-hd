using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Threading;
using hds;
using Xunit;

namespace hds.Tests;

[Collection("ConcentrationEnvironment")]
public class PerPlayerVisibilityFastPathTests
{
    private static WorldClient MakeClient(uint charId, uint district = 2)
    {
        var client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        typeof(WorldClient).GetField("<IsBot>k__BackingField", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(client, true);
        client.playerData = new ClientData();
        client.playerData.setCharID(charId);
        client.playerData.setEntityId(10000UL + charId);
        client.playerData.setDistrictId(district);
        client.playerData.setOnWorld(true);
        client.viewMan = new ViewManager();
        client.messageQueue = new MessageQueue();
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.Position.SetVector3d(0, 0, 0);
        client.LivenessClock = () => 0u;
        client.Alive = true;
        return client;
    }

    [Fact]
    public void CraftingSession_Check_SkipsLockWhenSessionIsNull()
    {
        WorldClient client = MakeClient(charId: 701);
        Assert.Null(client.playerData.craftingSession);

        bool entered = false;
        using var held = new ManualResetEventSlim();
        using var release = new ManualResetEventSlim();
        var blocker = new Thread(() =>
        {
            lock (client.playerData.craftingSync)
            {
                entered = true;
                held.Set();
                release.Wait(TimeSpan.FromSeconds(5));
            }
        });
        blocker.Start();
        Assert.True(held.Wait(TimeSpan.FromSeconds(2)));
        try
        {
            Assert.True(entered);
            // Must return immediately without contending on craftingSync.
            CraftingSession.Check(client);
        }
        finally
        {
            release.Set();
            blocker.Join();
        }
    }

    [Fact]
    public void DataMining_StartStopAndOnDisconnect_KeepActiveSearchCountExact()
    {
        WorldClient client = MakeClient(charId: 702);
        int beforeSearches = DataMining.TrackingCountsForTesting.Searches;

        try
        {
            uint locatorTool = 422; // Basic Data Node Locator
            DataMining.Start(client, locatorTool);
            Assert.True(DataMining.Searching(client));
            Assert.Equal(beforeSearches + 1, DataMining.TrackingCountsForTesting.Searches);

            Assert.True(DataMining.Stop(client));
            Assert.False(DataMining.Searching(client));
            Assert.Equal(beforeSearches, DataMining.TrackingCountsForTesting.Searches);

            DataMining.Start(client, locatorTool);
            Assert.Equal(beforeSearches + 1, DataMining.TrackingCountsForTesting.Searches);

            DataMining.OnDisconnect(client);
            Assert.False(DataMining.Searching(client));
            Assert.Equal(beforeSearches, DataMining.TrackingCountsForTesting.Searches);
        }
        finally
        {
            DataMining.OnDisconnect(client);
        }
    }

    [Fact]
    public void StealthShieldAbilities_ActiveMotionTrackingAndDisconnectCleanup()
    {
        WorldClient caster = MakeClient(charId: 703);
        WorldClient observer = MakeClient(charId: 704);
        int beforeCount = StealthShieldAbilities.ActiveMotionCountForTesting;

        try
        {
            // Idle fast-exit & non-allocating AfterSpawn must succeed without mutating count.
            StealthShieldAbilities.CheckObservers();
            StealthShieldAbilities.AfterSpawn(observer, caster, 4);
            Assert.Equal(beforeCount, StealthShieldAbilities.ActiveMotionCountForTesting);

            // PlayThrow registers active motion; ActionTaken clears it.
            StealthShieldAbilities.PlayThrow(caster, target: 99999UL, ability: StealthShieldAbilities.BullDog);
            Assert.Equal(beforeCount + 1, StealthShieldAbilities.ActiveMotionCountForTesting);

            StealthShieldAbilities.ActionTaken(caster);
            Assert.Equal(beforeCount, StealthShieldAbilities.ActiveMotionCountForTesting);

            // PlayThrow followed by disconnect clears active motion tracking too.
            StealthShieldAbilities.PlayThrow(caster, target: 99999UL, ability: StealthShieldAbilities.BullDog);
            Assert.Equal(beforeCount + 1, StealthShieldAbilities.ActiveMotionCountForTesting);

            StealthShieldAbilities.OnDisconnect(caster);
            Assert.Equal(beforeCount, StealthShieldAbilities.ActiveMotionCountForTesting);
        }
        finally
        {
            StealthShieldAbilities.OnDisconnect(caster);
        }
    }

    [Fact]
    public void CombatPresentation_CheckObservers_IdleFastExitIsSafe()
    {
        CombatPresentation.CheckObservers();
    }

    [Fact]
    public void PvpArchives_Check_DoesNotAllocateSessionOutsideArchiveAndAwayFromSenders()
    {
        WorldClient nonArchiveClient = MakeClient(charId: 705, district: 2);
        Assert.False(PvpArchives.HasSessionForTesting(nonArchiveClient));

        PvpArchives.Check(nonArchiveClient, 100.0);
        Assert.False(PvpArchives.HasSessionForTesting(nonArchiveClient));

        WorldClient farDistrict1Client = MakeClient(charId: 706, district: 1);
        farDistrict1Client.playerInstance.Position.SetVector3d(-999999, 0, -999999);
        Assert.False(PvpArchives.HasSessionForTesting(farDistrict1Client));

        PvpArchives.Check(farDistrict1Client, 100.0);
        Assert.False(PvpArchives.HasSessionForTesting(farDistrict1Client));
    }
}
