using hds;

namespace hds.Tests;

public class MobAggroTests
{
    [Fact]
    public void SuccessfulEscapeRestartsThePlayersRetryWindowForAllNearbyMobs()
    {
        var player = (WorldClient)System.Runtime.CompilerServices.RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        player.playerData = new ClientData { lastAggroAt = 10 };
        Assert.True(MobAggro.RetryReady(player, 30));
        MobAggro.DeferRetry(player, 30);
        Assert.False(MobAggro.RetryReady(player, 30));
        Assert.False(MobAggro.RetryReady(player, 30 + MobAggro.RetrySeconds - 0.01));
        Assert.True(MobAggro.RetryReady(player, 30 + MobAggro.RetrySeconds));
    }

    private static Mob Hostile(ushort level)
    {
        Mob mob = new Mob();
        mob.setLevel(level);
        return mob;
    }

    private static Mob Bell()
    {
        var mob = Hostile(6);
        mob.setName("Bell Madonna");
        mob.aggroKind = MobBehaviour.Classify(mob.getName(), "1");
        mob.setDistrict(1);
        return mob;
    }

    [Theory]
    [InlineData(1, 4, false)]
    [InlineData(3, 4, false)]
    [InlineData(6, 4, false)]
    [InlineData(7, 6, true)]
    [InlineData(8, 8, true)]
    [InlineData(9, 10, true)]
    [InlineData(10, 12, true)]
    public void StreetRadiusScalesWithConfiguredRange(int level, int parts, bool assists)
    {
        var bell = Bell();
        double limit = MobAggro.RangeUnits * parts / 12;
        Assert.True(MobAggro.WouldAttack(bell, limit - .01, level));
        Assert.False(MobAggro.WouldAttack(bell, limit + .01, level));
        Assert.Equal(assists, StreetEncounters.CanJoinFight(level));
    }

    [Fact]
    public void StreetDelayNeedsContinuousExposureToTheSameLivingOpponent()
    {
        var bell = Bell();
        StreetEncounters.Watch watch = default;
        for (double now = 0; now < 2; now += .5)
            Assert.False(watch.Ready(bell, 3, now, out watch));
        Assert.True(watch.Ready(bell, 3, 2, out _));
        Assert.False(watch.Ready(Bell(), 3, 2, out _));
        Assert.False(watch.Ready(bell, 3, 4, out _));
        Assert.True(watch.Ready(Bell(), 10, 4, out _));
        bell.setIsDead(true);
        bell.setIsDead(false);
        Assert.False(watch.Ready(bell, 3, 2, out _));
    }

    [Fact]
    public void AchanNorthRecoverySpotIsProtectedOnItsOwnFloorOnly()
    {
        var booth = HardlineNetwork.Get(1, 128);
        Assert.Equal("Richland.Achan (North)", booth.name);
        Assert.True(StreetEncounters.AtHardline(1, booth.spotX, booth.spotY, booth.spotZ));
        Assert.False(StreetEncounters.AtHardline(1, booth.spotX, booth.spotY + 400, booth.spotZ));
        Assert.False(StreetEncounters.AtHardline(1, booth.spotX, booth.spotY, booth.spotZ - 441));
        var bell = Bell();
        bell.setXPos(booth.spotX);
        bell.setYPos(booth.spotY);
        bell.setZPos(booth.spotZ - 100);
        Assert.False(StreetEncounters.Exposed(bell, 3, booth.spotX, booth.spotY, booth.spotZ));
        Assert.False(StreetEncounters.Exposed(bell, 3, booth.spotX, booth.spotY - 200, booth.spotZ - 425));
    }

    [Fact]
    public void MissionActorsAndSpecialEncountersKeepTheirOwnDetectionRange()
    {
        var mob = Bell();
        mob.missionInstance = 1;
        Assert.True(MobAggro.WouldAttack(mob, MobAggro.RangeUnits, 3));
        mob.missionInstance = 0;
        mob.setName("Corrupted");
        Assert.True(MobAggro.WouldAttack(mob, MobAggro.RangeUnits, 3));
        mob.setName("Zombie Rot");
        Assert.True(MobAggro.WouldAttack(mob, MobAggro.RangeUnits, 3));
    }

    [Fact]
    public void HostileNpcAttacksNearbyPlayersOfSimilarLevel()
    {
        Mob mob = Hostile(10);
        Assert.True(MobAggro.WouldAttack(mob, MobAggro.RangeUnits - 1, 12));
        Assert.False(MobAggro.WouldAttack(mob, MobAggro.RangeUnits + 1, 12));
        Assert.False(MobAggro.WouldAttack(mob, 100, 10 + MobAggro.LevelGap + 1)); // far above it
    }

    [Fact]
    public void FriendlyDeadUnspawnedOrBusyNpcsDontAttack()
    {
        Mob friendly = Hostile(10);
        friendly.isFriendly = true;
        Mob dead = Hostile(10);
        dead.setIsDead(true);
        Mob gone = Hostile(10);
        gone.setIsSpawned(false);
        Mob busy = Hostile(10);
        busy.setCombatTarget((WorldClient)System.Runtime.CompilerServices.RuntimeHelpers.GetUninitializedObject(typeof(WorldClient)));

        Assert.False(MobAggro.WouldAttack(friendly, 100, 10));
        Assert.False(MobAggro.WouldAttack(dead, 100, 10));
        Assert.False(MobAggro.WouldAttack(gone, 100, 10));
        Assert.False(MobAggro.WouldAttack(busy, 100, 10));
    }

    [Fact]
    public void RoundedStopPointStillCompletesTheMeleeApproach()
    {
        double rounded = Math.BitIncrement(MobAggro.MeleeDistanceUnits);
        Assert.True(MobAggro.ReachedMeleeDistance(rounded * rounded));

        double beyondArrival = MobAggro.MeleeDistanceUnits + .02;
        Assert.False(MobAggro.ReachedMeleeDistance(beyondArrival * beyondArrival));
    }

    [Fact]
    public void NpcStopsAtArmsLengthFacingThePlayer()
    {
        MobAggro.StopPoint(0, 0, 1000, 0, 150, out double x, out double z);
        Assert.Equal(150, x, 3);
        Assert.Equal(0, z, 3);

        // Already closer than that: stays put
        MobAggro.StopPoint(0, 0, 100, 0, 150, out x, out z);
        Assert.Equal(100, x, 3);

        Assert.Equal(0, MobAggro.YawTowards(0, 0, 0, 10));    // +z
        Assert.Equal(64, MobAggro.YawTowards(0, 0, 10, 0));   // +x, a quarter turn
        Assert.Equal(128, MobAggro.YawTowards(0, 0, 0, -10)); // -z
    }
}
