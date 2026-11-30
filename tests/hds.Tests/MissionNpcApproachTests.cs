using hds;
namespace hds.Tests;

public class MissionNpcApproachTests
{
    private static string Root { get { var p = AppContext.BaseDirectory; while (!File.Exists(Path.Combine(p, "hds.sln"))) p = Path.GetDirectoryName(p)!; return p; } }

    private static void LoadNav()
    {
        SectorProperties.Load(Path.Combine(Root, "data/sector_properties.csv"));
        NavMesh.UseDirectory(Path.Combine(Root, "data/navmesh"));
    }

    private static Mob Npc(ushort id, string name, bool friendly = true, bool dead = false)
    {
        var mob = new Mob { missionNpcId = id, isFriendly = friendly };
        mob.setName(name);
        mob.setHealthM(500);
        mob.setHealthC(dead ? (ushort)0 : (ushort)500);
        mob.setIsDead(dead);
        return mob;
    }

    private static (MissionProgress Progress, MissionPhase Phase) Mission()
    {
        var mission = new Mission { id = 7, title = "Approach" };
        mission.npcs.Add(new MissionNpc { id = 1, friendly = true });
        mission.npcs.Add(new MissionNpc { id = 2 });
        mission.npcs.Add(new MissionNpc { id = 3 });
        var phase = new MissionPhase();
        phase.missionObjectives.Add(new MissionObjective { goal = 1, type = MissionGoalType.Talk, npcId = 1 });
        phase.missionObjectives.Add(new MissionObjective { goal = 2, type = MissionGoalType.Defeat, npcId = 2 });
        phase.missionObjectives.Add(new MissionObjective { goal = 3, type = MissionGoalType.Loot, npcId = 3, afterGoal = 2 });
        mission.phases.Add(phase);
        return (new MissionProgress(mission), phase);
    }

    [Fact]
    public void WithoutArgumentsTheFirstOpenNamedGoalsNpcIsChosen()
    {
        var (progress, phase) = Mission();
        var guide = Npc(1, "Guide");
        var target = Npc(2, "Target", friendly: false);
        Assert.True(MissionNpcApproach.TryChoose(progress, new[] { target, guide }, Array.Empty<string>(), out var chosen, out _));
        Assert.Same(guide, chosen.Mob);
        Assert.Equal(1, chosen.Goal.goal);

        progress.Complete(phase.missionObjectives[0]);
        Assert.True(MissionNpcApproach.TryChoose(progress, new[] { target, guide }, Array.Empty<string>(), out chosen, out _));
        Assert.Same(target, chosen.Mob);
    }

    [Fact]
    public void GoalAndNpcArgumentsPickTheirNpc()
    {
        var (progress, phase) = Mission();
        var guide = Npc(1, "Guide");
        var target = Npc(2, "Target", friendly: false);
        var corpse = Npc(3, "Guard", friendly: false, dead: true);
        var mobs = new[] { guide, target, corpse };

        Assert.True(MissionNpcApproach.TryChoose(progress, mobs, new[] { "goal", "2" }, out var chosen, out _));
        Assert.Same(target, chosen.Mob);
        Assert.True(MissionNpcApproach.TryChoose(progress, mobs, new[] { "3" }, out chosen, out _));
        Assert.Same(corpse, chosen.Mob);
        Assert.Null(chosen.Goal); // Loot opens only after goal 2

        progress.Complete(phase.missionObjectives[1]);
        Assert.True(MissionNpcApproach.TryChoose(progress, mobs, new[] { "goal", "3" }, out chosen, out _));
        Assert.Same(corpse, chosen.Mob); // a corpse serves Loot
    }

    [Fact]
    public void RefusesWithAReason()
    {
        var (progress, phase) = Mission();
        Assert.False(MissionNpcApproach.TryChoose(null, Array.Empty<Mob>(), Array.Empty<string>(), out _, out string refusal));
        Assert.Equal("no active mission", refusal);
        Assert.False(MissionNpcApproach.TryChoose(progress, Array.Empty<Mob>(), Array.Empty<string>(), out _, out refusal));
        Assert.Equal("no spawned NPC serves an open goal", refusal);
        Assert.False(MissionNpcApproach.TryChoose(progress, new[] { Npc(1, "Guide") }, new[] { "goal", "3" }, out _, out refusal));
        Assert.Equal("goal 3 is not open", refusal);
        Assert.False(MissionNpcApproach.TryChoose(progress, new[] { Npc(1, "Guide") }, new[] { "9" }, out _, out refusal));
        Assert.Equal("mission NPC 9 is not spawned", refusal);
        Assert.False(MissionNpcApproach.TryChoose(progress, new[] { Npc(1, "Guide") }, new[] { "x", "y", "z" }, out _, out refusal));
        Assert.StartsWith("usage:", refusal);
        // A dead NPC can't be talked to.
        Assert.False(MissionNpcApproach.TryChoose(progress, new[] { Npc(1, "Guide", dead: true) }, new[] { "goal", "1" }, out _, out refusal));
        Assert.Equal("no spawned NPC serves goal 1", refusal);
    }

    [Fact]
    public void AnIndoorStandNamesTheIndoorPolygonOnTheNpcsFloor()
    {
        LoadNav();
        // Where the sweep's Guide stood on an Office floor in Mara (fixture 399911, seed 399911).
        const double x = 27600, y = 1295, z = 11550;
        Assert.True(MissionNpcApproach.TryStand(1, x, y, z, out var stand, out string refusal), refusal);
        Assert.True(stand.Place.indoors);
        Assert.Equal(y, stand.Y, 0);
        double distance = Math.Sqrt((stand.X - x) * (stand.X - x) + (stand.Z - z) * (stand.Z - z));
        Assert.InRange(distance, 1, MissionNpcApproach.StandUnits + 50);
        Assert.True(NavMesh.Locate(1, stand.X, stand.Y, stand.Z, out var at));
        Assert.Equal((at.sector, at.region, at.polygon), (stand.Place.sector, stand.Place.region, stand.Place.polygon));
        Assert.Equal(MobAggro.YawTowards(stand.X, stand.Z, x, z), stand.Yaw);
        Assert.StartsWith("?tp ", stand.TpCommand);
    }

    [Fact]
    public void AnNpcOffTheMeshIsRefused()
    {
        LoadNav();
        Assert.False(MissionNpcApproach.TryStand(1, 27600, 90000, 11550, out _, out string refusal));
        Assert.Contains("not on the nav mesh", refusal);
    }
}
