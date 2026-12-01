using System.Collections.Generic;
using System.Text.Json;
using hds;

namespace hds.Tests;

public class MissionCheckpointDriftTests
{
    private static MissionProgress.SavedState State(double enemyX, ushort enemyHealth, double friendX, double clock, bool enemyDead = false, int[] done = null)
        => new MissionProgress.SavedState
        {
            Mission = 201202, Phase = 2, Done = done ?? new[] { 1 },
            Mobs = new List<MissionProgress.SavedMob>
            {
                new MissionProgress.SavedMob { Identity = "a", Npc = 1001, Friendly = false, Dead = enemyDead, X = enemyX, Y = 495, Z = 14700, Rotation = 7, Health = enemyHealth },
                new MissionProgress.SavedMob { Identity = "b", Npc = 1, Friendly = true, X = friendX, Y = 495, Z = 14000, Health = 500 },
            },
            NpcElapsed = new Dictionary<ushort, double> { [1] = clock },
            WaveElapsed = new Dictionary<int, double> { [0] = clock },
            GoalElapsed = new Dictionary<int, double> { [3] = clock },
        };

    private static string Key(MissionProgress.SavedState s) => MissionPersistence.DriftKey(s);

    [Fact]
    public void LivingEnemyMovementHealthAndClocksAreDrift()
    {
        Assert.Equal(Key(State(35740, 900, 100, 0.02)), Key(State(35000, 400, 100, 2.19)));
    }

    [Fact]
    public void FriendlyMovementDeathAndGoalsAreNotDrift()
    {
        string baseline = Key(State(35740, 900, 100, 0.5));
        Assert.NotEqual(baseline, Key(State(35740, 900, 180, 0.5)));               // an escort or contact moved
        Assert.NotEqual(baseline, Key(State(35740, 900, 100, 0.5, enemyDead: true))); // a kill
        Assert.NotEqual(baseline, Key(State(35740, 900, 100, 0.5, done: new[] { 1, 2 }))); // a goal
    }

    [Fact]
    public void ADeadEnemyKeepsItsPose()
    {
        Assert.NotEqual(Key(State(35740, 0, 100, 0.5, enemyDead: true)), Key(State(35000, 0, 100, 0.5, enemyDead: true)));
    }
}
