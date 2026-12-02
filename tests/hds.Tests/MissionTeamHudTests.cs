using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using hds;
using hds.shared;
using hds.world.Structures;

namespace hds.Tests;

[Collection("MissionTeamRestore")]
public class MissionTeamHudTests
{
    private const ushort Instance = 47;

    private static WorldClient Client(uint id, string name)
    {
        var c = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        c.playerData = new ClientData(); c.playerData.setCharID(id); c.playerData.setDistrictId(1); c.playerData.setOnWorld(true);
        c.playerInstance = new PlayerCharacter(); c.messageQueue = new MessageQueue();
        var bytes = new byte[32]; Encoding.ASCII.GetBytes(name).CopyTo(bytes, 0);
        c.playerInstance.CharacterName.setValue(bytes);
        c.LivenessClock = () => 1; c.Alive = true;
        typeof(WorldClient).GetField("lastFlushTick", BindingFlags.NonPublic | BindingFlags.Instance)!.SetValue(c, long.MaxValue);
        return c;
    }

    private static byte[][] Rpcs(WorldClient c) => c.messageQueue.RPCMessagesQueue.Cast<SequencedMessage>()
        .Select(m => m.content[(m.content[0] >= 128 ? 2 : 1)..]).ToArray();
    private static byte[][] Objects(WorldClient c) => c.messageQueue.ObjectMessagesQueue.Cast<SequencedMessage>()
        .Select(m => m.content).ToArray();
    private static void Drain(params WorldClient[] clients)
    {
        foreach (var c in clients) { c.messageQueue.RPCMessagesQueue.Clear(); c.messageQueue.ObjectMessagesQueue.Clear(); }
    }
    private static bool Is(byte[] r, byte a, byte b) => r.Length >= 2 && r[0] == a && r[1] == b;
    private static byte[][] Rows(WorldClient c) => Rpcs(c).Where(r => Is(r, 0x80, 0xa0)).ToArray();
    private static bool Contains(byte[] haystack, byte[] needle) =>
        Enumerable.Range(0, Math.Max(0, haystack.Length - needle.Length + 1)).Any(i => haystack.AsSpan(i, needle.Length).SequenceEqual(needle));

    private sealed class Fixture : IDisposable
    {
        internal readonly WorldClient Holder = Client(91001, "TeamHolder"), Helper = Client(91002, "TeamHelper"), Outsider = Client(91003, "TeamOutsider");
        internal readonly Mission Mission;
        internal readonly MissionProgress Progress;
        internal readonly MissionObjective Get, Give;
        internal readonly LiveTeam Team;
        internal double Now = 100;
        private readonly Dictionary<string, WorldClient> previousClients = WorldServer.Clients;
        private readonly Func<double> previousClock = MissionTeamHud.Clock;

        internal Fixture()
        {
            Store.world ??= new WorldServer();
            Mission = new Mission { id = 399913, title = "Team Helper Fixture", district = 1, contact = "Flood", org = 3 };
            var phase = new MissionPhase { briefing = "Team helper briefing for {player}." };
            Get = new MissionObjective { goal = 1, description = "Get the dossier", type = MissionGoalType.Get, npcId = 1, item = 6799 };
            Give = new MissionObjective { goal = 2, description = "Give the dossier", type = MissionGoalType.Give, npcId = 2, item = 6799, afterGoal = 1 };
            phase.missionObjectives.Add(Get); phase.missionObjectives.Add(Give);
            Mission.phases.Add(phase);
            Progress = new MissionProgress(Mission);
            Holder.playerData.activeMission = Mission; Holder.playerData.missionProgress = Progress;
            Holder.playerData.missionInstanceCounter = Instance;
            Team = SocialGroups.Instance.CreateTeam(91001, "TeamHolder");
            SocialGroups.Instance.AddTeamMember(Team.Id, 91002, "TeamHelper");
            WorldServer.Clients = new() { { "holder", Holder }, { "helper", Helper }, { "outsider", Outsider } };
            MissionTeamHud.Clock = () => Now;
            MissionTeamHud.ResetForTests();
        }

        public void Dispose()
        {
            foreach (uint id in new uint[] { 91001, 91002, 91003 })
            {
                var team = SocialGroups.Instance.FindTeamOf(id);
                if (team != null) SocialGroups.Instance.RemoveTeamMember(team.Id, id);
            }
            MissionTeamHud.ResetForTests();
            MissionTeamHud.Clock = previousClock;
            WorldServer.Clients = previousClients;
        }
    }

