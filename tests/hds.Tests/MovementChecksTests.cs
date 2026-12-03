using System.Collections.Generic;
using Xunit;
using static hds.MovementChecks;

namespace hds.Tests;

public class MovementChecksTests
{
    private static readonly Box Slums = new(-111350, -3055, -208700, 175700, 31265, 75380);

    /// <summary>Feeds reports the way PlayerCharacter does: the server holds what it last accepted.</summary>
    private sealed class Player
    {
        public double X, Y, Z;
        public readonly State State = new();
        public Verdict Report(MovementChecks checks, double x, double y, double z, double now, Box? box = null)
        {
            Verdict v = checks.Check(State, x, y, z, X, Y, Z, box ?? Slums, now, out _);
            if (v == Verdict.Accept) { X = x; Y = y; Z = z; }
            return v;
        }
    }

    [Fact]
    public void OnlyProductionTurnsThemOnByDefault()
    {
        string Get(Dictionary<string, string> m, string k) => m.TryGetValue(k, out string v) ? v : null;
        var none = new Dictionary<string, string>();
        Assert.Equal(Mode.Off, FromEnvironment(k => Get(none, k)).Enforcement);
        Assert.Equal(Mode.On, FromEnvironment(k => k == "MXO_ENV" ? "production" : null).Enforcement);
        Assert.Equal(Mode.Log, FromEnvironment(k => k == "MXO_MOVE_CHECKS" ? "log" : null).Enforcement);
        Assert.Equal(Mode.Off, FromEnvironment(k => k == "MXO_ENV" ? "production" : k == "MXO_MOVE_CHECKS" ? "0" : null).Enforcement);
        MovementChecks tuned = FromEnvironment(k => k == "MXO_MOVE_CHECKS" ? "1" : k == "MXO_MOVE_SPEED" ? "2500" : k == "MXO_MOVE_BURST" ? "bad" : null);
        Assert.Equal(2500, tuned.SpeedPerSecond);
        Assert.Equal(12000, tuned.Burst);
    }

    [Fact]
    public void RunningWithHyperSpeedForMinutesIsAccepted()
    {
        var checks = new MovementChecks(Mode.On);
        var p = new Player { X = 17000, Y = 495, Z = 2300 };
        // 10 updates a second at 2320 units/s (run 1600 + Hyper Speed 45 %), zig-zagging inside the district for 3 minutes.
        double x = p.X;
        for (int i = 1; i <= 1800; i++)
        {
            x += (i / 300 % 2 == 0 ? 1 : -1) * 232;
            Assert.Equal(Verdict.Accept, p.Report(checks, x, 495, 2300, i * 0.1));
        }
    }

    [Fact]
    public void AHyperJumpAndAFallAreAccepted()
    {
        var checks = new MovementChecks(Mode.On);
        var p = new Player { X = 17000, Y = 495, Z = 2300 };
        // A full 8000-unit Hyper Jump landing reported in one go after 1 s, then a 20000-unit drop.
        Assert.Equal(Verdict.Accept, p.Report(checks, 25000, 10495, 2300, 1.0));
        Assert.Equal(Verdict.Accept, p.Report(checks, 25000, 495, 2300, 3.0));
    }

    [Fact]
    public void ATeleportSizedJumpIsRejectedAndTheServerPositionStays()
    {
        var checks = new MovementChecks(Mode.On);
        var p = new Player { X = 17000, Y = 495, Z = 2300 };
        Assert.Equal(Verdict.Accept, p.Report(checks, 17100, 495, 2300, 0.1));
        Assert.Equal(Verdict.Reject, p.Report(checks, 67100, 495, 2300, 0.2)); // 500 m in 0.1 s
        Assert.Equal(17100, p.X);
        // Even after a long pause, a 200 m jump is a teleport.
        Assert.Equal(Verdict.Reject, p.Report(checks, 37100, 495, 2300, 60));
        Assert.Equal(Verdict.Accept, p.Report(checks, 17300, 495, 2300, 60.1)); // walking on from where it was is fine
    }

