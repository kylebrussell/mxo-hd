using System.Runtime.CompilerServices;
using System.Xml;
using hds;

namespace hds.Tests;

/// <summary>
/// Stock 7.6005 mission timer RPC (80 a5 SecondsRemaining) and timed-out mission failure (80 a2 status=2),
/// milestone scheduling, area-entry gating, multi-timer ordering, relog restoration, and phase reset.
/// </summary>
public class MissionTimerTests
{
    private const string TimedXml = @"<mission id=""901"" title=""Timed"" description=""D"">
        <npc id=""1"" handle=""Guide"" type=""FRIENDLY"" at=""1"" rsi=""1"" />
        <npc id=""2"" handle=""Marker"" type=""FRIENDLY"" at=""2"" rsi=""1"" />
        <phase site=""Normal"" leave=""0"">
          <objective goal=""1"" text=""Talk to Guide"" type=""Talk"" npc=""1"" />
          <objective goal=""2"" text=""Hold out for twenty seconds"" type=""Survive"" seconds=""20"" after=""1"" />
          <objective goal=""3"" text=""Act fast"" type=""Talk"" npc=""1"" limit=""90"" after=""2"" />
        </phase>
        <phase site=""Normal"" leave=""0"">
          <objective goal=""100"" text=""Talk within twenty seconds"" type=""Talk"" npc=""2"" limit=""20"" />
        </phase>
      </mission>";

    private static Mission Parse(string xml = TimedXml)
    {
        XmlDocument doc = new XmlDocument();
        doc.LoadXml(xml);
        return MissionXml.Parse(doc.DocumentElement!)!;
    }

    private static MissionObjective Goal(MissionProgress progress, int goal) =>
        progress.Phase!.missionObjectives.Single(o => o.goal == goal);

    private static (MissionProgress progress, Action<double> wait) Start(string xml = TimedXml)
    {
        double now = 0;
        MissionProgress progress = new MissionProgress(Parse(xml)) { clock = () => now };
        return (progress, seconds => now += seconds);
    }

    [Fact]
    public void BuildMissionTimeRemainingMatchesClientDllWireLayout()
    {
        // client.dll 0x6213a3ae: 6-byte packet, header 80 a5, u32 LE SecondsRemaining at +2.
        byte[] twenty = ServerPackets.BuildMissionTimeRemaining(20);
        Assert.Equal(new byte[] { 0x80, 0xa5, 0x14, 0x00, 0x00, 0x00 }, twenty);

        byte[] fifteenMinutes = ServerPackets.BuildMissionTimeRemaining(900);
        Assert.Equal(new byte[] { 0x80, 0xa5, 0x84, 0x03, 0x00, 0x00 }, fifteenMinutes);
    }

    [Fact]
    public void BuildMissionFailedUsesProvenStatusCodes()
    {
        // client.dll 0x622103a4: status 1 = failed (0x7c00001e), status 2 = timed out (0x7c00001f).
        byte[] failed = ServerPackets.BuildMissionFailed();
        Assert.Equal(26, failed.Length);
        Assert.Equal(0x80, failed[0]);
        Assert.Equal(0xa2, failed[1]);
        Assert.Equal(ServerPackets.MissionFailedStatus, failed[2]);

        byte[] timedOut = ServerPackets.BuildMissionFailed(ServerPackets.MissionTimedOutStatus);
        Assert.Equal(26, timedOut.Length);
        Assert.Equal(0x80, timedOut[0]);
        Assert.Equal(0xa2, timedOut[1]);
        Assert.Equal(0x02, timedOut[2]);
    }

    [Fact]
    public void SendMissionTimeRemainingIgnoresZero()
    {
        WorldClient client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        client.messageQueue = new MessageQueue();
        new ServerPackets().SendMissionTimeRemaining(client, 0);
        Assert.Empty(client.messageQueue.RPCMessagesQueue);

        new ServerPackets().SendMissionTimeRemaining(client, 15);
        SequencedMessage msg = Assert.Single(client.messageQueue.RPCMessagesQueue.Cast<SequencedMessage>());
        byte[] payload = msg.content[(msg.content[0] >= 128 ? 2 : 1)..];
        Assert.Equal(new byte[] { 0x80, 0xa5, 0x0f, 0x00, 0x00, 0x00 }, payload);
    }

    [Fact]
    public void HoldOutAnnouncesStartThenMilestonesAndNeverZero()
    {
        (MissionProgress progress, Action<double> wait) = Start();
        Assert.Null(progress.NextTimerAnnouncement()); // untimed goal 1 open

        progress.Complete(Goal(progress, 1)); // opens 20s Survive goal 2 and starts its clock
        Assert.Equal(20u, progress.NextTimerAnnouncement());
        Assert.Null(progress.NextTimerAnnouncement()); // same tick does not repeat

        wait(4.5);
        Assert.Null(progress.NextTimerAnnouncement()); // 15.5s left, before 15s milestone

        wait(0.5);
        Assert.Equal(15u, progress.NextTimerAnnouncement());
        Assert.Null(progress.NextTimerAnnouncement());

        wait(5.0);
        Assert.Equal(10u, progress.NextTimerAnnouncement());

        wait(5.0);
        Assert.Equal(5u, progress.NextTimerAnnouncement());

        wait(4.9);
        Assert.Null(progress.NextTimerAnnouncement()); // 0.1s left, no milestone below 5s

        wait(0.1);
        Assert.Null(progress.NextTimerAnnouncement()); // at 0s, expired: never sends 0
        Assert.Equal(2, Assert.Single(progress.DueSurvivals()).goal);
    }

