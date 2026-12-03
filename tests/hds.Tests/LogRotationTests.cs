using System;
using System.IO;
using hds;
using Xunit;

namespace hds.Tests;

public class LogRotationTests : IDisposable
{
    private readonly string dir = Path.Combine(Path.GetTempPath(), "mxo-logrot-" + Guid.NewGuid().ToString("N")[..8]);

    public LogRotationTests() => Directory.CreateDirectory(dir);

    public void Dispose()
    {
        try { Directory.Delete(dir, true); } catch (IOException) { }
    }

    [Fact]
    public void FullLogMovesToDotOneAndOlderFilesShiftUpToKeep()
    {
        string log = Path.Combine(dir, "ServerLog.txt");
        File.WriteAllText(log, new string('a', 90));
        Output.RotateIfFull(log, 5, 100, 3);
        Assert.Equal(90, new FileInfo(log).Length); // still fits

        Output.RotateIfFull(log, 20, 100, 3);
        Assert.False(File.Exists(log));
        Assert.Equal(new string('a', 90), File.ReadAllText(log + ".1"));

        for (char c = 'b'; c <= 'e'; c++)
        {
            File.WriteAllText(log, new string(c, 100));
            Output.RotateIfFull(log, 1, 100, 3);
        }
        Assert.Equal('e', File.ReadAllText(log + ".1")[0]);
        Assert.Equal('d', File.ReadAllText(log + ".2")[0]);
        Assert.Equal('c', File.ReadAllText(log + ".3")[0]);
        Assert.False(File.Exists(log + ".4")); // only `keep` old files
    }

    [Fact]
    public void ZeroMaxMeansNeverRotateAndMissingFileIsFine()
    {
        string log = Path.Combine(dir, "DebugLog.txt");
        Output.RotateIfFull(log, 10, 100, 3);
        File.WriteAllText(log, new string('x', 1000));
        Output.RotateIfFull(log, 1000, 0, 3);
        Assert.Equal(1000, new FileInfo(log).Length);
        Assert.False(File.Exists(log + ".1"));
    }

    [Theory]
    [InlineData(null, false, 0L)]
    [InlineData(null, true, 100L * 1024 * 1024)]
    [InlineData("0", true, 0L)]
    [InlineData("25", false, 25L * 1024 * 1024)]
    [InlineData("junk", true, 100L * 1024 * 1024)]
    [InlineData("-3", false, 0L)]
    public void MaxSizeIsOffInDevelopmentAndOneHundredMegabytesInProduction(string raw, bool production, long expected)
    {
        Assert.Equal(expected, LogRotation.ParseMaxBytes(raw, production));
    }

    [Theory]
    [InlineData(null, 5)]
    [InlineData("2", 2)]
    [InlineData("0", 5)]
    [InlineData("500", 100)]
    public void KeepDefaultsToFive(string raw, int expected) => Assert.Equal(expected, LogRotation.ParseKeep(raw));
}
