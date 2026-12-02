using System.Reflection;
using System.Runtime.CompilerServices;
using hds;
using hds.resources.gameobjects;
using hds.shared;

namespace hds.Tests;

[Collection("WorldState")]
public class MissionContainerOpenedStateTests
{
    private static string DataDir
    {
        get
        {
            var p = AppContext.BaseDirectory;
            while (!File.Exists(Path.Combine(p, "hds.sln"))) p = Path.GetDirectoryName(p)!;
            return Path.Combine(p, "data");
        }
    }

    private static WorldClient Client()
    {
        ObjectStates.Load(DataDir);
        var c = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        c.playerData = new ClientData();
        c.playerData.setCharID(110);
        c.playerData.setDistrictId(1);
        c.playerData.setOnWorld(true);
        c.playerData.missionInstanceCounter = 47;
        c.playerInstance = new PlayerCharacter();
        c.messageQueue = new MessageQueue();
        c.viewMan = new ViewManager();
        c.LivenessClock = () => 1;
        c.Alive = true;
        typeof(WorldClient).GetField("lastFlushTick", BindingFlags.NonPublic | BindingFlags.Instance)!.SetValue(c, long.MaxValue);
        return c;
    }

    private static Mission PosterHuntPhaseOneMission()
    {
        var phase = new MissionPhase();
        for (ushort id = 1; id <= 3; id++)
        {
            phase.objects.Add(new MissionObjectDef { id = id, kind = "Box" });
            phase.missionObjectives.Add(new MissionObjective
            {
                goal = id,
                type = MissionGoalType.Use,
                objectId = id,
                description = $"Tear down poster {id}"
            });
        }
        return new Mission { id = 201202, title = "Poster Hunt", district = 1, phases = new List<MissionPhase> { phase } };
    }

    private static MissionObjectState BoxState(ushort id, double x, double z) => new()
    {
        def = new MissionObjectDef { id = id, kind = "Box" },
        goid = 548,
        entity = MissionStaging.EntityBase + 47_000UL + id,
        spot = new StaticWorldObject
        {
            metrId = 1,
            sectorID = 209,
            mxoStaticId = 0x0d100042u + id,
            type = new byte[] { 0x80, 0x05, 0, 0 }, // spawner (different from 548 -> unbound dynamic)
            pos_x = x,
            pos_y = 2040,
            pos_z = z,
            quat = "00000000f304353f00000000f304353f"
        }
    };

    private static List<byte[]> ObjectMessages(WorldClient client)
    {
        var list = new List<byte[]>();
        foreach (SequencedMessage msg in client.messageQueue.ObjectMessagesQueue)
        {
            list.Add(msg.content);
        }
        return list;
    }

    [Fact]
    public void PosterHuntBoxTransitionsToOpenedStateAfterUseAndLeavesPeersClosed()
    {
        var client = Client();
        var mission = PosterHuntPhaseOneMission();
        var progress = new MissionProgress(mission);

        var views = new Dictionary<ushort, ClientView>();
        for (ushort id = 1; id <= 3; id++)
        {
            var box = BoxState(id, 28400 + id * 100, 13600 + id * 200);
            progress.objects[id] = box;
            var view = client.viewMan.GetViewForEntityAndGo(box.entity, 548);
            view.viewCreated = true;
            views[id] = view;
        }

        // Before any goal completes, all 3 boxes stay in ClosedState (0x835, Open use 3 enabled).
        Assert.Contains((byte)3, ObjectStates.Offered(548, 0x835));
        Assert.DoesNotContain((byte)3, ObjectStates.Offered(548, 0x834));
        MissionStaging.RefreshObjects(client, progress);
        Assert.Empty(ObjectMessages(client));

        // Completing Goal 1 transitions ONLY Box 1 to OpenedState (0x834, disabling Open use 3).
        progress.Complete(progress.Phase.missionObjectives[0]);
        MissionStaging.RefreshObjects(client, progress);

        var updates = ObjectMessages(client);
        byte[] expected = WorldServer.BuildViewUpdate(views[1].ViewID, ObjectStates.BuildStateUpdate(548, 0x834));
        Assert.Equal("012034080000", Convert.ToHexString(ObjectStates.BuildStateUpdate(548, 0x834)));
        byte[] actual = Assert.Single(updates);
        Assert.Equal(expected, actual);
        Assert.Equal(0x834u, progress.objects[1].shownState);
        Assert.Equal(0u, progress.objects[2].shownState);
        Assert.Equal(0u, progress.objects[3].shownState);

        // Repeating RefreshObjects does not emit duplicate 0x834 updates.
        MissionStaging.RefreshObjects(client, progress);
        Assert.Single(ObjectMessages(client));

        // Completing Goal 2 transitions Box 2 to OpenedState (0x834), leaving Box 3 closed.
        progress.Complete(progress.Phase.missionObjectives[1]);
        MissionStaging.RefreshObjects(client, progress);
        updates = ObjectMessages(client);
        Assert.Equal(2, updates.Count);
        Assert.Equal(WorldServer.BuildViewUpdate(views[2].ViewID, ObjectStates.BuildStateUpdate(548, 0x834)), updates[1]);
        Assert.Equal(0x834u, progress.objects[2].shownState);
        Assert.Equal(0u, progress.objects[3].shownState);
    }

