using System.Runtime.CompilerServices;
using System.Text;
using System.Xml;
using hds;
using hds.shared;

namespace hds.Tests;

public class MissionComputerHackTests
{
    [Theory]
    [InlineData(1, 335)]
    [InlineData(2, 335)]
    [InlineData(19, 6030)]
    [InlineData(50, 16415)]
    public void HackExperienceUsesTheShippedWeaklingBasisWithoutAKillLevelFactor(int level, int experience) =>
        Assert.Equal((uint)experience, MissionPersistence.ComputerHackExperience(level));

    [Fact]
    public void TheOptionalCamilloHackNeedsTheLiveHackerAbilityAndTheCurrentHackAction()
    {
        var xml = new XmlDocument();
        xml.Load(DataLoader.DataPath("missions", "machines_1_1_3_scheduled_for_deletion.xml"));
        var (client, progress, view) = Start(xml, 3);

        Assert.True(progress.Phase.missionObjectives[0].optional);
        Assert.True(progress.Phase.missionObjectives[0].computerHack);
        Assert.Equal(MissionStaging.ComputerHack, progress.objects[1].shownState);

        Use(client, view, 4, 7);
        Assert.False(progress.IsDone(1));
        Assert.Single(Rpcs(client), rpc => HackLine(rpc, MissionRuntime.HackComputerAbilityFailed));
        Assert.DoesNotContain(Rpcs(client), rpc => HackLine(rpc, MissionRuntime.HackComputerSuccess));
        Assert.DoesNotContain(Rpcs(client), bytes => Encoding.ASCII.GetString(bytes).Contains("Load Hacker"));

        client.playerData.passives.Loaded[52] = 2;
        Use(client, view, 5, 7); // Take does not execute the authored Hack.
        Use(client, view, 4, 6); // A retired view generation cannot execute it.
        Assert.False(progress.IsDone(1));
        Assert.Equal(MissionStaging.ComputerHack, progress.objects[1].shownState);
        Assert.DoesNotContain(Rpcs(client), CompletedHack);

        Use(client, view, 4, 7);
        // The bar starts first (80 ac naming Hacker and use 4 for 9.4 s); the goal waits for it.
        Assert.False(progress.IsDone(1));
        Assert.Single(Rpcs(client), rpc => rpc.SequenceEqual(ComputerHackActivation.StartPacket((float)ComputerHackActivation.Duration(0))));
        var pending = ComputerHackActivation.CurrentFor(client);
        Assert.NotNull(pending);
        Use(client, view, 4, 7); // A second Hack while the bar runs starts nothing.
        Assert.Same(pending, ComputerHackActivation.CurrentFor(client));
        Finish(client, pending!);
        Assert.Null(ComputerHackActivation.CurrentFor(client));
        Assert.True(progress.IsDone(1));
        Assert.False(progress.IsDone(2));
        Assert.False(progress.IsDone(3));
        Assert.Equal(MissionStaging.ComputerIdle, progress.objects[1].shownState);
        Assert.Single(Rpcs(client), CompletedHack);
        Assert.Single(Rpcs(client), rpc => HackLine(rpc, MissionRuntime.HackComputerSuccess));
    }

    [Fact]
    public void AnUnmarkedComputerSearchStillCompletesWithoutHacker()
    {
        var xml = new XmlDocument();
        xml.LoadXml("""
            <mission id="999" title="Search">
              <phase>
                <object id="1" kind="Computer" />
                <objective goal="1" type="Search" object="1" text="Find information" />
                <objective goal="2" type="Talk" npc="1" text="Continue" />
              </phase>
            </mission>
            """);
        var (client, progress, view) = Start(xml, 3);

        Use(client, view, 4, 7);

        Assert.True(progress.IsDone(1));
        Assert.False(AbilityPassives.IsLoaded(client, 52));
        Assert.Single(Rpcs(client), CompletedHack);
        Assert.DoesNotContain(Rpcs(client), rpc => HackLine(rpc, MissionRuntime.HackComputerSuccess));
    }

