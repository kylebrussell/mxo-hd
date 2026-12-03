using System.Diagnostics;
using System.Globalization;
namespace HeadlessClient;

/// <summary>
/// The last thing a player did before the session ended reaches the database: a graceful server shutdown (console
/// 'shutdown', the same pass SIGTERM and Ctrl+C run), a dropped connection's idle reap, and a retail jack-out. Each
/// moves the character with ?gotopos (which sets the server-side position) and ends the session at once, well inside
/// the 20 s autosave interval for the shutdown case, then reads the stored row and logs back in.
/// </summary>
public static partial class Scenarios
{
    // A property, not a field: the scenario list in another part of this class may initialize first.
    private static IReadOnlyDictionary<string, string> PersistenceEnvironment =>
        new Dictionary<string, string> { ["MXO_MOBS"] = "" };

    private static async Task<double[]> StoredPosition(ScenarioContext context, uint charId) =>
        (await context.Database.ScalarAsync($"SELECT x+0e0,y+0e0,z+0e0 FROM characters WHERE charId={charId}"))
            .Split('\t').Select(v => double.Parse(v, CultureInfo.InvariantCulture)).ToArray();

    private static async Task MoveWithGotopos(HeadlessPlayer player, int x, int y, int z)
    {
        player.SkipReceived();
        player.SendChat($"?gotopos {x} {y} {z}");
        await player.WaitForTextAsync("Teleported!");
    }

    private static void CheckPosition(double[] stored, int x, int y, int z, string what)
    {
        Check.Equal($"{x * 100.0:0.###},{y * 100.0:0.###},{z * 100.0:0.###}",
            string.Join(",", stored.Select(v => v.ToString("0.###", CultureInfo.InvariantCulture))), what);
    }

    private static async Task<bool> DebugLogShows(ServerInstance server, string text)
    {
        for (int i = 0; i < 30 && !server.DebugLog().Contains(text); i++) await Task.Delay(100); // the log writer is asynchronous
        return server.DebugLog().Contains(text);
    }

    private static async Task<HeadlessPlayer> RelogWhenReleased(ServerAddress server, uint charId, string handle, TimeSpan within)
    {
        var clock = Stopwatch.StartNew();
        while (true)
        {
            try { return await HeadlessPlayer.LoginAsync(server, "user" + charId, handle); }
            catch (InvalidOperationException error) when (error.Message.Contains("already in use") && clock.Elapsed < within)
            {
                await Task.Delay(250);
            }
        }
    }

    private static async Task ShutdownSavesEveryoneAndRelogs(ScenarioContext context)
    {
        var alice = await context.AddPlayerAsync(new CharacterSeed("ShutAlice"));
        var bob = await context.AddPlayerAsync(new CharacterSeed("ShutBob") { X = 17500 });
        await alice.EnterWorldAsync();
        await bob.EnterWorldAsync();
        uint aliceId = alice.CharId, bobId = bob.CharId;
        string aliceHandle = alice.Handle, bobHandle = bob.Handle;

        await MoveWithGotopos(alice, 171, 6, 27);
        await MoveWithGotopos(bob, 182, 7, 31);
        alice.SkipReceived();

        // Straight after the move and well before the first 20 s autosave (staggered by charId): only a save made by the
        // shutdown itself can hold the new positions. A server that ignores the command is killed after 8 s.
        bool exited = await context.Server.ShutdownGracefullyAsync(TimeSpan.FromSeconds(8));
        string output = context.Server.FullOutput();
        if (!exited) context.Server.Dispose(); // what an operator's kill would do; the rows show what that loses
        // The rows first: after a kill (no graceful path) they show exactly what a stop loses.
        CheckPosition(await StoredPosition(context, aliceId), 171, 6, 27, "Alice's last position saved by the shutdown");
        CheckPosition(await StoredPosition(context, bobId), 182, 7, 31, "Bob's last position saved by the shutdown");
        Check.That(exited, "Console 'shutdown' stops the server by itself within 8 s");
        Check.Equal(0, context.Server.ExitCode ?? -1, "Clean exit code when every player saved");
        await alice.WaitForTextAsync("shutting down for maintenance", TimeSpan.FromSeconds(1));
        Check.Equal(0, alice.World.Problems.Count + bob.World.Problems.Count, "Shutdown announcement framed cleanly");
        Check.That(output.Contains("[SHUTDOWN] Saved 2 of 2 online players (0 skipped, 0 failed)"),
            "Shutdown saved both players: " + string.Join(" | ", output.Split('\n').Where(l => l.Contains("[SHUTDOWN]"))));

        Check.Equal(0L, await context.Database.LongAsync($"SELECT SUM(is_online) FROM characters WHERE charId IN ({aliceId},{bobId})"),
            "Shutdown marks everyone offline");
        alice.Dispose();
        bob.Dispose();

        using ServerInstance restarted = await ServerInstance.StartAsync(context.RepositoryRoot, context.Database.Name, PersistenceEnvironment);
        using HeadlessPlayer again = await HeadlessPlayer.LoginAsync(restarted.Address, "user" + aliceId, aliceHandle);
        await again.EnterWorldAsync();
        again.SendRpc("81 48");
        await again.WaitForRpcAsync("81 49");
        CheckPosition(await StoredPosition(context, aliceId), 171, 6, 27, "Relogged at the shutdown position");
        Check.Equal(1L, await context.Database.LongAsync($"SELECT is_online FROM characters WHERE charId={aliceId}"), "Relogged online once");
        Check.Equal(0, again.World.Problems.Count, "Relog framing");

        // The restarted server stops the same way with a player online.
        Check.That(await restarted.ShutdownGracefullyAsync(TimeSpan.FromSeconds(30)), "Second shutdown with one player online");
        Check.That(restarted.FullOutput().Contains("[SHUTDOWN] Saved 1 of 1 online players"), "Second shutdown saved the relogged player");
    }