    [Fact]
    public void TeammateHudShowsTheLeadersMissionAndFollowsItsGoals()
    {
        using var f = new Fixture();
        MissionTeamHud.Refresh(f.Helper);

        var name = Assert.Single(Rpcs(f.Helper), r => Is(r, 0x80, 0x9c));
        Assert.True(Contains(name, Encoding.ASCII.GetBytes("Team Helper Fixture\0")));
        Assert.Equal(Instance, BitConverter.ToUInt16(name, 12));
        Assert.Contains(Objects(f.Helper), o => Contains(o, new byte[] { 0x02, 0x00, 0x02, 0x80, 0x40, 0x00, 0x2f, 0x00, 0x02 }));
        var briefing = Assert.Single(Rpcs(f.Helper), r => Is(r, 0x80, 0xa3));
        Assert.True(Contains(briefing, Encoding.ASCII.GetBytes("for TeamHelper.")));
        var row = Assert.Single(Rows(f.Helper));
        Assert.Equal(1, row[2]); Assert.Equal(MissionRuntime.ObjectiveOpen, row[5]);
        Assert.Empty(Rpcs(f.Holder)); Assert.Empty(Objects(f.Holder));

        MissionTeamHud.Refresh(f.Outsider);
        MissionTeamHud.Refresh(f.Holder);
        Assert.Empty(Rpcs(f.Outsider)); Assert.Empty(Rpcs(f.Holder));

        // Unchanged progress sends nothing again.
        Drain(f.Helper);
        MissionTeamHud.Refresh(f.Helper);
        Assert.Empty(Rpcs(f.Helper)); Assert.Empty(Objects(f.Helper));

        // A completion right after the row was created waits for a later batch; the newly opened goal appears at once.
        f.Progress.Complete(f.Get);
        f.Now += 0.1;
        MissionTeamHud.Refresh(f.Helper);
        var opened = Assert.Single(Rows(f.Helper));
        Assert.Equal(2, opened[2]); Assert.Equal(MissionRuntime.ObjectiveOpen, opened[5]);
        Drain(f.Helper);
        f.Now += MissionTeamHud.CompletionDelaySeconds;
        MissionTeamHud.Refresh(f.Helper);
        var done = Assert.Single(Rows(f.Helper));
        Assert.Equal(1, done[2]); Assert.Equal(MissionRuntime.ObjectiveDone, done[5]);
        Drain(f.Helper);
        MissionTeamHud.Refresh(f.Helper);
        Assert.Empty(Rows(f.Helper));

        // The holder completes: the teammate gets the completion screen with no payment, and its MissionKey cleared.
        MissionTeamHud.NoteCompleted(f.Progress);
        f.Holder.playerData.activeMission = null; f.Holder.playerData.missionProgress = null;
        MissionTeamHud.Refresh(f.Helper);
        var end = Assert.Single(Rpcs(f.Helper), r => Is(r, 0x80, 0xa2));
        Assert.Equal(0, end[2]);
        Assert.Equal(0u, BitConverter.ToUInt32(end, 11)); Assert.Equal(0u, BitConverter.ToUInt32(end, 15));
        Assert.Contains(Objects(f.Helper), o => Contains(o, new byte[] { 0x02, 0x00, 0x02, 0x80, 0x40, 0x00, 0x00, 0x00, 0x00 }));
        Assert.Null(MissionTeamHud.For(91002));
        Assert.Empty(Rpcs(f.Holder));
    }

    [Fact]
    public void LeavingTheTeamAbortsTheTeammateHudButTheHolderKeepsItsMission()
    {
        using var f = new Fixture();
        MissionTeamHud.Refresh(f.Helper);
        Drain(f.Helper);

        SocialGroups.Instance.RemoveTeamMember(f.Team.Id, 91002);
        MissionTeamHud.Refresh(f.Helper);
        var end = Assert.Single(Rpcs(f.Helper), r => Is(r, 0x80, 0xa2));
        Assert.Equal(0x08, end[2]);
        Assert.Same(f.Progress, f.Holder.playerData.missionProgress);
        Assert.Empty(Rpcs(f.Holder));

        // A second refresh does not abort twice.
        Drain(f.Helper);
        MissionTeamHud.Refresh(f.Helper);
        Assert.Empty(Rpcs(f.Helper));

        // Rejoining shows it again; another district ends it.
        SocialGroups.Instance.AddTeamMember(f.Team.Id, 91002, "TeamHelper");
        MissionTeamHud.Refresh(f.Helper);
        Assert.Single(Rpcs(f.Helper), r => Is(r, 0x80, 0x9c));
        Drain(f.Helper);
        f.Helper.playerData.setDistrictId(2);
        MissionTeamHud.Refresh(f.Helper);
        Assert.Equal(0x08, Assert.Single(Rpcs(f.Helper), r => Is(r, 0x80, 0xa2))[2]);
    }

