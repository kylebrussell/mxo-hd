using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using hds;
using hds.databases;
using hds.databases.interfaces;
using hds.shared;

namespace hds.Tests;

[CollectionDefinition("DevKillTarget", DisableParallelization = true)]
public class DevKillTargetCollection {}

[Collection("DevKillTarget")]
public class DevKillTargetTests : IDisposable
{
    readonly string? oldDev = Environment.GetEnvironmentVariable("MXO_DEV_COMMANDS");
    readonly DatabaseManager oldDb = Store.dbManager;
    readonly WorldServer oldWorld = Store.world;
    readonly WorldClient oldClient = Store.currentClient;

    public DevKillTargetTests()
    {
        Store.world = (WorldServer)RuntimeHelpers.GetUninitializedObject(typeof(WorldServer));
    }

    public void Dispose()
    {
        Environment.SetEnvironmentVariable("MXO_DEV_COMMANDS", oldDev);
        Store.dbManager = oldDb;
        Store.world = oldWorld;
        Store.currentClient = oldClient;
    }

    static (WorldClient Client, MissionProgress Progress, Mob Friendly, Mob Hostile, ClientView FriendlyView, ClientView HostileView) SetupScene()
    {
        var db = (DatabaseManager)RuntimeHelpers.GetUninitializedObject(typeof(DatabaseManager));
        var proxy = DispatchProxy.Create<IWorldDBHandler, KillTargetDbProxy>();
        ((KillTargetDbProxy)(object)proxy).StartingInfo = 10000;
        db.WorldDbHandler = proxy;
        Store.dbManager = db;

        var mission = new Mission { id = 101213, title = "KillTarget QA" };
        mission.phases.Add(new MissionPhase());
        var progress = new MissionProgress(mission);

        var client = MissionOpenFloorAdmissionRegressionTests.Client();
        client.viewMan = new ViewManager();
        client.playerData.activeMission = mission;
        client.playerData.missionProgress = progress;
        client.playerData.missionInstanceCounter = 1;
        client.playerData.missionCheckpointLoaded = true;
        client.playerData.missionCheckpoint = "{}";
        client.playerData.setCharID(1001);
        client.playerData.setOnWorld(true);
        client.playerData.setInfo(10000);
        client.playerInstance.Level.setValue(new byte[] { 50 });
        client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(1000, 500, 1000));
        typeof(WorldClient).GetField("flushLock", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, new object());
        typeof(WorldClient).GetField("flushingQueueInProgress", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, true);
        typeof(WorldClient).GetField("lastFlushTick", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, Environment.TickCount64 + 60_000);
        Store.currentClient = client;

        var friendly = MakeMob(2001, "Gary Novak", isFriendly: true, x: 1050, y: 500, z: 1000);
        var hostile = MakeMob(2002, "Machine Program", isFriendly: false, x: 1200, y: 500, z: 1000);
        client.playerData.missionMobs.Add(friendly);
        client.playerData.missionMobs.Add(hostile);