    [Fact]
    public void MultiGoalContainerStaysClosedUntilFinalObjectiveDone()
    {
        ObjectStates.Load(DataDir);
        // Pattern from machines_8_3_3_the_hook (Use -> Search) and machines_2_3_2_rule_of_thumb (Search -> Put).
        var phase = new MissionPhase();
        phase.objects.Add(new MissionObjectDef { id = 1, kind = "Box" });
        phase.missionObjectives.Add(new MissionObjective { goal = 1, type = MissionGoalType.Use, objectId = 1, description = "First" });
        phase.missionObjectives.Add(new MissionObjective { goal = 2, type = MissionGoalType.Search, objectId = 1, item = 6856, description = "Second" });
        var progress = new MissionProgress(new Mission { id = 208303, district = 1, phases = new List<MissionPhase> { phase } });
        var box = BoxState(1, 28500, 14000);
        progress.objects[1] = box;

        Assert.False(MissionStaging.ContainerFinished(progress, box));
        progress.Complete(phase.missionObjectives[0]);
        Assert.False(MissionStaging.ContainerFinished(progress, box));

        progress.Complete(phase.missionObjectives[1]);
        Assert.True(MissionStaging.ContainerFinished(progress, box));
    }

    [Fact]
    public void ContainerFinishedIgnoresComputersAndDecorativeContainers()
    {
        ObjectStates.Load(DataDir);
        var phase = new MissionPhase();
        phase.objects.Add(new MissionObjectDef { id = 1, kind = "Computer" });
        phase.objects.Add(new MissionObjectDef { id = 2, kind = "Box" });
        phase.missionObjectives.Add(new MissionObjective { goal = 1, type = MissionGoalType.Use, objectId = 1, description = "Hack" });
        var progress = new MissionProgress(new Mission { id = 299999, district = 1, phases = new List<MissionPhase> { phase } });
        var comp = new MissionObjectState { def = phase.objects[0], goid = 3 };
        var decorativeBox = BoxState(2, 28500, 14000);
        progress.objects[1] = comp;
        progress.objects[2] = decorativeBox;

        progress.Complete(phase.missionObjectives[0]);
        Assert.False(MissionStaging.ContainerFinished(progress, comp));
        Assert.False(MissionStaging.ContainerFinished(progress, decorativeBox));
    }

    [Fact]
    public void RestoreObjectsSpawnsFinishedBoxInOpenedStateAndUnfinishedBoxesClosed()
    {
        var previousWorld = Store.world;
        try
        {
            var world = (WorldServer)RuntimeHelpers.GetUninitializedObject(typeof(WorldServer));
            world.objMan = new ObjectManager();
            Store.world = world;

            var client = Client();
            var mission = PosterHuntPhaseOneMission();
            var progress = new MissionProgress(mission);
            for (ushort id = 1; id <= 3; id++)
            {
                progress.objects[id] = BoxState(id, 28400 + id * 100, 13600 + id * 200);
            }
            progress.Complete(progress.Phase.missionObjectives[0]); // Box 1 done; Boxes 2 & 3 still pending.

            MissionStaging.RestoreObjects(client, progress);

            var messages = ObjectMessages(client);
            Assert.Equal(3, messages.Count);

            // Parse creation attributes via HeadlessClient.WireFormat to verify exact wire CurrentState.
            var creations = messages.SelectMany(HeadlessClient.WireFormat.FindCreations).ToList();
            Assert.Equal(3, creations.Count);
            Assert.Equal(3, creations.Select(c => c.ViewId).Distinct().Count());
            Assert.Equal(3, creations.Select(c => c.SpawnId).Distinct().Count());

            var box1Creation = creations[0];
            Assert.True(box1Creation.Attributes.TryGetValue("CurrentState", out byte[]? stateBytes));
            Assert.Equal(0x834u, BitConverter.ToUInt32(stateBytes));
            Assert.Equal(0x834u, progress.objects[1].shownState);

            // Unfinished Boxes 2 & 3 omit CurrentState (default 0x835 ClosedState, offering Open).
            Assert.False(creations[1].Attributes.ContainsKey("CurrentState"));
            Assert.False(creations[2].Attributes.ContainsKey("CurrentState"));
        }
        finally
        {
            Store.world = previousWorld;
        }
    }
}
