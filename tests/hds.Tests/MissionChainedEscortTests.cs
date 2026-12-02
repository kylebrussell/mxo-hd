using System.Reflection;
using System.Runtime.CompilerServices;
using System.Xml;
using hds;
using hds.shared;
using HeadlessClient;

namespace hds.Tests;

[CollectionDefinition("MissionChainedEscort", DisableParallelization = true)]
public class MissionChainedEscortCollection {}

[Collection("MissionChainedEscort")]
public class MissionChainedEscortTests : IDisposable
{
    readonly WorldServer oldWorld = Store.world;
    readonly Dictionary<string, WorldClient> oldClients = WorldServer.Clients;

    public MissionChainedEscortTests()
    {
        Store.world = (WorldServer)RuntimeHelpers.GetUninitializedObject(typeof(WorldServer));
        WorldServer.Clients = new Dictionary<string, WorldClient>();
    }

    public void Dispose()
    {
        Store.world = oldWorld;
        WorldServer.Clients = oldClients;
    }

    static Mission LoadMission(string file)
    {
        string root = AppContext.BaseDirectory;
        while (!File.Exists(Path.Combine(root, "data", "missions", file)))
        {
            root = Path.GetDirectoryName(root)!;
        }

        var xml = new XmlDocument();
        xml.Load(Path.Combine(root, "data", "missions", file));
        return MissionXml.Parse(xml.DocumentElement!);
    }

