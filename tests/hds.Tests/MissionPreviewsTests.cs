using System.Collections.Generic;
using System.Threading;
using hds;
using R = hds.Tests.MissionOpenFloorAdmissionRegressionTests;

namespace hds.Tests;

// The chooser and sender stand-ins are process-wide, so nothing else may preview while these run.
[Collection("OpenFloorGeometryJobs")]
public class MissionPreviewsTests
{
    private static Mission Placed()
    {
        var m = R.Definition(false); // no generated site: no preview to choose
        Assert.False(MissionPreviews.Generated(m));
        return m;
    }

    private static void Until(Func<bool> done)
    {
        var clock = System.Diagnostics.Stopwatch.StartNew();
        while (!done() && clock.Elapsed < TimeSpan.FromSeconds(30)) Thread.Sleep(20);
        Assert.True(done());
    }

    [Fact]
    public void AListedMissionsPreviewIsChosenOffThePacketThreadAndItsInfoIsAnsweredAtOnce()
    {
        var c = R.Client(); var m = R.Definition(); var site = new MissionSite();
        var sent = new List<(Mission, ushort)>();
        int choices = 0;
        MissionPreviews.ChooserForTests = _ => { Interlocked.Increment(ref choices); return site; };
        MissionPreviews.SenderForTests = (_, mission, txn, estimate) => { lock (sent) sent.Add((mission, txn)); };
        try
        {
            MissionPreviews.Prefetch(c, new[] { m, Placed() });
            var job = MissionPreviews.JobFor(c.playerData, m);
            Assert.NotNull(job);
            Assert.True(job.Wait(TimeSpan.FromSeconds(30)));
            // The same list again keeps the preview already chosen
            MissionPreviews.Prefetch(c, new[] { m });
            Assert.Same(job, MissionPreviews.JobFor(c.playerData, m));
            Assert.Equal(1, choices);

            Assert.True(MissionPreviews.SendInfo(c, m, 7, 1));
            Assert.Equal(new[] { (m, (ushort)7) }, sent);
            Assert.True(MissionPreviews.TryTake(c.playerData, m, out var taken));
            Assert.Same(site, taken);
            Assert.False(MissionPreviews.TryTake(c.playerData, m, out _)); // taken once, into missionPreview
        }
        finally { MissionPreviews.ChooserForTests = null; MissionPreviews.SenderForTests = null; }
    }

    [Fact]
    public void AnInfoWhosePreviewIsStillBeingChosenIsAnsweredLaterAndInOrder()
    {
        var c = R.Client(); var m = R.Definition(); var placed = Placed(); var site = new MissionSite();
        var sent = new List<(Mission, ushort)>();
        var gate = new ManualResetEventSlim(false);
        MissionPreviews.ChooserForTests = _ => site;
        MissionPreviews.BeforeChooseForTests = () => gate.Wait(TimeSpan.FromSeconds(30));
        MissionPreviews.SenderForTests = (_, mission, txn, estimate) => { lock (sent) sent.Add((mission, txn)); };
        try
        {
            // No list first: the info request starts its own preview and returns without answering
            Assert.False(MissionPreviews.SendInfo(c, m, 8, 1));
            // A mission with nothing to preview still waits its turn behind it
            Assert.False(MissionPreviews.SendInfo(c, placed, 9, 1));
            Thread.Sleep(300);
            lock (sent) Assert.Empty(sent);
            gate.Set();
            Until(() => { lock (sent) return sent.Count == 2; });
            Assert.Equal(new[] { (m, (ushort)8), (placed, (ushort)9) }, sent);
            Assert.True(MissionPreviews.TryTake(c.playerData, m, out var taken));
            Assert.Same(site, taken);
            // Nothing queued now: the next answer is immediate
            Assert.True(MissionPreviews.SendInfo(c, placed, 10, 1));
        }
        finally
        {
            gate.Set();
            MissionPreviews.ChooserForTests = null; MissionPreviews.BeforeChooseForTests = null; MissionPreviews.SenderForTests = null;
        }
    }

