using System.Collections.Generic;
using System.Threading;
using hds;
using R = hds.Tests.MissionOpenFloorAdmissionRegressionTests;

namespace hds.Tests;

// BeforeChooseForTests is process-wide, so nothing else may choose a site while these run.
[Collection("OpenFloorGeometryJobs")]
public class MissionOpenFloorSiteChoicesTests
{
    private static MissionOpenFloorSiteChoices.Key Key(int phase, IEnumerable<MissionSite>? rejected = null, object? catalog = null, long started = 100) =>
        new(phase, started, 110, catalog ?? Catalog, null, rejected);
    private static readonly object Catalog = new();

    [Fact]
    public void ANoWaitAdmissionGetsPendingWhileTheSiteIsChosenThenReusesTheOneChoice()
    {
        R.LoadNav();
        var c = R.Client(); var m = R.Definition(); var p = new MissionProgress(m) { startedAt = 100 }; var (site, _) = R.QualifiedScene(); var catalog = new[] { site }; // one catalog, as MissionSites.For returns
        var gate = new ManualResetEventSlim(false);
        MissionOpenFloorSiteChoices.BeforeChooseForTests = () => gate.Wait(TimeSpan.FromSeconds(60));
        try
        {
            using (MissionOpenFloorGeometryJobs.NoWait())
            {
                // The phase change and an ordinary accept return at once: the choice is still held at the gate
                Assert.False(MissionOpenFloorAdmission.TryPrepare(c, p, 0, null!, out var plan, out var selected, out string why, catalog));
                Assert.Equal(MissionOpenFloorGeometryJobs.Pending, why);
                Assert.Null(plan); Assert.Null(selected);
                Assert.Equal(MissionOpenFloorSiteChoices.Work, MissionOpenFloorGeometryJobs.LastPendingWork);
                var job = MissionOpenFloorGeometryJobs.LastPending;
                Assert.NotNull(job); Assert.False(job.IsCompleted);

                // Asked again (the next mission tick, or the deferred accept polling): the same job, no second choice
                Assert.False(MissionOpenFloorAdmission.TryPrepare(c, p, 0, null!, out _, out _, out why, catalog));
                Assert.Equal(MissionOpenFloorGeometryJobs.Pending, why);
                Assert.Same(job, MissionOpenFloorGeometryJobs.LastPending);
                Assert.Equal(1, p.openFloorSiteChoices.Started);
                gate.Set();
                Assert.True(job.Wait(TimeSpan.FromSeconds(60)));
            }
            // Once chosen, the admission goes on with that answer (here waiting for the layout, as a waiting caller does)
            Assert.True(MissionOpenFloorAdmission.TryPrepare(c, p, 0, null!, out var done, out _, out string ok, catalog), ok);
            Assert.Same(site, done.Site);
            Assert.True(done.BeforeCurrent(c));
            Assert.Equal(1, p.openFloorSiteChoices.Started);
        }
        finally { MissionOpenFloorSiteChoices.BeforeChooseForTests = null; gate.Set(); }
    }

    private static void WaitForNoSpeculation()
    {
        var clock = System.Diagnostics.Stopwatch.StartNew();
        while (MissionOpenFloorSiteChoices.Speculating > 0 && clock.Elapsed < TimeSpan.FromSeconds(120)) Thread.Sleep(50);
        Assert.Equal(0, MissionOpenFloorSiteChoices.Speculating);
    }

    [Fact]
    public void TheFirstAreaChosenWhileTheInfoIsReadIsTheOneTheAcceptCommits()
    {
        R.LoadNav();
        WaitForNoSpeculation();
        var c = R.Client(); var m = R.Definition(); var (site, _) = R.QualifiedScene(); var catalog = new[] { site };
        c.playerData.missionPreview = site; c.playerData.missionPreviewFor = m;
        MissionOpenFloorSiteChoices.Speculate(c, m, site, catalog);
        var ahead = c.playerData.missionPreviewChoice;
        Assert.NotNull(ahead);
        Assert.True(ahead.Job.Wait(TimeSpan.FromSeconds(60)));
        // Viewing the same info again starts nothing new
        MissionOpenFloorSiteChoices.Speculate(c, m, site, catalog);
        Assert.Same(ahead, c.playerData.missionPreviewChoice);

        var p = new MissionProgress(m) { startedAt = 100 };
        Assert.True(MissionOpenFloorAdmission.TryPrepare(c, p, 0, null!, out var plan, out var selected, out string why, catalog), why);
        Assert.Same(site, plan.Site);
        Assert.Equal(0, p.openFloorSiteChoices.Started); // adopted: the accept made no choice of its own
        Assert.Equal(ahead.Job.Result.Choices.Select(x => x.RawSpotJson), selected.Choices.Select(x => x.RawSpotJson));
        Assert.True(plan.Adopted);
        WaitForNoSpeculation();
    }

