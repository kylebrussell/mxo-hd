using System.Text.Json;
using hds;

namespace hds.Tests;

public class MissionAlarmAggroTests
{
    [Fact]
    public void MissionAlarmArrivalHostileWouldAttackAcrossFloorAndIgnoresLevelGap()
    {
        Mob ordinary = new Mob();
        ordinary.setLevel(10);
        Assert.False(MobAggro.WouldAttack(ordinary, MobAggro.RangeUnits + 200, 10));
        Assert.False(MobAggro.WouldAttack(ordinary, 100, 50));

        Mob alarm = new Mob
        {
            missionInstance = 47,
            missionAlarmArrival = true,
            aggroKind = MobAggroKind.Unfiltered
        };
        alarm.setLevel(10);

        Assert.True(MobAggro.WouldAttack(alarm, MobAggro.RangeUnits + 400, 10));
        Assert.True(MobAggro.WouldAttack(alarm, MobAggro.AlarmRangeUnits - 1, 50));
        Assert.False(MobAggro.WouldAttack(alarm, MobAggro.AlarmRangeUnits + 1, 50));

        Mob passiveAlarm = new Mob
        {
            missionInstance = 47,
            missionAlarmArrival = true,
            aggroKind = MobAggroKind.Passive
        };
        passiveAlarm.setLevel(10);
        Assert.False(MobAggro.WouldAttack(passiveAlarm, 100, 10));

        Mob friendlyAlarm = new Mob
        {
            missionInstance = 47,
            missionAlarmArrival = true,
            isFriendly = true
        };
        friendlyAlarm.setLevel(10);
        Assert.False(MobAggro.WouldAttack(friendlyAlarm, 100, 10));
    }

    [Fact]
    public void HostileMissionNpcCanPursueWithoutBecomingOrdinaryWanderer()
    {
        Mob hostileMission = new Mob { missionInstance = 47, isFriendly = false };
        Assert.False(MobMotion.Ordinary(hostileMission));
        Assert.True(MobMotion.CanPursue(hostileMission));

        Mob friendlyMission = new Mob { missionInstance = 47, isFriendly = true };
        Assert.False(MobMotion.Ordinary(friendlyMission));
        Assert.False(MobMotion.CanPursue(friendlyMission));

        Mob passiveMission = new Mob { missionInstance = 47, isFriendly = false, PassiveTarget = true };
        Assert.False(MobMotion.CanPursue(passiveMission));

        hostileMission.setIsDead(true);
        Assert.False(MobMotion.CanPursue(hostileMission));
    }

    [Fact]
    public void SavedMobPreservesAlarmArrivalAndOmitsDefaultFromJson()
    {
        Mission mission = new Mission
        {
            id = 201202,
            title = "Poster Hunt",
            phases = new List<MissionPhase> { new MissionPhase() }
        };
        MissionProgress progress = new MissionProgress(mission);

        Mob normal = new Mob { missionInstance = 47, missionNpcId = 1, missionAlarmArrival = false };
        normal.setName("Guard");
        normal.setRsiHex("35000024");

        Mob alarm = new Mob { missionInstance = 47, missionNpcId = 2, missionAlarmArrival = true };
        alarm.setName("Security");
        alarm.setRsiHex("35000024");

        var savedNormalOnly = progress.Capture(47, new[] { normal });
        string jsonNormalOnly = JsonSerializer.Serialize(savedNormalOnly, MissionProgress.SaveJson);
        Assert.DoesNotContain("AlarmArrival", jsonNormalOnly);

        var savedBoth = progress.Capture(47, new[] { normal, alarm });
        string jsonBoth = JsonSerializer.Serialize(savedBoth, MissionProgress.SaveJson);
        var roundTripped = JsonSerializer.Deserialize<MissionProgress.SavedState>(jsonBoth, MissionProgress.SaveJson)!;
        Assert.False(roundTripped.Mobs[0].AlarmArrival);
        Assert.True(roundTripped.Mobs[1].AlarmArrival);
    }

    [Fact]
    public void CollectVisibleMobsIncludesHostileMissionNpcAndExcludesFriendlyMissionNpc()
    {
        Mob hostile = new Mob { missionInstance = 47, isFriendly = false };
        hostile.setEntityId(9001);
        hostile.setDistrict(1);

        Mob friendly = new Mob { missionInstance = 47, isFriendly = true };
        friendly.setEntityId(9002);
        friendly.setDistrict(1);

        var viewMan = new ViewManager();
        var vHostile = viewMan.addView(9001, 599);
        vHostile.viewCreated = true;
        var vFriendly = viewMan.addView(9002, 599);
        vFriendly.viewCreated = true;

        var mobs = new Dictionary<ulong, Mob> { [9001] = hostile, [9002] = friendly };
        var visible = new List<Mob>();
        var selected = new HashSet<Mob>();
        viewMan.CollectVisibleMobs(mobs, worldCacheGeneration: 0, districtId: 1, isDead: false,
            targetView: 0, targetSpawn: 0, visiblePassId: 12345, visible: visible, selected: selected);

        Assert.Contains(hostile, visible);
        Assert.DoesNotContain(friendly, visible);
    }
}
