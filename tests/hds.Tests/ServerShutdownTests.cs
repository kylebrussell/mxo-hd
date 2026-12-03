using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Threading;
using hds;
using hds.shared;
using Xunit;

namespace hds.Tests;

public class ServerShutdownTests
{
    private static WorldClient OnWorldClient(uint charId)
    {
        var c = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        c.playerData = new ClientData();
        c.playerData.setCharID(charId);
        c.playerData.setOnWorld(true);
        c.playerInstance = new PlayerCharacter();
        return c;
    }

    [Fact]
    public void RunRefusesLoginsAnnouncesStopsTrafficAndThreadsBeforeSavingThenMarksOfflineAndFlushes()
    {
        var calls = new List<string>();
        var a = OnWorldClient(501);
        var b = OnWorldClient(502);
        var c = OnWorldClient(503);
        var steps = new ServerShutdown.Steps
        {
            StopLogins = () => calls.Add("logins"),
            Announce = text => calls.Add("announce:" + text),
            Wait = delay => calls.Add("wait:" + (int)delay.TotalSeconds),
            StopNetwork = () => calls.Add("network"),
            StopWorldThreads = () => { calls.Add("threads"); return true; },
            OnlineClients = () => new[] { a, b, c },
            SavePlayer = client =>
            {
                uint id = client.playerData.getCharID();
                calls.Add("save:" + id);
                if (id == 502) throw new InvalidOperationException("checkpoint conflict");
                return id != 503;
            },
            MarkAllOffline = () => calls.Add("offline"),
            FlushLogs = () => calls.Add("flush"),
        };

        ServerShutdown.ShutdownReport report = ServerShutdown.Run("test", 0, steps);

        Assert.Equal(new[]
        {
            "logins",
            "announce:" + ServerShutdown.AnnouncementText(0),
            "threads", "network",
            "save:501", "save:502", "save:503",
            "offline", "flush",
        }, calls);
        Assert.Equal(3, report.Online);
        Assert.Equal(1, report.Saved);
        Assert.Equal(1, report.Failed);   // one player's failure never stops the others being saved
        Assert.Equal(1, report.Skipped);
        Assert.True(report.ThreadsStopped);
    }

    [Fact]
    public void GracePeriodWaitsAndRemindsBeforeTheSaveAndAFailingStepDoesNotAbortTheRest()
    {
        var calls = new List<string>();
        var steps = new ServerShutdown.Steps
        {
            StopLogins = () => throw new InvalidOperationException("already stopped"),
            Announce = text => calls.Add("announce:" + text),
            Wait = delay => calls.Add("wait:" + (int)delay.TotalSeconds),
            StopNetwork = () => calls.Add("network"),
            StopWorldThreads = () => false,
            OnlineClients = () => new[] { OnWorldClient(601) },
            SavePlayer = client => { calls.Add("save"); return true; },
            MarkAllOffline = () => calls.Add("offline"),
        };

        ServerShutdown.ShutdownReport report = ServerShutdown.Run("test", 60, steps);

        Assert.Equal(new[]
        {
            "announce:" + ServerShutdown.AnnouncementText(60), "wait:50",
            "announce:" + ServerShutdown.AnnouncementText(10), "wait:10",
            "network", "save", "offline",
        }, calls);
        Assert.False(report.ThreadsStopped);
        Assert.Equal(1, report.Saved);

        calls.Clear();
        ServerShutdown.Run("test", 15, steps);
        Assert.Equal(new[] { "announce:" + ServerShutdown.AnnouncementText(15), "wait:15", "network", "save", "offline" }, calls);
    }

    [Theory]
    [InlineData(null, 0)]
    [InlineData("", 0)]
    [InlineData("abc", 0)]
    [InlineData("30", 30)]
    [InlineData(" 5 ", 5)]
    [InlineData("-4", 0)]
    [InlineData("99999", ServerShutdown.MaxGraceSeconds)]
    public void GraceSecondsParseAndClamp(string raw, int expected)
    {
        Assert.Equal(expected, ServerShutdown.ParseGrace(raw, 0));
    }

    [Fact]
    public void AnnouncementSaysWhenAndThatProgressIsSaved()
    {
        Assert.Contains("in 30 seconds", ServerShutdown.AnnouncementText(30));
        Assert.Contains("now", ServerShutdown.AnnouncementText(0));
        Assert.Contains("saved", ServerShutdown.AnnouncementText(0));
    }

