using System;
using System.Collections;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Threading;
using hds;
using Xunit;

namespace hds.Tests;

[Collection("ConcentrationEnvironment")]
public class VisibilityCacheAndSteadyReconcileTests
{
    private static WorldClient MakeClient(uint charId, uint district = 1, double x = 0, double z = 0)
    {
        var client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        typeof(WorldClient).GetField("<IsBot>k__BackingField", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(client, true);
        client.playerData = new ClientData();
        client.playerData.setCharID(charId);
        client.playerData.setEntityId(50000UL + charId);
        client.playerData.setDistrictId(district);
        client.playerData.setOnWorld(true);
        client.viewMan = new ViewManager();
        client.messageQueue = new MessageQueue();
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.Position.SetVector3d(x, 0, z);
        client.LivenessClock = () => 0u;
        client.Alive = true;
        return client;
    }

    private static Mob MakeMob(ulong entityId, ushort district, double x, double z)
    {
        var mob = new Mob();
        mob.setEntityId(entityId);
        mob.setDistrict(district);
        mob.setXPos(x);
        mob.setYPos(0);
        mob.setZPos(z);
        mob.setIsSpawned(true);
        mob.setIsDead(false);
        return mob;
    }

    [Fact]
    public void MobVisibilityCache_VersionedMembershipAndDirtyQueue_TracksMutationsWithoutFullRebuild()
    {
        ArrayList savedMobs = WorldServer.mobs;
        var cache = new WorldThreads.MobVisibilityCache();
        var mobA = MakeMob(900101, district: 1, x: 100, z: 100);
        var mobB = MakeMob(900102, district: 1, x: 200, z: 200);

        lock (WorldServer.mobs.SyncRoot)
        {
            WorldServer.mobs.Add(mobA);
            WorldServer.mobs.Add(mobB);
        }

        try
        {
            cache.UpdateFromWorld();
            int genAfterFirst = cache.Generation;
            Assert.NotEqual(0, genAfterFirst);
            Assert.Equal(genAfterFirst, mobA.WorldCacheGeneration);
            Assert.Equal(genAfterFirst, mobB.WorldCacheGeneration);
            Assert.True(mobA.VisibilityCacheIndex >= 0);
            Assert.Same(mobA, cache.Mobs[mobA.VisibilityCacheIndex]);

            // Moving mobA across cells and updating dead/spawned state must refresh in place without rebuilding.
            mobA.setXPos(12000);
            mobA.setZPos(12000);
            mobA.setIsDead(true);
            cache.UpdateFromWorld();

            Assert.Equal(genAfterFirst, cache.Generation);
            ref readonly WorldThreads.MobEntry entryA = ref cache.Entries[mobA.VisibilityCacheIndex];
            Assert.Equal(12000f, entryA.X);
            Assert.Equal(12000f, entryA.Z);
            Assert.False(entryA.CanIntroduce);

            // Adding another mob bumps WorldServer.mobs membership version and triggers a Rebuild with a new Generation.
            var mobC = MakeMob(900103, district: 1, x: 300, z: 300);
            lock (WorldServer.mobs.SyncRoot) WorldServer.mobs.Add(mobC);
            try
            {
                cache.UpdateFromWorld();
                Assert.NotEqual(genAfterFirst, cache.Generation);
                Assert.Equal(cache.Generation, mobC.WorldCacheGeneration);
            }
            finally
            {
                lock (WorldServer.mobs.SyncRoot) WorldServer.mobs.Remove(mobC);
            }
        }
        finally
        {
            lock (WorldServer.mobs.SyncRoot)
            {
                WorldServer.mobs.Remove(mobA);
                WorldServer.mobs.Remove(mobB);
            }
            WorldServer.mobs = savedMobs;
        }
    }

    [Fact]
    public void ReconcileMobViewsAndCollectVisibleMobs_CacheMobRefAndDeduplicateIntoList()
    {
        var viewerA = MakeClient(801);
        var viewerB = MakeClient(802);
        var mob = MakeMob(900201, district: 1, x: 50, z: 50);
        mob.WorldCacheGeneration = 42;
        var mobsByEntity = new Dictionary<ulong, Mob> { [mob.getEntityId()] = mob };

        var toSpawn = new List<(Mob, ClientView)>();
        var pets = new List<(Mob, ClientView)>();
        var toDelete = new List<(ClientView, Mob)>();
        var empty = new List<Mob>();
        var nearby = new List<Mob> { mob };

        viewerA.viewMan.ReconcileMobViews(1, empty, nearby, mobsByEntity, toSpawn, pets, toDelete, worldCacheGeneration: 42);
        Assert.Single(toSpawn);
        ClientView viewA = toSpawn[0].Item2;
        viewA.viewCreated = true;
        Assert.Same(mob, viewA.MobRef);

        viewerB.viewMan.ReconcileMobViews(1, empty, nearby, mobsByEntity, toSpawn, pets, toDelete, worldCacheGeneration: 42);
        ClientView viewB = toSpawn[0].Item2;
        viewB.viewCreated = true;
        Assert.Same(mob, viewB.MobRef);

        // CollectVisibleMobs with worldCacheGeneration=42 resolves via view.MobRef and deduplicates across viewers.
        var visible = new List<Mob>();
        var selected = new HashSet<Mob>();
        long passId = 7777;
        viewerA.viewMan.CollectVisibleMobs(mobsByEntity, worldCacheGeneration: 42, districtId: 1, isDead: false,
            targetView: viewA.ViewID, targetSpawn: (ushort)viewA.spawnId, passId, visible, selected);
        viewerB.viewMan.CollectVisibleMobs(mobsByEntity, worldCacheGeneration: 42, districtId: 1, isDead: false,
            targetView: 0, targetSpawn: 0, passId, visible, selected);

        Assert.Single(visible);
        Assert.Same(mob, visible[0]);
        Assert.Contains(mob, selected);

        // Stale generation skips removed mob without touching mobsByEntity.
        visible.Clear();
        viewerA.viewMan.CollectVisibleMobs(mobsByEntity, worldCacheGeneration: 43, districtId: 1, isDead: false,
            targetView: 0, targetSpawn: 0, passId + 1, visible, selected);
        Assert.Empty(visible);
    }

    [Fact]
    public void SteadyStatePlayerReconcile_SkipsViewLockWhenPeerSetUnchangedAndReactsToLeaveOrClear()
    {
        var c1 = MakeClient(811, district: 1, x: 100, z: 100);
        var c2 = MakeClient(812, district: 1, x: 200, z: 100);
        c1.viewMan.addView(c2.playerData.getEntityId(), 12).viewCreated = true;
        c2.viewMan.addView(c1.playerData.getEntityId(), 12).viewCreated = true;
        var clients = new List<WorldClient> { c1, c2 };

        // Pass 1 reconciles created views and marks both clients settled.
        WorldThreads.CheckPlayerViews(clients, WorldThreads.BuildClientGrids(clients), WorldThreads.BuildClientByEntity(clients));
        Assert.True(c1.LastAllPlayersSettled);
        Assert.True(c2.LastAllPlayersSettled);

        // Move both clients slightly (staying in range): steady-state fast path must not require viewMan.views lock.
        c1.playerInstance.Position.SetVector3d(110, 0, 105);
        c2.playerInstance.Position.SetVector3d(210, 0, 105);
        using var held = new ManualResetEventSlim();
        using var release = new ManualResetEventSlim();
        var blocker = new Thread(() =>
        {
            lock (c1.viewMan.views)
            {
                held.Set();
                release.Wait(TimeSpan.FromSeconds(5));
            }
        });
        blocker.Start();
        Assert.True(held.Wait(TimeSpan.FromSeconds(2)));
        try
        {
            WorldThreads.CheckPlayerViews(clients, WorldThreads.BuildClientGrids(clients), WorldThreads.BuildClientByEntity(clients));
        }
        finally
        {
            release.Set();
            blocker.Join();
        }

        // Moving c2 out of range must immediately bypass the steady-state cache and delete c1's view of c2.
        c2.playerInstance.Position.SetVector3d(50000, 0, 50000);
        WorldThreads.CheckPlayerViews(clients, WorldThreads.BuildClientGrids(clients), WorldThreads.BuildClientByEntity(clients));
        Assert.Null(c1.viewMan.FindViewForEntity(c2.playerData.getEntityId()));

        // Re-seeding c2 in range + clearing c1's views bumps VersionLockFree so steady-state cache is invalidated.
        c2.playerInstance.Position.SetVector3d(120, 0, 105);
        c1.viewMan.addView(c2.playerData.getEntityId(), 12).viewCreated = true;
        c2.viewMan.addView(c1.playerData.getEntityId(), 12).viewCreated = true;
        WorldThreads.CheckPlayerViews(clients, WorldThreads.BuildClientGrids(clients), WorldThreads.BuildClientByEntity(clients));
        Assert.True(c1.LastAllPlayersSettled);
        long verBeforeClear = c1.viewMan.VersionLockFree;
        c1.viewMan.Clear();
        Assert.NotEqual(verBeforeClear, c1.viewMan.VersionLockFree);

        // Disconnect cleanup clears all steady-state caches.
        c1.CleanupOnDisconnect();
        Assert.Null(c1.LastVisiblePlayerEntities);
        Assert.False(c1.LastAllPlayersSettled);
        Assert.Null(c1.LastVisibleIntroducibleMobs);
        Assert.Null(c1.LastVisibleNonIntroducibleMobs);
        Assert.False(c1.LastAllMobsSettled);
    }

    [Fact]
    public void MobVisibilityCache_DirtyQueueOverflow_FallsBackAndStillTracksLaterMutations()
    {
        var saved = new ArrayList();
        lock (WorldServer.mobs.SyncRoot)
        {
            saved.AddRange(WorldServer.mobs);
            WorldServer.mobs.Clear();
        }

        const int totalMobs = 4200;
        var mobs = new List<Mob>(totalMobs);
        try
        {
            lock (WorldServer.mobs.SyncRoot)
            {
                for (int i = 0; i < totalMobs; i++)
                {
                    var m = MakeMob(950000UL + (ulong)i, district: 1, x: i, z: 0);
                    mobs.Add(m);
                    WorldServer.mobs.Add(m);
                }
            }

            var cache = new WorldThreads.MobVisibilityCache();
            cache.UpdateFromWorld();
            int gen = cache.Generation;

            // Mutate all 4,200 mobs to overflow the 4,096 dirty queue; fallback scan must catch all of them.
            for (int i = 0; i < totalMobs; i++)
            {
                mobs[i].setXPos(i + 100);
            }
            cache.UpdateFromWorld();
            Assert.Equal(gen, cache.Generation);
            Assert.Equal(4299f, cache.Entries[totalMobs - 1].X);

            // Mutate the last mob again (the one that hit overflow): its visibilityDirtyQueued must NOT be stuck at 1!
            mobs[totalMobs - 1].setXPos(9999);
            cache.UpdateFromWorld();
            Assert.Equal(9999f, cache.Entries[totalMobs - 1].X);
        }
        finally
        {
            lock (WorldServer.mobs.SyncRoot)
            {
                WorldServer.mobs.Clear();
                WorldServer.mobs.AddRange(saved);
            }
        }
    }

    [Fact]
    public void MobAggroAndCombatManager_IdleClientDoesNotAllocateCombatHandler()
    {
        var idle = MakeClient(821, district: 1, x: 5000, z: 5000);
        try
        {
            Assert.Null(CombatManager.FindHandler(idle));
            Assert.False(MobAggro.HasActiveNpcFight(idle));
            Assert.Null(CombatManager.FindHandler(idle));

            var farMob = MakeMob(900301, district: 1, x: 9000, z: 9000);
            var grid = new SpatialGrid<Mob>(5000f);
            grid.Add(9000f, 9000f, farMob);
            var grids = new Dictionary<ushort, SpatialGrid<Mob>> { [1] = grid };

            MobAggro.Check(new List<WorldClient> { idle }, grids);
            Assert.Null(CombatManager.FindHandler(idle));
            Assert.False(MobMotion.Chasing(farMob));
            Assert.False(MobMotion.HoldingFor(farMob, idle));
        }
        finally
        {
            CombatManager.RemoveClient(idle);
        }
    }
}
