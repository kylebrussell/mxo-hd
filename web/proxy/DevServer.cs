using System.Globalization;
using HeadlessClient;

namespace MxoProxy;

/// <summary>
/// A disposable mxo-hd server for development: its own throwaway database (mxotest_web_*, made by HeadlessClient's
/// ThrowawayDatabase from SQL/reality_hd.sql via `docker exec`), its own working directory under %TEMP%\mxo-headless,
/// and OS-assigned ports that are never the shared defaults. Seeds two test accounts. Everything goes away on dispose.
/// </summary>
public sealed class DevServer : IDisposable
{
    /// <summary>Shared instance ports another session uses; a disposable server must never sit on them.</summary>
    public static readonly int[] ReservedPorts = { 10000, 10001, 10002, 11000, 3306, 55557 };

    // SQL/reality_hd.sql ships one RSA key for all accounts; HeadlessClient copies it from user 28. Character 2's RSI
    // and abilities are the template rows in *this* throwaway database (never the shared one).
    private const int TemplateUser = 28;
    private const int TemplateCharacter = 2;

    // Memory capacity follows experience (hds AbilityMemory.ForExperience: 16 at level 1, 40 at level 10). Seed level 10
    // with exactly its experience (hds PlayerProgression.ExperienceForLevel(10)) and copy the template's abilities
    // unloaded, so loads fit the cap. Level 50 was tried first: the server then rejected every move from the spawn
    // (ControlActions.CanMove false, the character shown dead), so the e2e walk never finished.
    private const long Level10Experience = 1_282_500;

    // [s8social] The template has the Coder chain up to Coder (18) but not the rest of CompileAbility's (277) prerequisites,
    // and 277 grants Compile Items (969): without it the server refuses the Code Compiler Tool's session (hds
    // CraftingSession.Process). Seed the missing links known and unloaded, at level 10 (the character's level, above every
    // ReqAbilityLevel in hds data/ability_catalog.json: 275 needs 276 at 5, 297 and 512 at 4; 277 needs 275). The client
    // loads them like any other ability. Rows are 0x80000000 | id << 10.
    private static readonly uint[] CompileChain = { 276, 297, 512, 275, 277 }; // Decompile, Cryptography, Repair Items, Programmer, Compile

    // [openers] The Spy chain the at-rest sneak openers need (play.html?e2e=opener, docs/COMBAT.md "Sneak openers"):
    // Twist Throw (286) and Running Bulldog (387) with every prerequisite in their closures (hds data/ability_catalog.json),
    // known and unloaded, each at least at the training level its dependants ask for (164 at 17 and 284 at 20 for 286;
    // 120 at 17 and 175 at 19 for 387; 10 otherwise). Rows the template already has are only raised to that level. The
    // e2e loads them one root at a time, so the batch rule on archived parents above the character's level never applies.
    private static readonly (uint Id, int Level)[] SpyChain =
    {
        (2, 10), (113, 10), (130, 10), (185, 10), (143, 10), (151, 10), (1112, 10), (152, 10), (123, 10), (121, 10), (1125, 10), (155, 10),
        (164, 17), (141, 10), (153, 10), (118, 10), (284, 20), (286, 10),
        (120, 17), (142, 10), (292, 10), (131, 10), (175, 19), (387, 10),
        // [throws] Suplex (287, opener round 19597) and the at-rest special motions (mxo-hd PR 1200, ?e2e=throws): Deadly
        // Throw 279 and Crippling Throw 280 (Spy, through Wicked Aim 278: at 20 / 25 / 27 for 279 / 280 / 287), Hindering
        // Shot 130 with its style Handguns 129 (through Firearms Expert 125 at 10), Deadly Shot 454 with Rifles 147 (125 at
        // 15, 147 at 17, Advanced Riflery 252 at 30, Rifle Mastery 441 at 46). Their memory and 441's character level 33
        // need more than level 10: the e2e raises the level with ?addexp first.
        (278, 27), (279, 10), (280, 10), (287, 10),
        (116, 10), (124, 10), (105, 10), (135, 10), (145, 10), (154, 10), (125, 15), (129, 10),
        (147, 17), (176, 10), (126, 10), (128, 10), (252, 30), (253, 10), (254, 10), (251, 10), (441, 46), (450, 10), (454, 10),
    };

    public static readonly (int Id, string User, string Handle, double X, double Y, double Z)[] Seeds =
    {
        (4101, "webrunner", "WebRunner", 17020, 495, 2693),
        (4102, "webrunner", "WebScout", 17120, 495, 2793),
        (4201, "webwatcher", "WebWatcher", 17320, 495, 2693),
    };