    [Fact]
    public void FinalSaveWritesOncePerSessionButRetriesAfterAFailure()
    {
        var client = OnWorldClient(701);
        int saves = 0;

        Assert.False(FinalSave.Save(client, "test", _ => { saves++; throw new InvalidOperationException("db down"); }));
        Assert.Equal(1, saves);
        Assert.True(FinalSave.Save(client, "test", _ => saves++));
        Assert.Equal(2, saves);
        Assert.True(FinalSave.Save(client, "test", _ => saves++)); // already final: no second write
        Assert.Equal(2, saves);
        Assert.True(client.playerData.lastSaveTime > 0);

        // Never for a bot, a session that never entered the world, or one mid district change.
        var bot = OnWorldClient(702);
        typeof(WorldClient).GetField("<IsBot>k__BackingField", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(bot, true);
        var unentered = OnWorldClient(703);
        unentered.playerData.setOnWorld(false);
        var moving = OnWorldClient(704);
        moving.playerData.worldChangePending = true;
        foreach (var skipped in new[] { bot, unentered, moving })
        {
            Assert.False(FinalSave.Save(skipped, "test", _ => saves++));
        }
        Assert.Equal(2, saves);
    }

    [Fact]
    public void ShutdownSkipsBotsWithoutTouchingTheDatabase()
    {
        var bot = OnWorldClient(801);
        typeof(WorldClient).GetField("<IsBot>k__BackingField", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(bot, true);
        Assert.False(ServerShutdown.SaveOnlinePlayer(bot));
        Assert.False(ServerShutdown.SaveOnlinePlayer(null!));
    }

    [Fact]
    public void WorldThreadsStopWakesSleepingLoopsAndJoinsThem()
    {
        var threads = (WorldThreads)RuntimeHelpers.GetUninitializedObject(typeof(WorldThreads));
        typeof(WorldThreads).GetField("stopSignal", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(threads, new ManualResetEventSlim(false));
        MethodInfo sleep = typeof(WorldThreads).GetMethod("SleepUnlessStopping", BindingFlags.Instance | BindingFlags.NonPublic)!;
        int passes = 0;
        Thread Loop() => new Thread(() =>
        {
            while (!threads.StopRequested)
            {
                Interlocked.Increment(ref passes);
                sleep.Invoke(threads, new object[] { 60_000 }); // a long interval: only the stop signal wakes it
            }
        });
        threads.timersThread = Loop();
        threads.viewVisibleThread = Loop();
        threads.flushThread = Loop();
        threads.timersThread.Start();
        threads.viewVisibleThread.Start();
        threads.flushThread.Start();
        SpinWait.SpinUntil(() => Volatile.Read(ref passes) >= 3, 5000);

        var clock = System.Diagnostics.Stopwatch.StartNew();
        Assert.True(threads.Stop(TimeSpan.FromSeconds(10)));
        Assert.True(clock.Elapsed < TimeSpan.FromSeconds(5));
        Assert.False(threads.timersThread.IsAlive || threads.viewVisibleThread.IsAlive || threads.flushThread.IsAlive);
    }

    [Fact]
    public void ConsoleShutdownCommandParsesTheGraceAndOtherCommandsDoNotStop()
    {
        var requests = new List<(string, int)>();
        void Request(string reason, int grace) => requests.Add((reason, grace));
        Assert.Null(ServerLifecycle.RunConsoleCommand("   ", Request, () => 0));
        Assert.Contains("Shutting down", ServerLifecycle.RunConsoleCommand("shutdown", Request, () => 0));
        Assert.Contains("in 45 s", ServerLifecycle.RunConsoleCommand("  SHUTDOWN 45 ", Request, () => 0));
        Assert.Contains("Usage", ServerLifecycle.RunConsoleCommand("shutdown soon", Request, () => 0));
        Assert.Contains("Usage", ServerLifecycle.RunConsoleCommand("shutdown -1", Request, () => 0));
        ServerLifecycle.RunConsoleCommand("stop 99999", Request, () => 0);
        Assert.Contains("3 players", ServerLifecycle.RunConsoleCommand("online", Request, () => 3));
        Assert.Contains("Unknown command", ServerLifecycle.RunConsoleCommand("reboot", Request, () => 0));
        Assert.Equal(new[] { ("console", ServerShutdown.DefaultGraceSeconds), ("console", 45), ("console", ServerShutdown.MaxGraceSeconds) }, requests);
    }
}
