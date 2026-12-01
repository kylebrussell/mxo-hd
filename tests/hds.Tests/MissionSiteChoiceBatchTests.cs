using System.Collections.Generic;
using System.Linq;
using System.Threading;
using hds;
using G = hds.MissionOpenFloorResolver;

namespace hds.Tests;

// CheckBatch is process-wide, so nothing else may choose a site while these run.
[Collection("OpenFloorGeometryJobs")]
public class MissionSiteChoiceBatchTests
{
    private static List<MissionSite> Sites(int count, Random layout)
    {
        var sites = new List<MissionSite>();
        for (int i = 0; i < count; i++)
        {
            // Around retail's band and well outside it, so every tier (band, nearest window) is reached
            double distance = layout.Next(3) switch { 0 => 14500 + layout.NextDouble() * 2500, 1 => 5000 + layout.NextDouble() * 9000, _ => 17500 + layout.NextDouble() * 9000 };
            double angle = layout.NextDouble() * Math.PI * 2;
            double x = Math.Cos(angle) * distance, z = Math.Sin(angle) * distance;
            var site = new MissionSite { style = "Normal", metrId = 1, minX = x - 50, maxX = x + 50, minZ = z - 50, maxZ = z + 50, elevatorDoor = new StaticWorldObject() };
            site.npcSpots.Add(new double[] { x, 0, z, 0 });
            site.containers.Add(new StaticWorldObject());
            sites.Add(site);
        }
        return sites;
    }

    private static MissionSite ChooseWith(int batch, List<MissionSite> sites, HashSet<MissionSite> admitted, int seed, out int calls)
    {
        int before = MissionSites.CheckBatch;
        int n = 0;
        MissionSites.CheckBatch = batch;
        try
        {
            return MissionSites.Choose(sites, "Any", 0, 0, 1, 1, new Random(seed),
                admissible: s => { Interlocked.Increment(ref n); return admitted.Contains(s); });
        }
        finally { MissionSites.CheckBatch = before; calls = n; }
    }

    [Fact]
    public void CheckingCandidatesInParallelBatchesPicksTheSameSiteAsOneByOne()
    {
        var layout = new Random(4);
        for (int trial = 0; trial < 60; trial++)
        {
            var sites = Sites(80, layout);
            // From nothing admitted to half admitted, so each tier and the no-site answer are exercised
            double share = new[] { 0.0, 0.02, 0.1, 0.5 }[trial % 4];
            var admitted = sites.Where(_ => layout.NextDouble() < share).ToHashSet();
            var one = ChooseWith(1, sites, admitted, trial, out int oneCalls);
            var eight = ChooseWith(8, sites, admitted, trial, out int eightCalls);
            Assert.Same(one, eight);
            // At most one batch's extra checks per tier walked (band+neighbourhood, band, nearest, its window)
            Assert.True(eightCalls >= oneCalls && eightCalls <= oneCalls + 4 * 7, $"trial {trial}: {oneCalls} one by one, {eightCalls} batched");
        }
    }

    [Fact]
    public void ABatchRunsItsChecksAtOnce()
    {
        var sites = Sites(40, new Random(9));
        int running = 0, peak = 0;
        int before = MissionSites.CheckBatch;
        MissionSites.CheckBatch = 4;
        try
        {
            var chosen = MissionSites.Choose(sites, "Any", 0, 0, 1, 1, new Random(1), admissible: s =>
            {
                int now = Interlocked.Increment(ref running);
                int seen;
                while ((seen = Volatile.Read(ref peak)) < now && Interlocked.CompareExchange(ref peak, now, seen) != seen) { }
                Thread.Sleep(30);
                Interlocked.Decrement(ref running);
                return false;
            });
            Assert.Null(chosen);
            Assert.True(peak > 1, "checks overlapped: peak " + peak);
            Assert.True(peak <= 4);
        }
        finally { MissionSites.CheckBatch = before; }
    }

    private static G.Surface Square(ushort polygon, double x, double floor = 2000, bool indoors = false) =>
        new(new G.Id(10, 1, polygon), new[] { new G.Point(x, 0), new G.Point(x + 100, 0), new G.Point(x + 100, 100), new G.Point(x, 100) }, 0, 0, floor, indoors);

    [Fact]
    public void TheTopologyKeyFollowsEveryFieldItHashesAndNotTheirOrder()
    {
        var a = Square(1, 0); var b = Square(2, 100);
        string key = G.TopologyKey(1, a.Identity, new[] { a, b });
        Assert.Equal(key, G.TopologyKey(1, a.Identity, new[] { b, a }));           // identity order, as before
        Assert.Equal(key, G.TopologyKey(1, a.Identity, new[] { Square(1, 0), Square(2, 100) })); // content, not instances
        Assert.NotEqual(key, G.TopologyKey(2, a.Identity, new[] { a, b }));        // world
        Assert.NotEqual(key, G.TopologyKey(1, b.Identity, new[] { a, b }));        // start
        Assert.NotEqual(key, G.TopologyKey(1, a.Identity, new[] { a, Square(2, 100.0000001) })); // a vertex's bits
        Assert.NotEqual(key, G.TopologyKey(1, a.Identity, new[] { a, Square(2, 100, 2001) }));   // floor
        Assert.NotEqual(key, G.TopologyKey(1, a.Identity, new[] { a, Square(2, 100, indoors: true) }));
        Assert.NotEqual(key, G.TopologyKey(1, a.Identity, new[] { a }));            // the set
    }
}