    /// <summary>
    /// Throwaway database label: mxotest_&lt;label&gt;_*. Parallel worktrees set MXO_PROXY_DB_LABEL (web1, web3, …) so one
    /// proxy's --drop-leftovers never drops another live proxy's database.
    /// </summary>
    public static readonly string Label = LabelFromEnvironment();

    private static string LabelFromEnvironment()
    {
        string label = Environment.GetEnvironmentVariable("MXO_PROXY_DB_LABEL") ?? "web";
        if (!System.Text.RegularExpressions.Regex.IsMatch(label, "^web[0-9a-z]{0,6}$")) throw new ArgumentException("MXO_PROXY_DB_LABEL must match web[0-9a-z]{0,6}");
        return label;
    }

    public ThrowawayDatabase Database { get; }
    public ServerInstance Server { get; }

    private DevServer(ThrowawayDatabase database, ServerInstance server)
    {
        Database = database;
        Server = server;
    }

    public static async Task<DevServer> StartAsync(ProxyOptions options, Action<string> log)
    {
        if (!File.Exists(Path.Combine(options.RepositoryRoot, "SQL", "reality_hd.sql")))
            throw new FileNotFoundException("mxo-hd schema not found (pass --repo)", options.RepositoryRoot);
        if (!File.Exists(options.ServerDll))
            throw new FileNotFoundException("Server build not found; run `npm run proxy:vendor`", options.ServerDll);
        Environment.SetEnvironmentVariable("MXO_HEADLESS_SERVER_DLL", options.ServerDll);
        Environment.SetEnvironmentVariable("MXO_SERVER_LOG", "0");

        log($"creating throwaway database (mxotest_{Label}_*)…");
        ThrowawayDatabase database = await ThrowawayDatabase.CreateAsync(options.RepositoryRoot, Label);
        try
        {
            ServerInstance? server = null;
            for (int attempt = 0; attempt < 3 && server == null; attempt++)
            {
                log($"starting disposable server ({database.Name})…");
                ServerInstance candidate = await ServerInstance.StartAsync(options.RepositoryRoot, database.Name);
                ServerAddress a = candidate.Address;
                if (new[] { a.AuthPort, a.MarginPort, a.WorldPort }.Any(ReservedPorts.Contains))
                {
                    candidate.Dispose(); // the OS handed out a shared default port: try again
                    continue;
                }
                server = candidate;
            }
            if (server == null) throw new InvalidOperationException("Couldn't get non-default ports");
            DevServer dev = new(database, server);
            await dev.SeedAsync();
            log($"server up: auth {server.Address.AuthPort}/tcp, margin {server.Address.MarginPort}/tcp, world {server.Address.WorldPort}/udp, " +
                $"pid {server.ProcessId}, dir {server.WorkingDirectory}");
            return dev;
        }
        catch
        {
            database.Dispose();
            throw;
        }
    }

