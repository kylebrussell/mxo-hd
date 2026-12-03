using System;
using System.Collections.Generic;
using System.Reflection;
using System.Text.Json;
using System.Xml;
using hds;
using hds.databases;
using hds.databases.interfaces;
using hds.shared;

namespace hds.Tests;

public class MissionCheckpointDriftTests
{
    private static MissionProgress.SavedState State(double enemyX, ushort enemyHealth, double friendX, double clock,
        bool enemyDead = false, int[]? done = null, ushort friendHealth = 500, uint enemyRotation = 7,
        bool enemyFriendly = false)
        => new MissionProgress.SavedState
        {
            Mission = 201202, Phase = 2, Done = done ?? new[] { 1 },
            Mobs = new List<MissionProgress.SavedMob>
            {
                new MissionProgress.SavedMob { Identity = "a", Npc = 1001, Friendly = enemyFriendly, Dead = enemyDead, X = enemyX, Y = 495, Z = 14700, Rotation = enemyRotation, Health = enemyHealth },
                new MissionProgress.SavedMob { Identity = "b", Npc = 1, Friendly = true, X = friendX, Y = 495, Z = 14000, Health = friendHealth },
            },
            NpcElapsed = new Dictionary<ushort, double> { [1] = clock },
            WaveElapsed = new Dictionary<int, double> { [0] = clock },
            GoalElapsed = new Dictionary<int, double> { [3] = clock },
        };

    private static string Key(MissionProgress.SavedState s) => MissionPersistence.DriftKey(s);

    [Fact]
    public void LivingEnemyMovementHealthAndClocksAreDrift()
    {
        Assert.Equal(Key(State(35740, 900, 100, 0.02, enemyRotation: 7)), Key(State(35000, 400, 100, 2.19, enemyRotation: 180)));
    }

    [Fact]
    public void FriendlyMovementDeathAndGoalsAreNotDrift()
    {
        string baseline = Key(State(35740, 900, 100, 0.5));
        Assert.NotEqual(baseline, Key(State(35740, 900, 180, 0.5)));                      // an escort or contact moved
        Assert.NotEqual(baseline, Key(State(35740, 900, 100, 0.5, friendHealth: 420)));   // a friendly NPC took damage
        Assert.NotEqual(baseline, Key(State(35740, 900, 100, 0.5, enemyDead: true)));     // a kill
        Assert.NotEqual(baseline, Key(State(35740, 900, 100, 0.5, enemyFriendly: true))); // a side switch
        Assert.NotEqual(baseline, Key(State(35740, 900, 100, 0.5, done: new[] { 1, 2 }))); // a goal
    }

    [Fact]
    public void NewClockItemLootFlagAndArrivalAreNotDrift()
    {
        string baseline = Key(State(35740, 900, 100, 0.5));

        var newNpcClock = State(35740, 900, 100, 0.5); newNpcClock.NpcElapsed[2] = 0.1;
        Assert.NotEqual(baseline, Key(newNpcClock));

        var newWaveClock = State(35740, 900, 100, 0.5); newWaveClock.WaveElapsed[1] = 0.1;
        Assert.NotEqual(baseline, Key(newWaveClock));

        var newGoalClock = State(35740, 900, 100, 0.5); newGoalClock.GoalElapsed[4] = 0.1;
        Assert.NotEqual(baseline, Key(newGoalClock));

        var item = State(35740, 900, 100, 0.5); item.Items[6783] = 3;
        Assert.NotEqual(baseline, Key(item));

        var flag = State(35740, 900, 100, 0.5); flag.Flags["waitingForExit"] = true;
        Assert.NotEqual(baseline, Key(flag));

        var arrival = State(35740, 900, 100, 0.5);
        arrival.Mobs.Add(new MissionProgress.SavedMob { Identity = "c", Npc = 1002, Friendly = false, X = 1, Y = 2, Z = 3, Health = 300 });
        Assert.NotEqual(baseline, Key(arrival));

        var loot = State(35740, 900, 100, 0.5);
        loot.Mobs[0].Loot = new MissionProgress.SavedLoot { Info = 50, MissionItem = 6783 };
        Assert.NotEqual(baseline, Key(loot));
    }

    [Fact]
    public void ADeadEnemyKeepsItsPose()
    {
        Assert.NotEqual(Key(State(35740, 0, 100, 0.5, enemyDead: true)), Key(State(35000, 0, 100, 0.5, enemyDead: true)));
    }
}

[Collection("WorldState")]
public class MissionCheckpointDriftSaveTests
{
    private class CountingMissionDbProxy : DispatchProxy
    {
        public string? StoredPayload;
        public int Commits;
        public List<(string? Expected, string? Next)> History { get; } = new();