    [Fact]
    public void MovingOrLosingTheComputerCancelsTheBarWithoutAResult()
    {
        var xml = new XmlDocument();
        xml.Load(DataLoader.DataPath("missions", "machines_1_1_3_scheduled_for_deletion.xml"));
        var (client, progress, view) = Start(xml, 3);
        client.playerData.passives.Loaded[52] = 2;

        Use(client, view, 4, 7);
        var pending = ComputerHackActivation.CurrentFor(client)!;
        Assert.Null(ComputerHackActivation.CancelReason(client, pending));
        client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(ComputerHackActivation.MoveToleranceUnits + 1, 0, 0));
        Assert.Equal(ComputerHackActivation.CancelMovement, ComputerHackActivation.CancelReason(client, pending));
        Finish(client, pending);
        Assert.False(progress.IsDone(1));
        Assert.Null(ComputerHackActivation.CurrentFor(client));
        Assert.Contains(Rpcs(client), rpc => rpc.SequenceEqual(new byte[] { 0x80, 0xad, 0x34, 0, 0, 0, 1 }));
        Assert.DoesNotContain(Rpcs(client), rpc => HackLine(rpc, MissionRuntime.HackComputerSuccess));

        client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(0, 0, 0));
        Use(client, view, 4, 7);
        pending = ComputerHackActivation.CurrentFor(client)!;
        progress.objects.Remove(1);
        Assert.Equal(ComputerHackActivation.CancelInteract, ComputerHackActivation.CancelReason(client, pending));
        ComputerHackActivation.Cancel(client, pending, ComputerHackActivation.CancelInteract, flush: false);
        Assert.False(progress.IsDone(1));
    }

    private static (WorldClient, MissionProgress, ClientView) Start(XmlDocument xml, ushort goid)
    {
        var progress = new MissionProgress(MissionXml.Parse(xml.DocumentElement!));
        var client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        client.playerData = new ClientData();
        client.playerData.setOnWorld(true);
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(0, 0, 0));
        client.playerData.missionProgress = progress;
        client.viewMan = new ViewManager();
        client.messageQueue = new MessageQueue();
        var view = client.viewMan.addView(1000, goid);
        view.spawnId = 7;
        var state = new MissionObjectState { def = progress.Phase.objects[0], goid = goid, entity = view.entityId };
        state.shownState = MissionStaging.ComputerStateFor(progress, state);
        progress.objects.Add(state.def.id, state);
        return (client, progress, view);
    }

    private static void Finish(WorldClient client, ComputerHackActivation.Pending pending)
    {
        using var output = MissionOutput.Begin(client.messageQueue);
        var previous = Store.currentClient;
        try { Store.currentClient = client; MissionRuntime.FinishComputerHack(client, pending); output.Commit(); }
        finally { Store.currentClient = previous; }
    }

    private static void Use(WorldClient client, ClientView view, byte action, byte spawn)
    {
        using var pending = MissionOutput.Begin(client.messageQueue);
        var previous = Store.currentClient;
        try
        {
            Store.currentClient = client;
            byte[] body = { (byte)view.ViewID, (byte)(view.ViewID >> 8), spawn, 0, action, 0 };
            new ObjectInteractionHandler().processObjectDynamic(ref body);
            pending.Commit();
        }
        finally
        {
            Store.currentClient = previous;
        }
    }

    private static IEnumerable<byte[]> Rpcs(WorldClient client) =>
        client.messageQueue.RPCMessagesQueue.Cast<SequencedMessage>()
            .Select(message => message.content[(message.content[0] >= 128 ? 2 : 1)..]);

    // 81 67 combat-log line from the caster about Hacker 52 (serverrules.py ComputerHack abilityMessageToCaster).
    private static bool HackLine(byte[] rpc, uint stringId) =>
        rpc.Length > 14 && rpc[0] == 0x81 && rpc[1] == 0x67 && BitConverter.ToUInt32(rpc, 6) == stringId && rpc[10] == 1 &&
        BitConverter.ToUInt32(rpc, 11) == 52;

    private static bool CompletedHack(byte[] rpc) =>
        rpc.Length > 5 && rpc[0] == 0x80 && rpc[1] == 0xa0 && rpc[2] == 1 && rpc[5] == 1;
}