    static WorldClient ClientFor(MissionProgress progress, double x, double y, double z)
    {
        var c = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        c.playerData = new ClientData { missionProgress = progress };
        c.playerInstance = new PlayerCharacter();
        c.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(x, y, z));
        c.messageQueue = new MessageQueue();
        c.Alive = true;
        typeof(WorldClient).GetField("lastUsedTime", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(c, TimeUtils.getUnixTimeUint32());
        typeof(WorldClient).GetField("flushLock", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(c, new object());
        typeof(WorldClient).GetField("lastFlushTick", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(c, Environment.TickCount64);
        typeof(WorldClient).GetField("<TransportFence>k__BackingField", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(c, new WorldSendFence());
        return c;
    }

    static Mob AddNpc(WorldClient client, ushort npcId, string name, double x, double y, double z)
    {
        var mob = new Mob();
        mob.setDistrict(1);
        mob.setName(name);
        mob.setHealthM(100);
        mob.setHealthC(100);
        mob.missionNpcId = npcId;
        mob.isFriendly = true;
        mob.setXPos(x);
        mob.setYPos(y);
        mob.setZPos(z);
        client.playerData.missionMobs.Add(mob);
        return mob;
    }

    static bool TickEscorts(WorldClient client, MissionProgress progress, double x, double y, double z) =>
        (bool)typeof(MissionRuntime).GetMethod("TickEscorts", BindingFlags.NonPublic | BindingFlags.Static)!
            .Invoke(null, new object[] { client, progress, x, y, z })!;

    [Fact]
    public void RevengePhase2ObjectEscortKeepsFissureFollowingForExitEscort()
    {
        // Revenge (101215) Phase 2: Goal 1 "Bring Fissure to the junction box" (object:1)
        // opens Goal 2 "Lead Fissure out of the building" (exit). Fissure (npc=1) must stay
        // in progress.following so exit readiness and the saved checkpoint keep her attached.
        var mission = LoadMission("zion_1_2_15_revenge.xml");
        var progress = new MissionProgress(mission);
        progress.NextPhase(); // Phase 2 (index 1)
        progress.following.Add(1);
        progress.objects[1] = new MissionObjectState
        {
            def = progress.Phase.objects.Single(o => o.id == 1),
            spot = new StaticWorldObject { pos_x = 54200, pos_y = 2895, pos_z = -16700 }
        };
        progress.waypoints.Add(new MissionWaypoint { x = 54200, y = 2945, z = -16700 });
        progress.exits.Add(new double[] { 54200, 145, -16700 });

        var client = ClientFor(progress, 54200, 2895, -16700);
        AddNpc(client, 1, "Fissure", 54120, 2895, -16680);

        Assert.True(TickEscorts(client, progress, 54200, 2895, -16700));
        Assert.True(progress.IsDone(1));
        Assert.False(progress.IsDone(2));
        Assert.Contains((ushort)1, progress.following);
        Assert.True(MissionRuntime.ReadyExitEscort(client, progress, 54200, 2895, -16700));
        Assert.True(ZionAfter1212EscortProof.CanApproach(progress.Capture(0, client.playerData.missionMobs), mission, 2));
    }

    [Fact]
    public void ChainedNpcEscortKeepsFollowerUntilFinalEscortCompletes()
    {
        // The Zero One (201302) Phase 4: Goal 4 "Lead Zverev to Aaron Upson" (npc:6)
        // is followed by Goal 6 "Lead Zverev outside" (exit) and Phase 5 Goal 1 (object:1).
        var mission = LoadMission("machines_1_3_2_the_zero_one.xml");
        var progress = new MissionProgress(mission);
        progress.NextPhase(); // Phase 2
        progress.NextPhase(); // Phase 3
        progress.NextPhase(); // Phase 4 (index 3)
        progress.Complete(progress.Phase.missionObjectives.Single(o => o.goal == 1));
        progress.Complete(progress.Phase.missionObjectives.Single(o => o.goal == 3));
        progress.following.Add(3);

        var client = ClientFor(progress, 12000, 500, -8000);
        AddNpc(client, 3, "Zverev", 12050, 500, -8020);
        AddNpc(client, 6, "Aaron Upson", 12100, 500, -8000);

        Assert.True(TickEscorts(client, progress, 12000, 500, -8000));
        Assert.True(progress.IsDone(4));
        Assert.Contains((ushort)3, progress.following);
    }

    [Fact]
    public void TerminalObjectAndNpcEscortsReleaseFollower()
    {
        // Under Warranty (201205) Phase 2 Goal 3 ("Lead Stewart to the active computer") has no
        // further Escort for Stewart (npc=1): Stewart stops following once he reaches the computer.
        var warranty = LoadMission("machines_1_2_5_under_warranty.xml");
        var wp = new MissionProgress(warranty);
        wp.NextPhase(); // Phase 2
        wp.Complete(wp.Phase.missionObjectives.Single(o => o.goal == 2));
        wp.following.Add(1);
        wp.objects[2] = new MissionObjectState
        {
            def = wp.Phase.objects.Single(o => o.id == 2),
            spot = new StaticWorldObject { pos_x = 22000, pos_y = 1000, pos_z = 14000 }
        };
        var wc = ClientFor(wp, 22000, 1000, 14000);
        AddNpc(wc, 1, "Stewart The Mechanic", 22050, 1000, 14030);

        Assert.True(TickEscorts(wc, wp, 22000, 1000, 14000));
        Assert.True(wp.IsDone(3));
        Assert.DoesNotContain((ushort)1, wp.following);

        // Revenge (101215) Phase 3 Goal 1 ("Lead Fissure to the extraction team") is Fissure's
        // final Escort: she stops following once she reaches npc:2.
        var revenge = LoadMission("zion_1_2_15_revenge.xml");
        var rp = new MissionProgress(revenge);
        rp.NextPhase(); // Phase 2
        rp.NextPhase(); // Phase 3 (index 2)
        rp.following.Add(1);
        var rc = ClientFor(rp, 30000, 500, -10000);
        AddNpc(rc, 1, "Fissure", 30050, 500, -10010);
        AddNpc(rc, 2, "Zion Martial Arts Initiate", 30080, 500, -10000);

        Assert.True(TickEscorts(rc, rp, 30000, 500, -10000));
        Assert.True(rp.IsDone(1));
        Assert.DoesNotContain((ushort)1, rp.following);
    }

    [Fact]
    public void HardlineEscortKeepsFollowerOnlyWhenAnotherEscortRemains()
    {
        var xml = new XmlDocument();
        xml.LoadXml("""
            <mission id="999901" title="Hardline Chain">
              <npc id="1" handle="Operative" type="FRIENDLY" at="1" />
              <phase>
                <objective goal="1" text="Bring Operative to a hardline" type="Escort" npc="1" to="hardline" />
                <objective goal="2" text="Escort Operative out" type="Escort" npc="1" to="exit" after="1" />
              </phase>
            </mission>
            """);
        var chained = new MissionProgress(MissionXml.Parse(xml.DocumentElement!));
        chained.following.Add(1);
        var cc = ClientFor(chained, 1000, 100, 2000);
        AddNpc(cc, 1, "Operative", 1050, 100, 2020);
        MissionRuntime.OnHardline(cc, upload: false);
        Assert.True(chained.IsDone(1));
        Assert.Contains((ushort)1, chained.following);

        var terminalXml = new XmlDocument();
        terminalXml.LoadXml("""
            <mission id="999902" title="Hardline Terminal">
              <npc id="1" handle="Operative" type="FRIENDLY" at="1" />
              <phase>
                <objective goal="1" text="Bring Operative to a hardline" type="Escort" npc="1" to="hardline" />
              </phase>
            </mission>
            """);
        var terminal = new MissionProgress(MissionXml.Parse(terminalXml.DocumentElement!));
        terminal.following.Add(1);
        var tc = ClientFor(terminal, 1000, 100, 2000);
        AddNpc(tc, 1, "Operative", 1050, 100, 2020);
        MissionRuntime.OnHardline(tc, upload: false);
        Assert.True(terminal.IsDone(1));
        Assert.DoesNotContain((ushort)1, terminal.following);
    }
}