    [Fact]
    public void OnlyTheSamePreviewOfTheFirstAreaIsAdopted()
    {
        var m = R.Definition(); var other = R.Definition(); var site = new MissionSite(); var catalog = new[] { site };
        var data = new ClientData();
        Assert.Null(MissionOpenFloorSiteChoices.Adoptable(data, m, 0, site, catalog, false, null, 0));
        data.missionPreviewChoice = new MissionOpenFloorSiteChoices.Speculation
            { Mission = m, Preview = site, Catalog = catalog, Street = false, Job = Task.FromResult(new MissionOpenFloorSiteChoices.Fresh()) };
        Assert.NotNull(MissionOpenFloorSiteChoices.Adoptable(data, m, 0, site, catalog, false, null, 0));
        Assert.Null(MissionOpenFloorSiteChoices.Adoptable(data, other, 0, site, catalog, false, null, 0));          // another mission
        Assert.Null(MissionOpenFloorSiteChoices.Adoptable(data, m, 1, site, catalog, false, null, 0));              // a later area
        Assert.Null(MissionOpenFloorSiteChoices.Adoptable(data, m, 0, new MissionSite(), catalog, false, null, 0)); // another preview
        Assert.Null(MissionOpenFloorSiteChoices.Adoptable(data, m, 0, site, new[] { site }, false, null, 0));      // another catalog
        Assert.Null(MissionOpenFloorSiteChoices.Adoptable(data, m, 0, site, catalog, true, null, 0));               // street policy differs
        Assert.Null(MissionOpenFloorSiteChoices.Adoptable(data, m, 0, site, catalog, false, new[] { site }, 0));   // an alternative after a refusal
    }

    [Fact]
    public void PreviewsLayOutAheadOnlyUpToTheServerWideLimit()
    {
        R.LoadNav();
        WaitForNoSpeculation();
        var m = R.Definition(); var (site, _) = R.QualifiedScene(); var catalog = new[] { site };
        var gate = new ManualResetEventSlim(false);
        MissionOpenFloorSiteChoices.BeforeChooseForTests = () => gate.Wait(TimeSpan.FromSeconds(60));
        var clients = new List<WorldClient>();
        try
        {
            for (int i = 0; i <= MissionOpenFloorSiteChoices.MaxSpeculating; i++)
            {
                var c = R.Client(); clients.Add(c);
                MissionOpenFloorSiteChoices.Speculate(c, m, site, catalog);
            }
            for (int i = 0; i < MissionOpenFloorSiteChoices.MaxSpeculating; i++) Assert.NotNull(clients[i].playerData.missionPreviewChoice);
            Assert.Null(clients[MissionOpenFloorSiteChoices.MaxSpeculating].playerData.missionPreviewChoice);
            Assert.Equal(MissionOpenFloorSiteChoices.MaxSpeculating, MissionOpenFloorSiteChoices.Speculating);
        }
        finally { gate.Set(); MissionOpenFloorSiteChoices.BeforeChooseForTests = null; }
        foreach (var c in clients) c.playerData.missionPreviewChoice?.Job.Wait(TimeSpan.FromSeconds(60));
        WaitForNoSpeculation();
    }

    [Fact]
    public void AWaitingCallerStillGetsItsAnswerInOneCall()
    {
        R.LoadNav();
        var c = R.Client(); var m = R.Definition(); var p = new MissionProgress(m) { startedAt = 100 }; var (site, _) = R.QualifiedScene(); var catalog = new[] { site }; // one catalog, as MissionSites.For returns
        Assert.True(MissionOpenFloorAdmission.TryPrepare(c, p, 0, null!, out var plan, out _, out string why, catalog), why);
        Assert.Same(site, plan.Site);
        Assert.Equal(1, p.openFloorSiteChoices.Started);
        // A later ask for the same area (the commit after the layout) reuses it
        Assert.True(MissionOpenFloorAdmission.TryPrepare(c, p, 0, null!, out var again, out _, out why, catalog), why);
        Assert.Same(site, again.Site);
        Assert.Equal(1, p.openFloorSiteChoices.Started);
    }