    [Fact]
    public void ATeammatesOwnMissionOrLeadershipIsNeverOverwritten()
    {
        using var f = new Fixture();
        MissionTeamHud.Refresh(f.Helper);
        Drain(f.Helper);

        // The teammate's own mission owns its HUD: the mirror is dropped without an abort, and never aborts later.
        var own = new Mission { id = 2202, district = 1 }; own.phases.Add(new MissionPhase());
        f.Helper.playerData.activeMission = own; f.Helper.playerData.missionProgress = new MissionProgress(own);
        MissionTeamHud.AfterCommit(f.Helper);
        MissionTeamHud.Refresh(f.Helper);
        Assert.Empty(Rpcs(f.Helper)); Assert.Empty(Objects(f.Helper));
        Assert.Null(MissionTeamHud.For(91002));
        f.Helper.playerData.activeMission = null; f.Helper.playerData.missionProgress = null;
        f.Holder.playerData.activeMission = null; f.Holder.playerData.missionProgress = null;
        MissionTeamHud.Refresh(f.Helper);
        Assert.Empty(Rpcs(f.Helper));

        // Only the leader's mission is shared: a member holding a mission is not mirrored to its leader.
        f.Helper.playerData.activeMission = own; f.Helper.playerData.missionProgress = new MissionProgress(own);
        MissionTeamHud.AfterCommit(f.Helper);
        MissionTeamHud.Refresh(f.Holder);
        Assert.Empty(Rpcs(f.Holder)); Assert.Empty(Objects(f.Holder));
    }

    [Fact]
    public void LeaderCommitRefreshesItsTeammatesOnly()
    {
        using var f = new Fixture();
        MissionTeamHud.AfterCommit(f.Holder);
        Assert.Single(Rpcs(f.Helper), r => Is(r, 0x80, 0x9c));
        Assert.Empty(Rpcs(f.Outsider)); Assert.Empty(Rpcs(f.Holder));
    }

    [Fact]
    public void HelperGetIgnoresViewsThatAreNotTheLeadersOpenGet()
    {
        using var f = new Fixture();
        var courier = new Mob { missionInstance = Instance, missionNpcId = 1 }; courier.setDistrict(1); courier.setEntityId(0x91000001);
        var receiver = new Mob { missionInstance = Instance, missionNpcId = 2 }; receiver.setDistrict(1); receiver.setEntityId(0x91000002);
        f.Holder.playerData.missionMobs.Add(courier); f.Holder.playerData.missionMobs.Add(receiver);
        var stranger = new Mob { missionInstance = Instance, missionNpcId = 1 }; stranger.setDistrict(1); stranger.setEntityId(0x91000003);

        Assert.False(MissionTeamProgress.TryHelperGet(f.Outsider, new ClientView(599, 5, courier.getEntityId())));
        Assert.False(MissionTeamProgress.TryHelperGet(f.Helper, new ClientView(599, 5, stranger.getEntityId())));
        Assert.False(MissionTeamProgress.TryHelperGet(f.Helper, new ClientView(599, 6, receiver.getEntityId())));
        Assert.False(MissionTeamProgress.TryHelperGet(f.Holder, new ClientView(599, 5, courier.getEntityId())));
        f.Helper.playerData.setDistrictId(2);
        Assert.False(MissionTeamProgress.TryHelperGet(f.Helper, new ClientView(599, 5, courier.getEntityId())));
        Assert.False(f.Progress.IsDone(1));
        Assert.Empty(f.Progress.itemSlots);
        Assert.Empty(Rpcs(f.Helper)); Assert.Empty(Rpcs(f.Holder));
    }

    [Fact]
    public void TeammateHudReceivesTimersAndTimeoutFailureStatus()
    {
        using var f = new Fixture();
        double now = 50.0;
        f.Progress.clock = () => now;
        f.Get.limit = 20;
        f.Progress.DueSurvivals(); // starts 20s deadline

        // Teammate joining mid-timer receives current remaining time via 80 a5.
        now += 3.2; // 16.8s remaining -> 17s
        MissionTeamHud.Refresh(f.Helper);
        var joinedTimer = Assert.Single(Rpcs(f.Helper), r => Is(r, 0x80, 0xa5));
        Assert.Equal(17u, BitConverter.ToUInt32(joinedTimer, 2));
        Assert.Empty(Rpcs(f.Outsider));

        // Subsequent leader timer broadcast forwards 80 a5 only to teammates viewing this mission.
        Drain(f.Helper, f.Outsider);
        MissionTeamHud.BroadcastTimer(f.Holder, 10);
        var forwarded = Assert.Single(Rpcs(f.Helper), r => Is(r, 0x80, 0xa5));
        Assert.Equal(10u, BitConverter.ToUInt32(forwarded, 2));
        Assert.Empty(Rpcs(f.Outsider));

        // Leader timeout ends the teammate's HUD with 80 a2 status=2 (timed out), not abort (status=8).
        Drain(f.Helper);
        MissionTeamHud.NoteFailed(f.Progress, ServerPackets.MissionTimedOutStatus);
        f.Holder.playerData.activeMission = null; f.Holder.playerData.missionProgress = null;
        MissionTeamHud.AfterCommit(f.Holder);
        var ended = Assert.Single(Rpcs(f.Helper), r => Is(r, 0x80, 0xa2));
        Assert.Equal(ServerPackets.MissionTimedOutStatus, ended[2]);
    }
}
