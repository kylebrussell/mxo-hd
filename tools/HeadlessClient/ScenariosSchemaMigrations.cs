namespace HeadlessClient;

/// <summary>
/// Versioned schema migrations against a real database made from SQL/reality_hd.sql (the populated dev seed): the
/// first start records every migration in schema_version and leaves no MyISAM table; a restart applies nothing and
/// changes nothing; seeded rows and a player's session survive both.
/// </summary>
public static partial class Scenarios
{
    private static async Task<string> SchemaFingerprint(ScenarioContext context) =>
        await context.Database.ScalarAsync(
            "SELECT GROUP_CONCAT(CONCAT(TABLE_NAME,':',ENGINE,':',(SELECT COUNT(*) FROM information_schema.COLUMNS c " +
            "WHERE c.TABLE_SCHEMA=t.TABLE_SCHEMA AND c.TABLE_NAME=t.TABLE_NAME)) ORDER BY TABLE_NAME SEPARATOR ' ') " +
            "FROM information_schema.TABLES t WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE'");

    private static async Task SchemaMigrationsUpgradeIdempotently(ScenarioContext context)
    {
        int latest = hds.databases.SchemaMigrations.LatestVersion;
        Check.Equal(latest.ToString(), await context.Database.ScalarAsync("SELECT MAX(version) FROM schema_version"),
            "First start records the latest migration");
        Check.Equal(latest.ToString(), await context.Database.ScalarAsync("SELECT COUNT(*) FROM schema_version"),
            "Every migration recorded once");
        Check.Equal("", await context.Database.ScalarAsync(
            "SELECT IFNULL(GROUP_CONCAT(TABLE_NAME),'') FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() " +
            "AND TABLE_TYPE='BASE TABLE' AND ENGINE<>'InnoDB'"), "No MyISAM table left");
        Check.That(context.Server.OutputLines("[SCHEMA] Applying migration").Count == latest, "Applied on the first start");

        // Seeded rows survived the engine rebuilds.
        long users = await context.Database.LongAsync("SELECT COUNT(*) FROM users");
        long districts = await context.Database.LongAsync("SELECT COUNT(*) FROM districts");
        long hardlines = await context.Database.LongAsync("SELECT COUNT(*) FROM data_hardlines");
        Check.That(users > 0 && districts > 0 && hardlines > 0, $"Seed rows kept (users {users}, districts {districts}, hardlines {hardlines})");

        // A transaction on a converted table now rolls back (it silently didn't on MyISAM).
        await context.Database.ExecuteAsync("START TRANSACTION; UPDATE worlds SET name=CONCAT(name,'x'); ROLLBACK;");
        Check.Equal(0L, await context.Database.LongAsync("SELECT COUNT(*) FROM worlds WHERE name LIKE '%x'"), "worlds rolls back");

        var player = await context.AddPlayerAsync(new CharacterSeed("SchemaKeep"));
        await player.EnterWorldAsync();
        uint charId = player.CharId;
        string handle = player.Handle;
        string before = await SchemaFingerprint(context);
        string applied = await context.Database.ScalarAsync("SELECT GROUP_CONCAT(CONCAT(version,'@',applied_at) ORDER BY version) FROM schema_version");
        player.Dispose();
        context.Server.Dispose();

        using ServerInstance restarted = await ServerInstance.StartAsync(context.RepositoryRoot, context.Database.Name);
        Check.That(restarted.OutputLines("[SCHEMA] Applying migration").Count == 0, "Restart applies nothing");
        Check.That(restarted.OutputLines($"[SCHEMA] Database schema version {latest} (up to date)").Count == 1, "Restart reports up to date");
        string after = await SchemaFingerprint(context);
        var gone = before.Split(' ').Except(after.Split(' ')).ToList();
        // Tables the server still creates on first use (not schema migrations) may appear on any start.
        string[] lazyTables = { "world_luggables", "mail", "ignorelist", "char_recipes", "char_death_penalty",
            "local_support_tickets", "local_bug_reports", "local_support_comments" };
        var added = after.Split(' ').Except(before.Split(' '))
            .Where(t => !lazyTables.Contains(t.Split(':')[0]) || before.Contains(t.Split(':')[0] + ":")).ToList();
        Check.That(gone.Count == 0 && added.Count == 0,
            "Restart changes no table, engine or column: gone [" + string.Join(" ", gone) + "] added [" + string.Join(" ", added) + "]");
        Check.Equal(applied, await context.Database.ScalarAsync("SELECT GROUP_CONCAT(CONCAT(version,'@',applied_at) ORDER BY version) FROM schema_version"),
            "schema_version rows untouched");

        using HeadlessPlayer again = await RelogWhenReleased(restarted.Address, charId, handle, TimeSpan.FromSeconds(40));
        await again.EnterWorldAsync();
        Check.Equal(0, again.World.Problems.Count, "Relog after restart framing");
    }
}