    private Task<string> SeedAsync()
    {
        string sql = "";
        foreach (string user in Seeds.Select(s => s.User).Distinct())
        {
            int userId = Seeds.First(s => s.User == user).Id;
            sql += $"INSERT INTO users (userId, username, publicExponent, publicModulus, privateExponent, account_status, passwordmd5)\n" +
                   $"  SELECT {userId}, '{user}', publicExponent, publicModulus, privateExponent, 0, passwordmd5 FROM users WHERE userId = {TemplateUser};\n";
        }
        foreach (var s in Seeds)
        {
            int userId = Seeds.First(x => x.User == s.User).Id;
            // WebRunner & WebScout start Zion-aligned with repZion=100 (stock crew threshold >= 16); WebWatcher stays
            // repZion=0 so live crew-reputation refusal tests (0x0d000028) can target WebWatcher directly.
            int alignment = s.Handle == "WebWatcher" ? 0 : 1;
            int repZion = s.Handle == "WebWatcher" ? 0 : 100;
            sql += FormattableString.Invariant($@"
INSERT INTO characters (charId, userId, worldId, status, handle, firstName, lastName, background, x, y, z, rotation,
    healthC, healthM, innerStrC, innerStrM, level, profession, alignment, pvpflag, conquest_points, exp, cash, repZion,
    district, districtId, factionId, crewId, is_deleted, is_online, created)
  VALUES ({s.Id}, {userId}, 1, 0, '{s.Handle}', 'Web', 'Client', '', {s.X}, {s.Y}, {s.Z}, 0,
    500, 500, 200, 200, 10, 2, {alignment}, 0, 0, {Level10Experience}, 1000, {repZion}, 'slums', 1, 0, 0, 0, 0, NOW());
CREATE TEMPORARY TABLE rsi_copy AS SELECT * FROM rsivalues WHERE charid = {TemplateCharacter};
UPDATE rsi_copy SET charid = {s.Id};
INSERT INTO rsivalues SELECT * FROM rsi_copy;
DROP TEMPORARY TABLE rsi_copy;
INSERT INTO char_abilities (char_id, slot, ability_id, level, is_loaded, ability_name)
  SELECT {s.Id}, slot, ability_id, level, 0, ability_name FROM char_abilities WHERE char_id = {TemplateCharacter};
");
            foreach (uint id in CompileChain)
                sql += $"INSERT INTO char_abilities (char_id, slot, ability_id, level, is_loaded, ability_name)\n" +
                       $"  SELECT {s.Id}, MAX(slot) + 1, {unchecked((int)(0x80000000u | (id << 10)))}, 10, 0, '' FROM char_abilities WHERE char_id = {s.Id};\n";
            // The template shares archive slots between abilities (slot 1: Hyper Sprint 184 and Combat Insight 113), and
            // the server never loads from an ambiguous slot (AbilityMemory.Plan): drop such chain rows, re-added below.
            sql += $"CREATE TEMPORARY TABLE shared_slots AS SELECT slot FROM char_abilities WHERE char_id = {s.Id} GROUP BY slot HAVING COUNT(*) > 1;\n" +
                   $"DELETE FROM char_abilities WHERE char_id = {s.Id} AND slot IN (SELECT slot FROM shared_slots) AND ((ability_id & 0x7fffffff) >> 10) IN ({string.Join(", ", SpyChain.Select(x => x.Id))});\n" +
                   "DROP TEMPORARY TABLE shared_slots;\n";
            foreach (var (id, level) in SpyChain)
            {
                int descriptor = unchecked((int)(0x80000000u | (id << 10)));
                sql += $"INSERT INTO char_abilities (char_id, slot, ability_id, level, is_loaded, ability_name)\n" +
                       $"  SELECT {s.Id}, MAX(slot) + 1, {descriptor}, {level}, 0, '' FROM char_abilities WHERE char_id = {s.Id} HAVING SUM(ability_id = {descriptor}) = 0;\n" +
                       $"UPDATE char_abilities SET level = GREATEST(level, {level}) WHERE char_id = {s.Id} AND ability_id = {descriptor};\n";
            }
        }
        return Database.ExecuteAsync(sql);
    }

    /// <summary>[throws] Lines of the server's DebugLog.txt (Output.WriteDebugLog: [SNEAK-OPENER-ROUND], [AT-REST-MOTION] …, which
    /// stdout doesn't carry) that contain <paramref name="query"/>, the last <paramref name="count"/>.</summary>
    public string[] DebugLogLines(string query, int count)
    {
        string path = Path.Combine(Server.WorkingDirectory, "DebugLog.txt");
        if (!File.Exists(path)) return Array.Empty<string>();
        using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        using var reader = new StreamReader(stream);
        var lines = new List<string>();
        for (string? line; (line = reader.ReadLine()) != null;)
            if (line.Contains(query, StringComparison.Ordinal)) lines.Add(line.TrimEnd('\r'));
        return lines.TakeLast(Math.Clamp(count, 1, 1000)).ToArray();
    }

    /// <summary>The position the server last saved for a character (it saves every ~20 s and on ?save).</summary>
    public async Task<(double X, double Y, double Z, double Rotation)?> SavedPositionAsync(string handle)
    {
        if (handle.Length is 0 or > 32 || !handle.All(char.IsAsciiLetterOrDigit)) throw new ArgumentException("bad handle");
        string row = (await Database.ExecuteAsync($"SELECT x, y, z, rotation FROM characters WHERE handle = '{handle}'")).Trim();
        if (row.Length == 0) return null;
        double[] v = row.Split('\t').Select(p => double.Parse(p, CultureInfo.InvariantCulture)).ToArray();
        return (v[0], v[1], v[2], v[3]);
    }

    /// <summary>The rsivalues row of a character (hds getRsiValues order: sex, body, hat, face, shirt, coat, pants, shoes,
    /// gloves, glasses, hair, facialdetail, shirtcolor, pantscolor, coatcolor, shoecolor, glassescolor, haircolor, skintone,
    /// tattoo, facialdetailcolor, leggins), for the character-select avatars; the browser packs it (src/game/rsi-pack.ts).</summary>
    /// <remarks>
    /// docs/PERF.md: cached per user. The query is a `docker exec` into MySQL (0.3–1 s), a harness cost a retail login
    /// doesn't have. A cached answer is returned at once and refreshed in the background (rsivalues change only at
    /// creation or a customize, so the next select shows a customize); creating a character bumps
    /// <see cref="RsiGeneration"/>, and a cache from an older generation is not used.
    /// </remarks>
    public Task<(uint CharId, int[] Values)[]> RsiValuesAsync(string user)
    {
        if (user.Length is 0 or > 32 || !user.All(char.IsAsciiLetterOrDigit)) throw new ArgumentException("bad user");
        int gen = Volatile.Read(ref rsiGeneration);
        if (rsiCache.TryGetValue(user, out var hit) && hit.Gen == gen)
        {
            if (Interlocked.CompareExchange(ref rsiRefreshing, 1, 0) == 0)
                _ = QueryRsiAsync(user).ContinueWith(t =>
                {
                    if (t.IsCompletedSuccessfully && Volatile.Read(ref rsiGeneration) == gen) rsiCache[user] = (gen, t.Result);
                    Volatile.Write(ref rsiRefreshing, 0);
                }, TaskScheduler.Default);
            return Task.FromResult(hit.Rows);
        }
        return QueryRsiAsync(user).ContinueWith(t => { rsiCache[user] = (gen, t.Result); return t.Result; }, TaskScheduler.Default);
    }

    private readonly System.Collections.Concurrent.ConcurrentDictionary<string, (int Gen, (uint CharId, int[] Values)[] Rows)> rsiCache = new();
    private int rsiRefreshing;
    private static int rsiGeneration;
    /// <summary>A character was created: cached character-select looks are stale.</summary>
    public static void RsiChanged() => Interlocked.Increment(ref rsiGeneration);

    private async Task<(uint CharId, int[] Values)[]> QueryRsiAsync(string user)
    {
        string rows = (await Database.ExecuteAsync(
            "SELECT c.charId, r.sex, r.body, r.hat, r.face, r.shirt, r.coat, r.pants, r.shoes, r.gloves, r.glasses, r.hair, r.facialdetail, " +
            "r.shirtcolor, r.pantscolor, r.coatcolor, r.shoecolor, r.glassescolor, r.haircolor, r.skintone, r.tattoo, r.facialdetailcolor, r.leggins " +
            $"FROM characters c JOIN users u ON u.userId = c.userId JOIN rsivalues r ON r.charid = c.charId WHERE u.username = '{user}' AND c.is_deleted = 0")).Trim();
        if (rows.Length == 0) return Array.Empty<(uint, int[])>();
        return rows.Split('\n').Select(l => l.Trim().Split('\t')).Where(f => f.Length == 23)
            .Select(f => (uint.Parse(f[0]), f.Skip(1).Select(v => int.TryParse(v, out int x) ? x : 0).ToArray())).ToArray();
    }

    /// <summary>
    /// Drops databases this proxy left after a hard kill: mxotest_&lt;Label&gt;_* only (never mxotest_run_* or anything else,
    /// which other sessions' harness runs own). Same `docker exec` pattern as scripts/throwaway-db.sh; no passwords here.
    /// </summary>
    public static async Task DropLeftoversAsync(Action<string> log)
    {
        string names = await Docker($"MYSQL_PWD=\"$MYSQL_ROOT_PASSWORD\" exec mysql -uroot -N -B -e \"SHOW DATABASES LIKE 'mxotest\\_{Label}\\_%';\"");
        foreach (string name in names.Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            if (!System.Text.RegularExpressions.Regex.IsMatch(name, $"^mxotest_{Label}_[0-9a-f]{{10}}$")) continue;
            await Docker("MYSQL_PWD=\"$MYSQL_ROOT_PASSWORD\" exec mysql -uroot -e \"DROP DATABASE IF EXISTS \\`$1\\`;\"", name);
            log("dropped leftover " + name);
        }
    }

    private static async Task<string> Docker(string script, string arg = "mxotest_web")
    {
        System.Diagnostics.ProcessStartInfo start = new("docker") { RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false };
        foreach (string a in new[] { "exec", "-i", "mxo-hd-mysql", "sh", "-c", script, "sh", arg }) start.ArgumentList.Add(a);
        using System.Diagnostics.Process p = System.Diagnostics.Process.Start(start)!;
        string output = await p.StandardOutput.ReadToEndAsync();
        string error = await p.StandardError.ReadToEndAsync();
        await p.WaitForExitAsync();
        if (p.ExitCode != 0) throw new InvalidOperationException("docker exec failed: " + error);
        return output;
    }

    public void Dispose()
    {
        Server.Dispose();
        Database.Dispose();
    }
}
