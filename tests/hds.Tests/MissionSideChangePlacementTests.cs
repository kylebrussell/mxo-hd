using System.Globalization;
using System.Reflection;
using System.Runtime.CompilerServices;
using hds;
using hds.resources.gameobjects;
using hds.shared;

namespace hds.Tests;

[Collection("WorldState")]
public class MissionSideChangePlacementTests
{
    private static string RepoRoot
    {
        get
        {
            var p = AppContext.BaseDirectory;
            while (!File.Exists(Path.Combine(p, "hds.sln"))) p = Path.GetDirectoryName(p)!;
            return p;
        }
    }

    private static List<MissionSite> LoadSites()
    {
        string data = Path.Combine(RepoRoot, "data");
        SectorProperties.Load(Path.Combine(data, "sector_properties.csv"));
        NavMesh.UseDirectory(Path.Combine(data, "navmesh"));
        var objects = new List<StaticWorldObject>();
        foreach (string file in new[] { "staticObjects_slums_1.csv", "staticObjects_slums_2.csv" })
        {
            foreach (string line in File.ReadLines(Path.Combine(data, file)).Skip(1)
                .Where(l => !string.IsNullOrWhiteSpace(l) && char.IsDigit(l[0])))
            {
                var f = line.Split(',');
                double D(int i) => double.Parse(f[i], CultureInfo.InvariantCulture);
                objects.Add(new StaticWorldObject
                {
                    metrId = ushort.Parse(f[0]),
                    sectorID = ushort.Parse(f[1]),
                    mxoStaticId = NumericalUtils.ByteArrayToUint32(Convert.FromHexString(f[2]), 1),
                    staticId = NumericalUtils.ByteArrayToUint32(Convert.FromHexString(f[3]), 1),
                    type = Convert.FromHexString(f[4][..4]),
                    exterior = bool.Parse(f[5]),
                    pos_x = D(6),
                    pos_y = D(7),
                    pos_z = D(8),
                    rot = D(9),
                    quat = f[10]
                });
            }
        }
        return MissionSites.Build(objects, 1);
    }

    private static WorldClient CreateClient(MissionProgress progress, double px, double py, double pz)
    {
        var c = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        c.playerData = new ClientData();
        c.playerData.setCharID(110);
        c.playerData.setDistrictId(1);
        c.playerData.setOnWorld(true);
        c.playerData.missionInstanceCounter = 47;
        c.playerData.missionProgress = progress;
        c.playerInstance = new PlayerCharacter();
        c.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(px, py, pz));
        c.messageQueue = new MessageQueue();
        c.viewMan = new ViewManager();
        c.LivenessClock = () => 1;
        c.Alive = true;
        typeof(WorldClient).GetField("lastFlushTick", BindingFlags.NonPublic | BindingFlags.Instance)!.SetValue(c, long.MaxValue);
        return c;
    }

    private static (MissionSite Site, NavPoint PlayerSpot, NavPoint OutsideInteriorSpot) FindSiteWithWalkablePointOutsideInterior()
    {
        foreach (MissionSite site in LoadSites())
        {
            if (site.metrId != 1 || site.npcSpots.Count == 0) continue;
            if (!MissionInteriorSites.TryRegion(site, out _, out _)) continue;
            double floorY = site.floorY - 145;
            if (!NavMesh.Project(1, site.CentreX, floorY + 95, site.CentreZ, out NavPoint playerSpot, maxDistance: 400)) continue;
            if (!MissionInteriorSites.Contains(site, playerSpot)) continue;

            // Find a real walkable floor point reachable from playerSpot via NavMesh.Project that lies outside
            // MissionInteriorSites.Contains (e.g., an AtPlayer Courier arrival near a room/interior boundary).
            for (int radius = 150; radius <= 1600; radius += 100)
            {
                for (int step = 0; step < 32; step++)
                {
                    double x = playerSpot.x + radius * Math.Cos(step * Math.PI / 16);
                    double z = playerSpot.z + radius * Math.Sin(step * Math.PI / 16);
                    if (!NavMesh.Project(1, x, playerSpot.y, z, out NavPoint candidate, maxDistance: 25,
                        reachableFrom: playerSpot.Position, requireDirect: false)) continue;
                    if (Math.Abs(candidate.location.floorY - playerSpot.location.floorY) > 1) continue;
                    if (!MissionInteriorSites.Contains(site, candidate))
                        return (site, playerSpot, candidate);
                }
            }
        }
        throw new InvalidOperationException("No Slums open-floor site with a walkable point outside MissionInteriorSites was found.");
    }

    [Fact]
    public void AtPlayerSideChangeStaysInPlaceWhileNormalSiteSpawnsStayConfinedToInterior()
    {
        var (site, playerSpot, outsideSpot) = FindSiteWithWalkablePointOutsideInterior();
        var phase = new MissionPhase
        {
            site = "Normal",
            objects = new List<MissionObjectDef> { new() { id = 1, kind = "Mainframe" } }
        };
        var courier = new MissionNpc
        {
            id = 3,
            handle = "Courier",
            friendly = true,
            at = 1,
            rsiHex = "fc0e0004",
            arrival = new MissionArrival { at = "player" }
        };
        var mission = new Mission
        {
            id = 399903,
            title = "Arrival Placement Fixture",
            district = 1,
            districtName = "slums",
            phases = new List<MissionPhase> { phase },
            npcs = new List<MissionNpc> { courier }
        };
        var progress = new MissionProgress(mission) { site = site };
        Assert.True(MissionOpenFloorAdmission.Requires(phase));

        WorldClient client = CreateClient(progress, playerSpot.x, playerSpot.y, playerSpot.z);
        Mob oldCourier = new Mob { missionNpcId = courier.id, missionInstance = 47, isFriendly = true };
        oldCourier.setDistrict(1);
        oldCourier.setXPos(outsideSpot.x);
        oldCourier.setYPos(outsideSpot.y);
        oldCourier.setZPos(outsideSpot.z);
        client.playerData.missionMobs.Add(oldCourier);

        // Side-change respawn of an AtPlayer NPC must stay at its walkable standing spot (0 cm shift),
        // rather than switching to MissionInteriorSites.Project and warping inward.
        Mob turned = MissionRuntime.SpawnNpc(client, mission, courier,
            outsideSpot.x, outsideSpot.y, outsideSpot.z, level: 50, friendly: false, sideChange: true);
        try
        {
            Assert.NotNull(turned);
            Assert.False(turned.isFriendly);
            Assert.InRange(Math.Abs(turned.getXPos() - outsideSpot.x), 0, 0.01);
            Assert.InRange(Math.Abs(turned.getYPos() - outsideSpot.y), 0, 0.01);
            Assert.InRange(Math.Abs(turned.getZPos() - outsideSpot.z), 0, 0.01);

            // A normal (non-sideChange, non-AtPlayer) site spawn still confines placement into MissionInteriorSites.
            Assert.True(MissionPlacement.ForSpawn(client, outsideSpot.x, outsideSpot.y, outsideSpot.z,
                besidePlayer: false, out NavPoint confined));
            Assert.True(MissionInteriorSites.Contains(site, confined));
        }
        finally
        {
            if (turned != null)
            {
                lock (WorldServer.mobs.SyncRoot) WorldServer.mobs.Remove(turned);
                lock (WorldServer.gameServerEntities.SyncRoot) WorldServer.gameServerEntities.Remove(turned);
            }
        }
    }
}