        var friendlyView = RegisterView(client, friendly);
        var hostileView = RegisterView(client, hostile);
        return (client, progress, friendly, hostile, friendlyView, hostileView);
    }

    static Mob MakeMob(ulong entityId, string name, bool isFriendly, double x, double y, double z)
    {
        var mob = new Mob();
        mob.setEntityId(entityId);
        mob.setDistrict(1);
        mob.setName(name);
        mob.setRsiHex("01020304");
        mob.setLevel(50);
        mob.setHealthM(2150);
        mob.setHealthC(2150);
        mob.isFriendly = isFriendly;
        mob.setIsSpawned(true);
        mob.missionInstance = 1;
        mob.MissionPersistenceId = "mob-" + entityId;
        mob.setXPos(x);
        mob.setYPos(y);
        mob.setZPos(z);
        return mob;
    }

    static ClientView RegisterView(WorldClient client, Mob mob)
    {
        var view = client.viewMan.GetViewForEntityAndGo(mob.getEntityId(), 599);
        view.viewCreated = true;
        view.spawnId = 3;
        return view;
    }

    static string QueuedText(WorldClient client) =>
        string.Join("\n", client.messageQueue.RPCMessagesQueue.Cast<SequencedMessage>()
            .Select(m => Encoding.Latin1.GetString(m.content)));

    [Fact]
    public void RefusesWhenDevCommandsDisabled()
    {
        Environment.SetEnvironmentVariable("MXO_DEV_COMMANDS", null);
        var (client, _, _, hostile, _, hostileView) = SetupScene();
        client.playerData.currentSelectedTargetViewId = hostileView.ViewID;
        client.playerData.currentSelectedTargetSpawnId = (ushort)hostileView.spawnId;

        Assert.False(DevKillTarget.Handle(client, new[] { "?killtarget" }));
        Assert.False(hostile.getIsDead());
        Assert.Equal(2150, hostile.getHealthC());
        Assert.Contains("MXO_DEV_COMMANDS=1", QueuedText(client));
    }

    [Fact]
    public void KillsSelectedHostileMissionMobAndDropsLootableCorpse()
    {
        Environment.SetEnvironmentVariable("MXO_DEV_COMMANDS", "1");
        var (client, _, _, hostile, _, hostileView) = SetupScene();
        client.playerData.currentSelectedTargetViewId = hostileView.ViewID;
        client.playerData.currentSelectedTargetSpawnId = (ushort)hostileView.spawnId;

        Assert.True(DevKillTarget.Handle(client, new[] { "?killtarget" }));
        Assert.True(hostile.getIsDead());
        Assert.Equal(0, hostile.getHealthC());
        Assert.True(hostile.getIsLootable());

        var corpse = client.playerData.loot.Select(hostile.getEntityId());
        Assert.NotNull(corpse);
        corpse!.Info = 2500;
        client.messageQueue.RPCMessagesQueue.Clear();

        Assert.True(NpcLoot.TryTakeAll(client));
        var rpcs = client.messageQueue.RPCMessagesQueue.Cast<SequencedMessage>().Select(m => m.content[1..]).ToList();
        var delta = Assert.Single(rpcs, r => r.Length == 14 && r[0] == 0x80 && r[1] == 0xe7);
        var total = Assert.Single(rpcs, r => r.Length == 10 && r[0] == 0x80 && r[1] == 0xe4);
        Assert.True(rpcs.IndexOf(delta) < rpcs.IndexOf(total));
        Assert.Equal(2500L, BitConverter.ToInt64(delta, 2));
        Assert.Equal(ServerPackets.InfoReasonSearchBody, BitConverter.ToUInt32(delta, 10));
        Assert.Equal(ServerPackets.InfoReasonSearchBody, BitConverter.ToUInt32(total, 6));
    }

    [Fact]
    public void RefusesFriendlyAndAlreadyDeadSelectedTargetWithoutHarmingOtherHostiles()
    {
        Environment.SetEnvironmentVariable("MXO_DEV_COMMANDS", "1");
        var (client, _, friendly, hostile, friendlyView, hostileView) = SetupScene();

        // Friendly selected -> refused, hostile untouched.
        client.playerData.currentSelectedTargetViewId = friendlyView.ViewID;
        client.playerData.currentSelectedTargetSpawnId = (ushort)friendlyView.spawnId;
        Assert.False(DevKillTarget.Handle(client, new[] { "?killtarget" }));
        Assert.False(friendly.getIsDead());
        Assert.False(hostile.getIsDead());
        Assert.Contains("?killtarget refused", QueuedText(client));

        // Add a second living hostile, kill the first, re-run ?killtarget while first dead mob is still selected -> refused.
        var second = MakeMob(2003, "Machine Program", isFriendly: false, x: 1250, y: 500, z: 1000);
        client.playerData.missionMobs.Add(second);
        RegisterView(client, second);

        client.playerData.currentSelectedTargetViewId = hostileView.ViewID;
        client.playerData.currentSelectedTargetSpawnId = (ushort)hostileView.spawnId;
        Assert.True(DevKillTarget.Handle(client, new[] { "?killtarget" }));
        Assert.True(hostile.getIsDead());

        client.messageQueue.RPCMessagesQueue.Clear();
        Assert.False(DevKillTarget.Handle(client, new[] { "?killtarget" }));
        Assert.False(second.getIsDead());
        Assert.Contains("already dead", QueuedText(client));
    }

    [Fact]
    public void FallsBackToNearestLivingHostileWhenNothingSelected()
    {
        Environment.SetEnvironmentVariable("MXO_DEV_COMMANDS", "1");
        var (client, _, friendly, hostile, _, _) = SetupScene();
        client.playerData.currentSelectedTargetViewId = 2; // self/none
        client.playerData.currentSelectedTargetSpawnId = 0;

        Assert.True(DevKillTarget.Handle(client, new[] { "?killtarget" }));
        Assert.False(friendly.getIsDead());
        Assert.True(hostile.getIsDead());
    }

    public class KillTargetDbProxy : DispatchProxy
    {
        public long StartingInfo;
        private int commits;
        private long totalInfo;

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            if (targetMethod?.Name == nameof(IWorldDBHandler.CommitActiveMission))
            {
                if (totalInfo == 0) totalInfo = StartingInfo;
                commits++;
                uint credit = 0;
                if (commits == 2)
                {
                    credit = 2500;
                    totalInfo += credit;
                }

                return new MissionAccountUpdate
                {
                    InfoCredited = credit,
                    InfoTotal = totalInfo
                };
            }

            if (targetMethod?.ReturnType != null && targetMethod.ReturnType != typeof(void) && targetMethod.ReturnType.IsValueType)
            {
                return Activator.CreateInstance(targetMethod.ReturnType);
            }

            return null;
        }
    }
}