    [Fact]
    public void SustainedSpeedHackRunsOutOfBudget()
    {
        var checks = new MovementChecks(Mode.On);
        var p = new Player { X = 17000, Y = 495, Z = 2300 };
        int rejected = 0;
        // 10000 units/s (100 m/s), 10 updates a second for 10 s.
        for (int i = 1; i <= 100; i++)
            if (p.Report(checks, p.X + 1000, 495, 2300, i * 0.1) == Verdict.Reject) rejected++;
        Assert.True(rejected > 40, "rejected " + rejected); // effective speed is held to the budget rate
        Assert.True(p.X - 17000 <= 12000 + 10 * 4000 + 1, "moved " + (p.X - 17000));
    }

    [Fact]
    public void OutsideTheDistrictIsRejected()
    {
        var checks = new MovementChecks(Mode.On, teleport: 1e9, speed: 1e9, burst: 1e9);
        var p = new Player { X = 17000, Y = 495, Z = 2300 };
        Assert.Equal(Verdict.Reject, p.Report(checks, 17000, 495, 2_000_000, 1));
        Assert.Equal(Verdict.Reject, p.Report(checks, 17000, -500_000, 2300, 2));
        Assert.Equal(Verdict.Reject, p.Report(checks, double.NaN, 495, 2300, 3));
        Assert.Equal(Verdict.Accept, p.Report(checks, 17000, 495, 2300, 4, box: null)); // unknown district: no box
    }

    [Fact]
    public void AServerSideMoveStartsTheCheckAgainFromThere()
    {
        var checks = new MovementChecks(Mode.On);
        var p = new Player { X = 17000, Y = 495, Z = 2300 };
        Assert.Equal(Verdict.Accept, p.Report(checks, 17100, 495, 2300, 0.1));
        // A hardline / elevator / ?gotopos / respawn moves the player 1.5 km on the server.
        p.X = 167100; p.Z = -100000;
        Assert.Equal(Verdict.Accept, p.Report(checks, 167150, 495, -100000, 0.2));
        // A report still in flight from before the teleport is put back (to where the server has the player).
        Assert.Equal(Verdict.Reject, p.Report(checks, 17200, 495, 2300, 0.25));
        Assert.Equal(1, p.State.Rebased);
    }

    [Fact]
    public void LogModeNeverRejectsAndFollowsTheClient()
    {
        var checks = new MovementChecks(Mode.Log);
        var p = new Player { X = 17000, Y = 495, Z = 2300 };
        Assert.Equal(Verdict.Accept, p.Report(checks, 67000, 495, 2300, 0.1));
        Assert.Equal(Verdict.Accept, p.Report(checks, 67100, 495, 2300, 0.2));
        Assert.Equal(1, p.State.Rejected);
        Assert.Equal(Verdict.Accept, new MovementChecks(Mode.Off).Check(new State(), 1e9, 0, 0, 0, 0, 0, Slums, 0, out _));
    }

    [Fact]
    public void DistrictBoxesComeFromTheStaticObjects()
    {
        var objects = new List<StaticWorldObject>
        {
            new() { metrId = 1, pos_x = -100, pos_y = 0, pos_z = 50 },
            new() { metrId = 1, pos_x = 300, pos_y = 20, pos_z = -50 },
            new() { metrId = 2, pos_x = 5, pos_y = 5, pos_z = 5 },
        };
        Dictionary<uint, Box> boxes = BuildBoxes(objects);
        Assert.Equal(-100, boxes[1].MinX);
        Assert.Equal(300, boxes[1].MaxX);
        Assert.Equal(-50, boxes[1].MinZ);
        Assert.True(boxes[2].Contains(5, 5, 5, 0));
        Assert.False(boxes[1].Contains(400, 0, 0, 50));
    }
}
