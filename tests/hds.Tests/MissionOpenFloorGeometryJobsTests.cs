using System.Collections.Generic;
using System.Threading;
using hds;

namespace hds.Tests;

[Collection("OpenFloorGeometryJobs")]
public class MissionOpenFloorGeometryJobsTests
{
    private static readonly IReadOnlyList<MissionOpenFloorPhasePlanner.Input> NoInputs = new List<MissionOpenFloorPhasePlanner.Input>();

    [Fact]
    public void ANoWaitCallerGetsPendingThenTheSameAnswerOnceTheJobFinishes()
    {
        MissionOpenFloorGeometryJobs.Clear();
        var gate = new ManualResetEventSlim(false);
        int runs = 0;
        MissionOpenFloorGeometryJobs.PlannerForTests = (IReadOnlyList<MissionOpenFloorPhasePlanner.Input> i, out MissionOpenFloorPhasePlanner.Plan p, out string r) =>
            { Interlocked.Increment(ref runs); gate.Wait(); p = null; r = "TestRefusal"; return false; };
        try
        {
            using (MissionOpenFloorGeometryJobs.NoWait())
            {
                Assert.False(MissionOpenFloorGeometryJobs.TryPlan("k1", NoInputs, out _, out string first));
                Assert.Equal(MissionOpenFloorGeometryJobs.Pending, first);
                Assert.NotNull(MissionOpenFloorGeometryJobs.LastPending);
                Assert.False(MissionOpenFloorGeometryJobs.TryPlan("k1", NoInputs, out _, out string again));
                Assert.Equal(MissionOpenFloorGeometryJobs.Pending, again);
                var job = MissionOpenFloorGeometryJobs.LastPending;
                gate.Set();
                job.Wait();
                Assert.False(MissionOpenFloorGeometryJobs.TryPlan("k1", NoInputs, out _, out string done));
                Assert.Equal("TestRefusal", done);
            }
            Assert.Equal(1, runs); // one job per geometry key
        }
        finally { MissionOpenFloorGeometryJobs.PlannerForTests = null; MissionOpenFloorGeometryJobs.Clear(); }
    }

    [Fact]
    public void OutsideANoWaitScopeTheCallerWaitsAsBefore()
    {
        MissionOpenFloorGeometryJobs.Clear();
        MissionOpenFloorGeometryJobs.PlannerForTests = (IReadOnlyList<MissionOpenFloorPhasePlanner.Input> i, out MissionOpenFloorPhasePlanner.Plan p, out string r) =>
            { Thread.Sleep(200); p = null; r = "Slow"; return false; };
        try
        {
            Assert.False(MissionOpenFloorGeometryJobs.TryPlan("k2", NoInputs, out _, out string refusal));
            Assert.Equal("Slow", refusal);
        }
        finally { MissionOpenFloorGeometryJobs.PlannerForTests = null; MissionOpenFloorGeometryJobs.Clear(); }
    }

    [Fact]
    public void OldFinishedAnswersAreDroppedPastTheRetainedCount()
    {
        MissionOpenFloorGeometryJobs.Clear();
        MissionOpenFloorGeometryJobs.PlannerForTests = (IReadOnlyList<MissionOpenFloorPhasePlanner.Input> i, out MissionOpenFloorPhasePlanner.Plan p, out string r) =>
            { p = null; r = "x"; return false; };
        try
        {
            for (int n = 0; n < MissionOpenFloorGeometryJobs.Retained + 50; n++)
                MissionOpenFloorGeometryJobs.TryPlan("trim" + n, NoInputs, out _, out _);
            Assert.True(MissionOpenFloorGeometryJobs.Count <= MissionOpenFloorGeometryJobs.Retained + 1);
        }
        finally { MissionOpenFloorGeometryJobs.PlannerForTests = null; MissionOpenFloorGeometryJobs.Clear(); }
    }
}

// The planner stand-in is process-wide, so nothing else may plan while these run.
[CollectionDefinition("OpenFloorGeometryJobs", DisableParallelization = true)]
public class OpenFloorGeometryJobsCollection { }