    [Fact]
    public void TickStallSkipsStaleMilestones()
    {
        (MissionProgress progress, Action<double> wait) = Start();
        progress.Complete(Goal(progress, 1));
        Assert.Equal(20u, progress.NextTimerAnnouncement());

        // A 12-second stall jumps past both 15s and 10s; emit only the latest crossed milestone (10s).
        wait(12.0);
        Assert.Equal(10u, progress.NextTimerAnnouncement());
        Assert.Null(progress.NextTimerAnnouncement());

        wait(3.0);
        Assert.Equal(5u, progress.NextTimerAnnouncement());
    }

    [Fact]
    public void GeneratedPhaseDeadlineWaitsForAreaEntry()
    {
        (MissionProgress progress, Action<double> wait) = Start();
        Assert.True(progress.NextPhase());

        // Phase 2 has a generated site and a 20s limit open from the start: no 80 a5 while travelling.
        wait(30.0);
        Assert.Empty(progress.DueSurvivals());
        Assert.Null(progress.NextTimerAnnouncement());
        Assert.Null(progress.CurrentTimerRemaining());

        progress.entered = true;
        Assert.Empty(progress.DueSurvivals()); // starts goal 100 clock at t=30
        Assert.Equal(20u, progress.CurrentTimerRemaining());
        Assert.Equal(20u, progress.NextTimerAnnouncement());

        wait(5.0);
        Assert.Equal(15u, progress.NextTimerAnnouncement());
        Assert.Null(progress.Overdue());

        wait(15.0);
        Assert.Null(progress.NextTimerAnnouncement());
        Assert.Equal(100, progress.Overdue()!.goal);
    }

    [Fact]
    public void RelogRestoreReannouncesRemainingTimeWithoutPersistingAnnouncementState()
    {
        double t1 = 100.0;
        Mission mission = Parse();
        MissionProgress before = new MissionProgress(mission) { clock = () => t1 };
        before.Complete(Goal(before, 1)); // goal 2: 20s Survive
        Assert.Equal(20u, before.NextTimerAnnouncement());

        t1 += 7.3; // 12.7s remaining
        MissionProgress.SavedState saved = before.Capture(1, Array.Empty<Mob>());
        Assert.True(saved.GoalElapsed.TryGetValue(2, out double elapsed));
        Assert.InRange(elapsed, 7.29, 7.31);

        // Fresh process / relog at a different monotonic clock base: timerAnnounced starts empty.
        double t2 = 5000.0;
        MissionProgress restored = MissionProgress.Restore(mission, saved, () => t2);
        Assert.Equal(13u, restored.NextTimerAnnouncement()); // ceiling of 12.7s
        Assert.Null(restored.NextTimerAnnouncement());

        t2 += 2.7; // 10.0s remaining
        Assert.Equal(10u, restored.NextTimerAnnouncement());

        t2 += 5.0; // 5.0s remaining
        Assert.Equal(5u, restored.NextTimerAnnouncement());
    }

    [Fact]
    public void MultipleActiveTimedGoalsTrackSoonestThenFallBackToNext()
    {
        const string twoTimers = @"<mission id=""902"" title=""Two"" description=""D"">
            <phase leave=""0"">
              <objective goal=""1"" text=""Short hold"" type=""Survive"" seconds=""15"" />
              <objective goal=""2"" text=""Long limit"" type=""Talk"" npc=""1"" limit=""60"" />
            </phase>
          </mission>";
        (MissionProgress progress, Action<double> wait) = Start(twoTimers);
        Assert.Empty(progress.DueSurvivals()); // starts both clocks

        // Soonest is goal 1 (15s), not goal 2 (60s).
        Assert.Equal(15u, progress.NextTimerAnnouncement());
        wait(5.0);
        Assert.Equal(10u, progress.NextTimerAnnouncement());
        wait(5.0);
        Assert.Equal(5u, progress.NextTimerAnnouncement());

        wait(5.0); // goal 1 completes; goal 2 has 45s left
        progress.Complete(Assert.Single(progress.DueSurvivals()));
        Assert.Equal(45u, progress.NextTimerAnnouncement());

        wait(15.0);
        Assert.Equal(30u, progress.NextTimerAnnouncement());
    }

    [Fact]
    public void NextPhaseClearsTimerAnnouncementHistory()
    {
        const string repeatingGoalIds = @"<mission id=""903"" title=""Repeat"" description=""D"">
            <phase leave=""0"">
              <objective goal=""1"" text=""Phase 1 hold"" type=""Survive"" seconds=""10"" />
            </phase>
            <phase leave=""0"">
              <objective goal=""1"" text=""Phase 2 hold"" type=""Survive"" seconds=""10"" />
            </phase>
          </mission>";
        (MissionProgress progress, _) = Start(repeatingGoalIds);
        progress.DueSurvivals();
        Assert.Equal(10u, progress.NextTimerAnnouncement());
        Assert.Null(progress.NextTimerAnnouncement());

        Assert.True(progress.NextPhase());
        progress.DueSurvivals();
        Assert.Equal(10u, progress.NextTimerAnnouncement()); // goal id 1 reused in phase 2 announces again
    }

    [Fact]
    public void FailedProgressStopsAnnouncing()
    {
        (MissionProgress progress, _) = Start();
        progress.Complete(Goal(progress, 1));
        progress.failed = true;
        Assert.Null(progress.CurrentTimerRemaining());
        Assert.Null(progress.NextTimerAnnouncement());
    }
}