    private static async Task DisconnectReapSavesLastPosition(ScenarioContext context)
    {
        var player = await context.AddPlayerAsync(new CharacterSeed("DropSave"));
        await player.EnterWorldAsync();
        uint charId = player.CharId;
        string handle = player.Handle;
        await MoveWithGotopos(player, 168, 5, 28);

        // Close without 80 fe 00: the session is held for the 30 s idle timeout, then reaped.
        player.Dispose();
        var clock = Stopwatch.StartNew();
        while (await context.Database.LongAsync($"SELECT is_online FROM characters WHERE charId={charId}") != 0)
        {
            Check.That(clock.Elapsed < TimeSpan.FromSeconds(60), "Idle reap within 60 s");
            await Task.Delay(500);
        }
        CheckPosition(await StoredPosition(context, charId), 168, 5, 28, "Dropped connection's last position saved");
        Check.That(await DebugLogShows(context.Server, $"[SESSION] Final save (disconnect) for charId {charId}"), "The reap made the final save");

        using HeadlessPlayer again = await RelogWhenReleased(context.Server.Address, charId, handle, TimeSpan.FromSeconds(5));
        await again.EnterWorldAsync();
        CheckPosition(await StoredPosition(context, charId), 168, 5, 28, "Relogged at the dropped position");
        Check.Equal(0, again.World.Problems.Count, "Relog framing");
    }

    private static async Task JackoutSavesLastPosition(ScenarioContext context)
    {
        var player = await context.AddPlayerAsync(new CharacterSeed("JackSave"));
        await player.EnterWorldAsync();
        uint charId = player.CharId;
        string handle = player.Handle;
        await MoveWithGotopos(player, 166, 5, 26);
        player.SendRpc("80 fc 02");
        await player.WaitForRpcAsync("80 fd", TimeSpan.FromSeconds(40));
        player.SkipReceived();
        player.SendRpc("80 fe 00");
        await player.WaitForRpcAsync("80 fd");
        player.Dispose();

        using HeadlessPlayer again = await RelogWhenReleased(context.Server.Address, charId, handle, TimeSpan.FromSeconds(3));
        CheckPosition(await StoredPosition(context, charId), 166, 5, 26, "Jack-out saved the last position");
        Check.That(await DebugLogShows(context.Server, $"[SESSION] Final save (quit) for charId {charId}"), "The quit made the final save");
        Check.That(!context.Server.DebugLog().Contains($"[SESSION] Final save (disconnect) for charId {charId}"),
            "The reap after a quit doesn't save again");
        await again.EnterWorldAsync();
        Check.Equal(0, again.World.Problems.Count, "Relog framing");
    }
}
