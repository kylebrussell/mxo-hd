using System.Diagnostics;

namespace HeadlessClient;

public static partial class Scenarios
{
    // ScalarAsync's long-lived session returns exactly what a one-shot docker exec returns, reports SQL errors the same
    // way, and is faster per poll. Prints both latencies.
    private static async Task DbPollSession(ScenarioContext context)
    {
        var db = context.Database;
        await db.ExecuteAsync("INSERT INTO char_active_missions(charId,payload) VALUES (990001,'{\"a\":1}'),(990002,NULL)");
        string[] queries =
        {
            "SELECT HEX(payload) FROM char_active_missions WHERE charId=990001",
            "SELECT IFNULL(HEX(payload),'') FROM char_active_missions WHERE charId=990002",
            "SELECT payload FROM char_active_missions WHERE charId=990002",
            "SELECT HEX(payload) FROM char_active_missions WHERE charId=1",
            "SELECT charId FROM char_active_missions WHERE charId>990000 ORDER BY charId",
            "SELECT COUNT(*) FROM char_active_missions",
        };
        foreach (string sql in queries)
        {
            Check.That(MysqlPollSession.Pollable(sql), "Pollable: " + sql);
            Check.Equal((await db.ExecuteAsync(sql)).Trim(), await db.ScalarAsync(sql), "Same output: " + sql);
        }

        string? oneShot = null, polled = null;
        try { await db.ExecuteAsync("SELECT nope FROM char_active_missions"); } catch (InvalidOperationException e) { oneShot = e.Message; }
        try { await db.ScalarAsync("SELECT nope FROM char_active_missions"); } catch (InvalidOperationException e) { polled = e.Message; }
        Check.That(oneShot != null && polled != null && polled.Contains("Unknown column 'nope'"), "Both report the SQL error: " + polled);
        Check.Equal("1", await db.ScalarAsync("SELECT COUNT(*) FROM char_active_missions WHERE charId=990001"), "The session survives an error");

        const int polls = 20;
        var watch = Stopwatch.StartNew();
        for (int i = 0; i < polls; i++) await db.ExecuteAsync(queries[0]);
        double execute = watch.Elapsed.TotalMilliseconds / polls;
        watch.Restart();
        for (int i = 0; i < polls; i++) await db.ScalarAsync(queries[0]);
        double session = watch.Elapsed.TotalMilliseconds / polls;
        Console.WriteLine($"[DB POLL] one-shot docker exec {execute:0.0} ms per poll; long-lived session {session:0.0} ms per poll");
        Check.That(session < execute, "The session poll is faster than a docker exec");
    }
}