        public int SavePlayerCalls;
        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            if (targetMethod?.Name == nameof(IWorldDBHandler.SavePlayer))
            {
                SavePlayerCalls++;
                return null;
            }
            if (targetMethod?.Name == nameof(IWorldDBHandler.LoadActiveMission))
                return StoredPayload;
            if (targetMethod?.Name == nameof(IWorldDBHandler.CommitActiveMission) && args?.Length >= 3)
            {
                string? expected = (string?)args[1];
                string? next = (string?)args[2];
                if (expected != StoredPayload)
                    throw new MissionCheckpointException("Mission checkpoint changed in another session");
                Commits++;
                History.Add((expected, next));
                StoredPayload = next;
                return null;
            }
            return targetMethod?.ReturnType != typeof(void) && targetMethod?.ReturnType.IsValueType == true ? Activator.CreateInstance(targetMethod.ReturnType) : null;
        }
    }

    private static Mission Definition()
    {
        var doc = new XmlDocument();
        doc.LoadXml("""
        <mission id="909" title="Drift" description="D" plot="1" exp="50" info="60">
          <npc id="1" handle="Friend" type="FRIENDLY" x="100" y="5" z="25" />
          <npc id="2" handle="Hostile" type="HOSTILE" x="200" y="5" z="25" />
          <phase>
            <objective goal="0" text="Talk" type="Talk" npc="1"/>
            <objective goal="1" text="Wait" type="Survive" seconds="20" after="0"/>
          </phase>
        </mission>
        """);
        return MissionXml.Parse(doc.DocumentElement!);
    }

    private static (WorldClient Client, MissionProgress Progress, Mob Enemy, Mob Friend, CountingMissionDbProxy Db) Setup(Func<double> progressClock)
    {
        var db = DispatchProxy.Create<IWorldDBHandler, CountingMissionDbProxy>();
        var proxy = (CountingMissionDbProxy)(object)db;
        Store.dbManager = new DatabaseManager { WorldDbHandler = db };

        var client = MissionOpenFloorAdmissionRegressionTests.Client();
        var mission = Definition();
        var progress = new MissionProgress(mission) { clock = progressClock };
        client.playerData.activeMission = mission;
        client.playerData.missionProgress = progress;
        client.playerData.missionInstanceCounter = 1;

        var enemy = new Mob();
        enemy.setEntityId(101); enemy.setName("Hostile"); enemy.setRsiHex("01020304"); enemy.setLevel(10);
        enemy.setHealthM(900); enemy.setHealthC(900); enemy.setXPos(35740); enemy.setYPos(495); enemy.setZPos(14700);
        enemy.isFriendly = false; enemy.missionNpcId = 2; enemy.missionInstance = 1; enemy.MissionPersistenceId = "enemy-1";

        var friend = new Mob();
        friend.setEntityId(102); friend.setName("Friend"); friend.setRsiHex("01020305"); friend.setLevel(10);
        friend.setHealthM(500); friend.setHealthC(500); friend.setXPos(100); friend.setYPos(495); friend.setZPos(14000);
        friend.isFriendly = true; friend.missionNpcId = 1; friend.missionInstance = 1; friend.MissionPersistenceId = "friend-1";

        client.playerData.missionMobs.Add(enemy);
        client.playerData.missionMobs.Add(friend);
        progress.hostiles.Add(enemy);
        return (client, progress, enemy, friend, proxy);
    }

    [Fact]
    public void MutateDefersDriftWithinFiveSecondsAndCommitsAtIntervalOrOnDurableChange()
    {
        var previousDb = Store.dbManager;
        var previousClock = MissionPersistence.ClockMs;
        try
        {
            long nowMs = 10_000;
            double simSec = 10.0;
            MissionPersistence.ClockMs = () => nowMs;
            var (client, progress, enemy, friend, db) = Setup(() => simSec);

            // Initial commit (e.g. accept / staging)
            MissionPersistence.Save(client);
            Assert.Equal(1, db.Commits);
            string firstCommitted = client.playerData.missionCheckpoint;

            // Start a running goal clock (goal 0 done opens Survive goal 1 -> durable change commits immediately)
            nowMs = 10_500;
            MissionPersistence.Mutate(client, () => progress.Complete(progress.Phase.missionObjectives[0]));
            Assert.Equal(2, db.Commits);
            string afterGoal = client.playerData.missionCheckpoint;
            Assert.NotEqual(firstCommitted, afterGoal);

            // Drift-only changes inside 5 s (enemy moves, rotates, takes damage; running clock ticks): skipped
            nowMs = 12_000; simSec = 11.5;
            MissionPersistence.Mutate(client, () => { enemy.setXPos(35500); enemy.setRotation(90); enemy.setHealthC(600); });
            Assert.Equal(2, db.Commits);
            Assert.Equal(afterGoal, client.playerData.missionCheckpoint);

            // Still under 5 s at +4999 ms: skipped
            nowMs = 15_499; simSec = 15.0;
            MissionPersistence.Mutate(client, () => { enemy.setXPos(35200); enemy.setHealthC(450); });
            Assert.Equal(2, db.Commits);
            Assert.Equal(afterGoal, client.playerData.missionCheckpoint);

            // At +5000 ms (DriftSaveIntervalMs): drift commits and preserves optimistic expected == previous committed
            nowMs = 15_500; simSec = 15.0;
            MissionPersistence.Mutate(client, () => { enemy.setXPos(35100); enemy.setHealthC(400); });
            Assert.Equal(3, db.Commits);
            Assert.Equal(afterGoal, db.History[2].Expected);
            var saved = JsonSerializer.Deserialize<MissionProgress.SavedState>(client.playerData.missionCheckpoint, MissionProgress.SaveJson)!;
            Assert.Equal(35100, saved.Mobs[0].X);
            Assert.Equal((ushort)400, saved.Mobs[0].Health);

            // Next drift tick 1 s later waits again
            nowMs = 16_500; simSec = 16.0;
            MissionPersistence.Mutate(client, () => { enemy.setXPos(35050); });
            Assert.Equal(3, db.Commits);

            // Friendly NPC moving inside the 5 s window is NOT drift: commits immediately
            nowMs = 17_000; simSec = 16.5;
            MissionPersistence.Mutate(client, () => { friend.setXPos(145); });
            Assert.Equal(4, db.Commits);

            // Hostile death (settled) inside the 5 s window is NOT drift: commits immediately
            nowMs = 17_500; simSec = 17.0;
            MissionPersistence.MutateKill(client, enemy, () => { enemy.setHealthC(0); enemy.setIsDead(true); });
            Assert.Equal(5, db.Commits);
        }
        finally
        {
            Store.dbManager = previousDb;
            MissionPersistence.ClockMs = previousClock;
        }
    }

    [Fact]
    public void NonMutateSaveAndStaleDriftKeyCommitImmediately()
    {
        var previousDb = Store.dbManager;
        var previousClock = MissionPersistence.ClockMs;
        try
        {
            long nowMs = 20_000;
            double simSec = 20.0;
            MissionPersistence.ClockMs = () => nowMs;
            var (client, progress, enemy, _, db) = Setup(() => simSec);

            MissionPersistence.Save(client);
            Assert.Equal(1, db.Commits);

            // Drift-only move skipped by Mutate
            nowMs = 21_000;
            MissionPersistence.Mutate(client, () => { enemy.setXPos(35400); enemy.setHealthC(700); });
            Assert.Equal(1, db.Commits);

            // Direct Save (e.g. disconnect/Suspend, teleport, Finish) commits drift immediately
            nowMs = 21_500;
            MissionPersistence.Save(client);
            Assert.Equal(2, db.Commits);
            var saved = JsonSerializer.Deserialize<MissionProgress.SavedState>(client.playerData.missionCheckpoint, MissionProgress.SaveJson)!;
            Assert.Equal(35400, saved.Mobs[0].X);
            Assert.Equal((ushort)700, saved.Mobs[0].Health);

            // If missionCheckpoint was replaced outside Save (e.g. MoveItem or fresh LoadCheckpoint),
            // missionCheckpointDriftOf does not match by reference, so driftMayWait commits instead of trusting stale drift key.
            string cloned = new string(client.playerData.missionCheckpoint.ToCharArray());
            client.playerData.missionCheckpoint = cloned;
            db.StoredPayload = cloned;
            nowMs = 22_000;
            MissionPersistence.Mutate(client, () => { enemy.setXPos(35300); });
            Assert.Equal(3, db.Commits);
        }
        finally
        {
            Store.dbManager = previousDb;
            MissionPersistence.ClockMs = previousClock;
        }
    }

    [Fact]
    public void ChatSaveFlushesBufferedGoalClockDriftImmediately()
    {
        var previousDb = Store.dbManager;
        var previousClock = MissionPersistence.ClockMs;
        var previousClient = Store.currentClient;
        try
        {
            long nowMs = 30_000;
            double simSec = 30.0;
            MissionPersistence.ClockMs = () => nowMs;
            var (client, progress, _, _, db) = Setup(() => simSec);
            client.playerInstance.CharacterName.setValue(System.Text.Encoding.ASCII.GetBytes("TimerCount\0"));
            Store.currentClient = client;
            // ?save is a GM command outside dev/test servers (CommandGate); this account is a game master.
            GmAccess.PinForTesting(client, GmLevel.GameMaster);

            // Open the 20s Survive goal and commit initial baseline at t=0.
            MissionPersistence.Save(client);
            Assert.Equal(1, db.Commits);
            MissionPersistence.Mutate(client, () => progress.Complete(progress.Phase.missionObjectives[0]));
            Assert.Equal(2, db.Commits);

            // Advance 4.5s (< DriftSaveIntervalMs): Mutate defers the clock-only drift commit.
            nowMs = 34_500;
            simSec = 34.5;
            MissionPersistence.Mutate(client, () => { });
            Assert.Equal(2, db.Commits);

            // Explicit ?save must flush both character data and any buffered mission checkpoint drift immediately.
            new ChatCommandsHelper().parseCommand("?save");
            Assert.Equal(1, db.SavePlayerCalls);
            Assert.Equal(3, db.Commits);
            var saved = JsonSerializer.Deserialize<MissionProgress.SavedState>(client.playerData.missionCheckpoint, MissionProgress.SaveJson)!;
            Assert.Equal(4.5, saved.GoalElapsed[1], precision: 3);
        }
        finally
        {
            Store.currentClient = previousClient;
            Store.dbManager = previousDb;
            MissionPersistence.ClockMs = previousClock;
        }
    }
}