    [Fact]
    public void EachAreaAndEachRejectedSetHasItsOwnChoiceAndEarlierAreasAreForgotten()
    {
        var p = new MissionProgress(R.Definition()) { startedAt = 100 };
        int runs = 0;
        MissionOpenFloorSiteChoices.Fresh Choose() { Interlocked.Increment(ref runs); return new MissionOpenFloorSiteChoices.Fresh(); }
        var other = new MissionSite();

        Assert.True(MissionOpenFloorSiteChoices.TryGet(p, Key(1), Choose, out var first));
        Assert.True(MissionOpenFloorSiteChoices.TryGet(p, Key(1, new HashSet<MissionSite>()), Choose, out var same));
        Assert.Same(first, same); Assert.Equal(1, runs);

        // An alternative site after a geometry refusal is a choice of its own, and both are kept for the next ask
        Assert.True(MissionOpenFloorSiteChoices.TryGet(p, Key(1, new[] { other }), Choose, out var alternative));
        Assert.NotSame(first, alternative); Assert.Equal(2, runs);
        Assert.True(MissionOpenFloorSiteChoices.TryGet(p, Key(1), Choose, out same));
        Assert.Same(first, same); Assert.Equal(2, runs);

        // Another catalog (tests) or start is another choice
        Assert.True(MissionOpenFloorSiteChoices.TryGet(p, Key(1, catalog: new object()), Choose, out _));
        Assert.Equal(3, runs);

        // The next area drops the previous area's answers
        Assert.True(MissionOpenFloorSiteChoices.TryGet(p, Key(2), Choose, out _));
        Assert.Equal(4, runs);
        Assert.True(MissionOpenFloorSiteChoices.TryGet(p, Key(1), Choose, out var fresh));
        Assert.NotSame(first, fresh); Assert.Equal(5, runs);
        Assert.Equal(5, p.openFloorSiteChoices.Started);
    }

    [Fact]
    public void AChoiceThatThrowsIsAskedAfreshNextTime()
    {
        var p = new MissionProgress(R.Definition()) { startedAt = 100 };
        int runs = 0;
        MissionOpenFloorSiteChoices.Fresh Choose()
        {
            if (Interlocked.Increment(ref runs) == 1) throw new InvalidOperationException("catalog not ready");
            return new MissionOpenFloorSiteChoices.Fresh();
        }
        Assert.Throws<InvalidOperationException>(() => MissionOpenFloorSiteChoices.TryGet(p, Key(1), Choose, out _));
        Assert.True(MissionOpenFloorSiteChoices.TryGet(p, Key(1), Choose, out var answer));
        Assert.NotNull(answer); Assert.Equal(2, runs);
    }

    [Fact]
    public void ANoWaitCallerIsNotHeldByAChoiceStillRunning()
    {
        var p = new MissionProgress(R.Definition()) { startedAt = 100 };
        var gate = new ManualResetEventSlim(false);
        MissionOpenFloorSiteChoices.Fresh Choose() { gate.Wait(TimeSpan.FromSeconds(60)); return new MissionOpenFloorSiteChoices.Fresh(); }
        try
        {
            using (MissionOpenFloorGeometryJobs.NoWait())
            {
                Assert.False(MissionOpenFloorSiteChoices.TryGet(p, Key(1), Choose, out var none));
                Assert.Null(none);
                Assert.NotNull(MissionOpenFloorGeometryJobs.LastPending);
                gate.Set();
                Assert.True(MissionOpenFloorGeometryJobs.LastPending.Wait(TimeSpan.FromSeconds(60)));
                Assert.True(MissionOpenFloorSiteChoices.TryGet(p, Key(1), Choose, out var answer));
                Assert.NotNull(answer);
            }
        }
        finally { gate.Set(); }
    }
}

[Collection("OpenFloorGeometryJobs")]
public class MissionOpenFloorLayoutInputsTests
{
    private static readonly System.Text.Json.JsonSerializerOptions Fields = new() { IncludeFields = true };

    [Fact]
    public void ASitesLayoutInputsAreKeptForTheSameChoicesAndRebuiltForOthers()
    {
        R.LoadNav();
        var m = R.Definition(); var (site, source) = R.QualifiedScene();
        var choices = new[] { new MissionOpenFloorChoice(1, 548, System.Text.Json.JsonSerializer.Serialize(source, Fields)) };
        Assert.False(MissionOpenFloorAdmission.TryGeometry(m, 0, site, choices, out _, out string why, warmOnly: true));
        Assert.Equal("WarmOnly", why);
        var kept = MissionOpenFloorAdmission.KeptLayoutInputs(site);
        Assert.NotNull(kept);

        // Asked again with the same choices (the next tick, the commit): the same requests, not rebuilt or rehashed
        Assert.False(MissionOpenFloorAdmission.TryGeometry(m, 0, site, choices, out _, out why, warmOnly: true));
        Assert.Same(kept, MissionOpenFloorAdmission.KeptLayoutInputs(site));

        // Another phase of the mission is another set of inputs
        Assert.False(MissionOpenFloorAdmission.TryGeometry(m, 1, site, choices, out _, out why, warmOnly: true));
        Assert.NotSame(kept, MissionOpenFloorAdmission.KeptLayoutInputs(site));

        // And the planned answer is unchanged by keeping them
        Assert.True(MissionOpenFloorAdmission.TryGeometry(m, 0, site, choices, out var poses, out why), why);
        Assert.Single(poses);
    }
}
