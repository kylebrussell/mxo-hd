using System.Diagnostics;
namespace HeadlessClient;

public static partial class Scenarios
{
    /// <summary>
    /// A clean end of session releases the character at once (docs/SESSION-RELEASE.md): a full 30 s jack-out
    /// (80 fc 02 ... 80 fd, 80 fe 00), then the same character logs back in within 2 s. Only a session that just goes
    /// silent keeps the 30 s reap.
    /// </summary>
    private static async Task SessionRelease(ScenarioContext context)
    {
        var p = await context.AddPlayerAsync(new CharacterSeed("ReleaseRelog"));
        await p.EnterWorldAsync();
        string username = await context.Database.ScalarAsync($"SELECT username FROM users JOIN characters USING(userId) WHERE charId={p.CharId}");

        // The ordinary jack-out: 80 fc 02 starts the 30 s countdown, 80 fd ends it, the client confirms with 80 fe 00.
        p.SendRpc("80 fc 02");
        await p.WaitForRpcAsync("80 fd", TimeSpan.FromSeconds(40));
        p.SendRpc("80 fe 00");
        await p.WaitUntilAsync(() => context.Server.DebugLog().Contains("[SESSION] 80 fe 00 quit: releasing character " + p.CharId),
            "The confirmed quit releases the character", TimeSpan.FromSeconds(5));
        p.Dispose();

        var clock = Stopwatch.StartNew();
        using var again = await HeadlessPlayer.LoginAsync(context.Server.Address, username, p.Handle);
        double selected = clock.Elapsed.TotalSeconds;
        Check.That(selected < 2, $"The same character is selectable {selected:0.00} s after the jack-out, under 2 s");
        await again.EnterWorldAsync();
        Check.Equal(0, again.World.Problems.Count, "Relogged session parses cleanly");

        // The web proxy's clean close (deselect, logout, closed WebSocket): the quit without a countdown.
        again.SendRpc("80 fe 00");
        await again.WaitForRpcAsync("80 fd");
        again.Dispose();
        clock.Restart();
        using var third = await HeadlessPlayer.LoginAsync(context.Server.Address, username, p.Handle);
        double afterClose = clock.Elapsed.TotalSeconds;
        Check.That(afterClose < 2, $"Selectable {afterClose:0.00} s after a clean close, under 2 s");
        await third.EnterWorldAsync();

        // A session that just goes silent keeps the 30 s reap: the character is still in use straight away.
        third.Dispose();
        await Task.Delay(TimeSpan.FromSeconds(1));
        try
        {
            using var early = await HeadlessPlayer.LoginAsync(context.Server.Address, username, p.Handle);
            throw new ScenarioFailure("A silent session was released before the 30 s reap");
        }
        catch (InvalidOperationException e) when (e.Message.Contains("already in use")) { }
        Console.WriteLine($"  Relog after jack-out {selected:0.00} s, after clean close {afterClose:0.00} s; silent drop still held");
    }
}
