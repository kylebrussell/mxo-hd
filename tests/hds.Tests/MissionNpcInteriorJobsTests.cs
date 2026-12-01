using System.Text.Json;
using System.Threading;
using hds;
namespace hds.Tests;

public partial class MissionNpcInteriorCheckpointTests
{
    private static readonly JsonSerializerOptions JobFields = new() { IncludeFields = true };

    [Fact]
    public void PlanningMadeAheadCommitsExactlyWhatPlanningInPlaceDoes()
    {
        var inPlace = new MissionProgress(Definition()) { phaseIndex = 1, persistenceId = "ahead", startedAt = 123 };
        var ahead = new MissionProgress(Definition()) { phaseIndex = 1, persistenceId = "ahead", startedAt = 123 };
        var site = Site(); site.containers.Add(Wood()); site.objectSpots.Add(Marker());
        var provider = new Provider();
        Assert.True(MissionNpcInteriorPlanning.Prepare(Client(inPlace), inPlace, 2, site, provider, out _, out var expected, out var why), why);

        var core = MissionNpcInteriorPlanning.PrepareCore(ahead, 2, site, provider);
        Assert.True(core.Ok, core.Refusal);
        int reads = provider.Reads;
        var c = Client(ahead);
        Assert.True(MissionNpcInteriorPlanning.Prepare(c, ahead, 2, site, provider, out var plan, out var selected, out why, ready: core), why);
        Assert.Equal(reads, provider.Reads); // nothing read again on the caller's thread
        Assert.Same(core.Selected, selected);
        Assert.Equal(JsonSerializer.Serialize(expected, JobFields), JsonSerializer.Serialize(selected, JobFields));
        Assert.True(plan.BeforeCurrent(c));
    }

    [Fact]
    public void AnAlreadyCommittedChoiceWinsOverAPlanningMadeAhead()
    {
        var p = new MissionProgress(Definition()) { phaseIndex = 1, persistenceId = "committed", startedAt = 123 };
        var site = Site(); site.containers.Add(Wood()); site.objectSpots.Add(Marker());
        var core = MissionNpcInteriorPlanning.PrepareCore(p, 2, site, new Provider());
        Assert.True(core.Ok, core.Refusal);
        var committed = core.Selected.WithRefusal("blocked");
        p.npcInteriorPending = committed;
        Assert.False(MissionNpcInteriorPlanning.Prepare(Client(p), p, 2, site, new Provider(), out var plan, out var selected, out var why, ready: core));
        Assert.Null(plan); Assert.Same(committed, selected); Assert.Equal("blocked", why);
    }

    [Fact]
    public void AnAreasPlanningRunsOnceAndANoWaitCallerIsNotHeldByIt()
    {
        var p = new MissionProgress(Definition()) { phaseIndex = 1, persistenceId = "jobs", startedAt = 123 };
        var site = Site();
        var gate = new ManualResetEventSlim(false);
        int runs = 0;
        MissionNpcInteriorPlanning.Core Plan() { Interlocked.Increment(ref runs); gate.Wait(TimeSpan.FromSeconds(30)); return new MissionNpcInteriorPlanning.Core { Ok = true }; }
        try
        {
            using (MissionOpenFloorGeometryJobs.NoWait())
            {
                Assert.False(MissionNpcInteriorJobs.TryGet(p, 2, site, Plan, out var none));
                Assert.Null(none);
                Assert.Equal(MissionNpcInteriorJobs.Work, MissionOpenFloorGeometryJobs.LastPendingWork);
                var job = MissionOpenFloorGeometryJobs.LastPending;
                Assert.False(MissionNpcInteriorJobs.TryGet(p, 2, site, Plan, out _));
                Assert.Same(job, MissionOpenFloorGeometryJobs.LastPending);
                gate.Set();
                Assert.True(job.Wait(TimeSpan.FromSeconds(30)));
                Assert.True(MissionNpcInteriorJobs.TryGet(p, 2, site, Plan, out var core));
                Assert.True(core.Ok);
            }
            Assert.Equal(1, runs);
            Assert.Equal(1, MissionNpcInteriorJobs.StartedFor(p));
            // Another site (a different choice) or another area is planned afresh
            Assert.True(MissionNpcInteriorJobs.TryGet(p, 2, Site(), () => new MissionNpcInteriorPlanning.Core(), out _));
            Assert.True(MissionNpcInteriorJobs.TryGet(p, 3, site, () => new MissionNpcInteriorPlanning.Core(), out _));
            Assert.Equal(3, MissionNpcInteriorJobs.StartedFor(p));
        }
        finally { gate.Set(); }
    }
}
