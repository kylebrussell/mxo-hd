using System;
using System.Collections.Generic;
using System.Threading;
using System.Linq;
using hds;

namespace hds.Tests;

public class LazySiteAdmissionTests
{
    private static MissionSite SiteAt(double x, double z, string hood)
    {
        var site = new MissionSite
        {
            style = "SlumApt", neighbourhood = hood, minX = x - 100, maxX = x + 100, minZ = z - 100, maxZ = z + 100,
            elevatorDoor = new StaticWorldObject { pos_x = x, pos_y = 545, pos_z = z, type = BitConverter.GetBytes((ushort)MissionSites.ElevatorDoor1) }
        };
        site.npcSpots.Add(new double[] { x, 495, z, 0 });
        return site;
    }

    // Forty sites in retail's band, all in Mara
    private static List<MissionSite> Band(int count = 40) =>
        Enumerable.Range(0, count).Select(i => SiteAt(15800 * Math.Cos(i * 0.1), 15800 * Math.Sin(i * 0.1), "Mara")).ToList();

    [Fact]
    public void StopsAtTheFirstAdmittedSiteInsteadOfProvingEveryCandidate()
    {
        var sites = Band();
        int checks = 0;
        var chosen = MissionSites.Choose(sites, "Normal", 0, 0, 1, 0, new Random(5), admissible: s => { checks++; return true; });
        Assert.NotNull(chosen);
        Assert.Equal(1, checks);
    }

    [Fact]
    public void PickIsUniformAmongAdmittedSites()
    {
        var sites = Band();
        var admitted = new HashSet<MissionSite>(sites.Where((s, i) => i % 4 == 0)); // 10 of 40
        var counts = new Dictionary<MissionSite, int>();
        var rng = new Random(11);
        for (int n = 0; n < 4000; n++)
        {
            var chosen = MissionSites.Choose(sites, "Normal", 0, 0, 1, 0, rng, admissible: admitted.Contains);
            Assert.Contains(chosen, admitted);
            counts[chosen] = counts.TryGetValue(chosen, out int c) ? c + 1 : 1;
        }
        Assert.Equal(10, counts.Count);
        Assert.All(counts.Values, c => Assert.InRange(c, 300, 500)); // 400 expected each
    }

    [Fact]
    public void AHardBudgetBoundsAChoiceThatFindsNothing()
    {
        var sites = Band(MissionSites.AdmissionCandidateBudget + 200);
        int checks = 0;
        var chosen = MissionSites.Choose(sites, "Normal", 0, 0, 1, 0, new Random(2), admissible: s => { Interlocked.Increment(ref checks); return false; }); // checked in parallel batches (MissionSites.CheckBatch)
        Assert.Null(chosen);
        Assert.Equal(MissionSites.AdmissionCandidateBudget, checks);
    }

    [Fact]
    public void NeighbourhoodThenBandThenNearestStillApply()
    {
        MissionSite inBandMara = SiteAt(0, 16000, "Mara"), inBandMagog = SiteAt(15800, 0, "Magog"), near = SiteAt(3000, 0, "Mara");
        var sites = new List<MissionSite> { inBandMara, inBandMagog, near };
        Assert.Same(inBandMara, MissionSites.Choose(sites, "Normal", 0, 0, 1, 0, new Random(1), neighbourhoods: new List<string> { "Mara" }, admissible: _ => true));
        // The neighbourhood's band site refused: the band, then the nearest
        Assert.Same(inBandMagog, MissionSites.Choose(sites, "Normal", 0, 0, 1, 0, new Random(1), neighbourhoods: new List<string> { "Mara" }, admissible: s => s != inBandMara));
        Assert.Same(near, MissionSites.Choose(sites, "Normal", 0, 0, 1, 0, new Random(1), admissible: s => s == near));
    }
}