    [Fact]
    public void ASlowPreviewsInfoGoesWithTheEstimatedDistanceAndThePreviewLandsLater()
    {
        var c = R.Client(); var m = R.Definition(); var site = new MissionSite();
        c.playerData.currentMissionList = new List<Mission> { m }; c.playerData.selectedMissionIndex = 0;
        var sent = new List<bool>();
        var gate = new ManualResetEventSlim(false);
        MissionPreviews.ChooserForTests = _ => site;
        MissionPreviews.BeforeChooseForTests = () => gate.Wait(TimeSpan.FromSeconds(30));
        MissionPreviews.SenderForTests = (_, _, _, estimate) => { lock (sent) sent.Add(estimate); };
        try
        {
            var clock = System.Diagnostics.Stopwatch.StartNew();
            Assert.False(MissionPreviews.SendInfo(c, m, 12, 1));
            Until(() => { lock (sent) return sent.Count == 1; });
            // Answered after the grace period, not after the choice, and with the estimate
            Assert.True(clock.Elapsed.TotalSeconds >= MissionPreviews.GraceSeconds - 0.05);
            Assert.True(clock.Elapsed.TotalSeconds < MissionPreviews.GraceSeconds + 5);
            Assert.Equal(new[] { true }, sent);
            Assert.Null(c.playerData.missionPreview);
            gate.Set();
            // The choice finishes later and is kept for the accept of the still-selected mission
            Until(() => c.playerData.missionPreviewFor == m);
            Assert.Same(site, c.playerData.missionPreview);
        }
        finally
        {
            gate.Set();
            MissionPreviews.ChooserForTests = null; MissionPreviews.BeforeChooseForTests = null; MissionPreviews.SenderForTests = null;
        }
    }

    [Fact]
    public void AnAcceptWaitsForThePreviewStillBeingChosenThenUsesIt()
    {
        var c = R.Client(); var m = R.Definition(); var site = new MissionSite();
        var gate = new ManualResetEventSlim(false);
        MissionPreviews.ChooserForTests = _ => site;
        MissionPreviews.BeforeChooseForTests = () => gate.Wait(TimeSpan.FromSeconds(30));
        try
        {
            Assert.Null(MissionPreviews.AwaitForAccept(c, m)); // nothing previewed: nothing to wait for
            MissionPreviews.Prefetch(c, new[] { m });
            var waiting = MissionPreviews.AwaitForAccept(c, m);
            Assert.NotNull(waiting);
            Assert.False(waiting.IsCompleted);
            gate.Set();
            Assert.True(waiting.Wait(TimeSpan.FromSeconds(30)));
            // Done: the accept lands it as the mission's preview, and then has nothing more to wait for
            Assert.Null(MissionPreviews.AwaitForAccept(c, m));
            Assert.Same(site, c.playerData.missionPreview);
            Assert.Same(m, c.playerData.missionPreviewFor);
            Assert.Null(MissionPreviews.AwaitForAccept(c, m));
        }
        finally
        {
            gate.Set();
            MissionPreviews.ChooserForTests = null; MissionPreviews.BeforeChooseForTests = null;
        }
    }

    [Fact]
    public void AnInfoRequestRunsAListedPreviewOnlyOnce()
    {
        var c = R.Client(); var m = R.Definition(); var site = new MissionSite();
        int choices = 0;
        var gate = new ManualResetEventSlim(false);
        var sent = new List<ushort>();
        MissionPreviews.ChooserForTests = _ => { Interlocked.Increment(ref choices); return site; };
        MissionPreviews.BeforeChooseForTests = () => gate.Wait(TimeSpan.FromSeconds(30));
        MissionPreviews.SenderForTests = (_, _, txn, estimate) => { lock (sent) sent.Add(txn); };
        try
        {
            MissionPreviews.Prefetch(c, new[] { m });
            Assert.False(MissionPreviews.SendInfo(c, m, 11, 1));
            gate.Set();
            Until(() => { lock (sent) return sent.Count == 1; });
            Assert.Equal(1, choices);
        }
        finally
        {
            gate.Set();
            MissionPreviews.ChooserForTests = null; MissionPreviews.BeforeChooseForTests = null; MissionPreviews.SenderForTests = null;
        }
    }
}
