using System.Diagnostics;
using System.Globalization;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text;

namespace HeadlessClient;

/// <summary>
/// A database for one run, in the mxo-hd-mysql container, made from SQL/reality_hd.sql. Same rules as
/// scripts/throwaway-db.sh. Everything goes through `docker exec`, and passwords stay in the container's environment.
/// </summary>
public sealed class ThrowawayDatabase : IDisposable
{
    public const string Prefix = "mxotest_";
    private const string Container = "mxo-hd-mysql";

    public string Name { get; }

    private ThrowawayDatabase(string name)
    {
        Name = name;
    }

    public static async Task<ThrowawayDatabase> CreateAsync(string repositoryRoot, string label)
    {
        string name = Prefix + label + "_" + Guid.NewGuid().ToString("N")[..10];
        ThrowawayDatabase database = new(name);
        try
        {
        await RunInContainerAsync(
            "MYSQL_PWD=\"$MYSQL_ROOT_PASSWORD\" exec mysql -uroot -e \"CREATE DATABASE \\`$1\\` CHARACTER SET latin1; " +
            "GRANT ALL PRIVILEGES ON \\`mxotest\\\\_%\\`.* TO \\`$MYSQL_USER\\`@\\`%\\`;\"", name, null);
        string schema = await File.ReadAllTextAsync(Path.Combine(repositoryRoot, "SQL", "reality_hd.sql"));
        await RunInContainerAsync("MYSQL_PWD=\"$MYSQL_ROOT_PASSWORD\" exec mysql -uroot \"$1\"", name, schema);
        return database;
        }
        catch (Exception original)
        {
            try { database.Dispose(); }
            catch (Exception cleanup) { throw new AggregateException("Disposable schema setup and cleanup failed.", original, cleanup); }
            throw;
        }
    }

    /// <summary>Runs SQL as the app user, in this database. Returns tab-separated rows without a header.</summary>
    public Task<string> ExecuteAsync(string sql)
    {
        return RunInContainerAsync("MYSQL_PWD=\"$MYSQL_PASSWORD\" exec mysql -u\"$MYSQL_USER\" -N -B \"$1\"", Name, sql);
    }

    /// <summary>Fixed failure DDL only inside this harness-owned mxotest database; never changes server security settings.</summary>
    public Task<string> InstallMissionRollbackTriggerAsync(bool completing, bool accepting = false)
    {
        string condition=accepting?"OLD.payload IS NULL AND NEW.payload IS NOT NULL":completing?"NEW.payload IS NULL AND OLD.payload IS NOT NULL":
            "NEW.payload IS NOT NULL AND JSON_CONTAINS(JSON_EXTRACT(NEW.payload,'$.Done'),'1') AND NOT JSON_CONTAINS(JSON_EXTRACT(OLD.payload,'$.Done'),'1')";
        string sql="DELIMITER $$\nCREATE TRIGGER mission_test_rollback BEFORE UPDATE ON char_active_missions FOR EACH ROW BEGIN IF "+condition+
            " THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='M1 deliberate precommit rollback'; END IF; END$$\nDELIMITER ;\n";
        return RunInContainerAsync("MYSQL_PWD=\"$MYSQL_ROOT_PASSWORD\" exec mysql -uroot \"$1\"",Name,sql);
    }
    /// <summary>Reject only the first newly recorded generated departure in this owned schema.</summary>
    public Task<string> InstallMissionDepartureRollbackTriggerAsync()
    {
        if(!Name.StartsWith(Prefix,StringComparison.Ordinal))throw new InvalidOperationException("Departure fault requires owned mxotest schema");
        const string sql="DELIMITER $$\nCREATE TRIGGER mission_test_rollback BEFORE UPDATE ON char_active_missions FOR EACH ROW BEGIN IF NEW.payload IS NOT NULL AND JSON_EXTRACT(NEW.payload,'$.DepartedSite') IS NOT NULL AND (OLD.payload IS NULL OR JSON_EXTRACT(OLD.payload,'$.DepartedSite') IS NULL) THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='M1 deliberate departure rollback'; END IF; END$$\nDELIMITER ;\n";
        return RunInContainerAsync("MYSQL_PWD=\"$MYSQL_ROOT_PASSWORD\" exec mysql -uroot \"$1\"",Name,sql);
    }
    /// <summary>Fixed failure point only in this harness-owned database, never a production setting.</summary>
    public Task<string> InstallAbilityRollbackTriggerAsync() =>
        RunInContainerAsync("MYSQL_PWD=\"$MYSQL_ROOT_PASSWORD\" exec mysql -uroot \"$1\"",Name,
            "DELIMITER $$\nCREATE TRIGGER ability_test_rollback BEFORE UPDATE ON char_abilities FOR EACH ROW BEGIN IF NEW.slot=502 AND NEW.is_loaded=1 THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='deliberate ability rollback'; END IF; END$$\nDELIMITER ;\n");
    public Task<string> RemoveAbilityRollbackTriggerAsync() =>
        RunInContainerAsync("MYSQL_PWD=\"$MYSQL_ROOT_PASSWORD\" exec mysql -uroot \"$1\"",Name,"DROP TRIGGER ability_test_rollback");

    public Task<string> RemoveMissionRollbackTriggerAsync() =>
        RunInContainerAsync("MYSQL_PWD=\"$MYSQL_ROOT_PASSWORD\" exec mysql -uroot \"$1\"",Name,"DROP TRIGGER mission_test_rollback");

    // Fixed receipt failure points only in this harness-owned disposable database.
    public Task<string> InstallVendorBuybackFailureAsync(uint character,bool buying) => RunInContainerAsync(
        "MYSQL_PWD=\"$MYSQL_ROOT_PASSWORD\" exec mysql -uroot \"$1\"",Name,
        "DELIMITER $$\nCREATE TRIGGER vendor_buyback_test_"+(buying?"consume BEFORE DELETE":"sale BEFORE INSERT")+
        " ON vendor_last_sale FOR EACH ROW BEGIN IF "+(buying?"OLD":"NEW")+".char_id="+character+
        " THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Vendor deliberate late receipt failure'; END IF; END$$\nDELIMITER ;\n");
    public Task<string> RemoveVendorBuybackFailureAsync(bool buying) => RunInContainerAsync(
        "MYSQL_PWD=\"$MYSQL_ROOT_PASSWORD\" exec mysql -uroot \"$1\"",Name,"DROP TRIGGER IF EXISTS vendor_buyback_test_"+(buying?"consume":"sale"));

    //Fixed late-mutation failure only in this harness-owned database; never changes server settings.
    public Task<string> InstallTrainingChargeFailureAsync(uint character) => RunInContainerAsync(
        "MYSQL_PWD=\"$MYSQL_ROOT_PASSWORD\" exec mysql -uroot \"$1\"",Name,
        $"DELIMITER $$\nCREATE TRIGGER training_test_charge_failure BEFORE UPDATE ON characters FOR EACH ROW BEGIN IF OLD.charId={character} AND NEW.cash<OLD.cash THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Training deliberate late charge failure'; END IF; END$$\nDELIMITER ;\n");
    public Task<string> RemoveTrainingChargeFailureAsync() => RunInContainerAsync(
        "MYSQL_PWD=\"$MYSQL_ROOT_PASSWORD\" exec mysql -uroot \"$1\"",Name,"DROP TRIGGER IF EXISTS training_test_charge_failure");
    public Task<string> InstallPrisonMoveFailureAsync(uint character) => RunInContainerAsync(
        "MYSQL_PWD=\"$MYSQL_ROOT_PASSWORD\" exec mysql -uroot \"$1\"",Name,
        "DELIMITER $$\nCREATE TRIGGER prison_move_rollback BEFORE UPDATE ON inventory FOR EACH ROW BEGIN IF NEW.charId="+character+
        " AND NEW.slot=106 THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Prison deliberate precommit rollback'; END IF; END$$\nDELIMITER ;\n");
    public Task<string> RemovePrisonMoveFailureAsync() => RunInContainerAsync(
        "MYSQL_PWD=\"$MYSQL_ROOT_PASSWORD\" exec mysql -uroot \"$1\"",Name,"DROP TRIGGER prison_move_rollback");

    public Task<string> InstallLuggableTransferFailuresAsync(uint character)
    {
        if (character <= 2) throw new ArgumentException("Luggable faults require an owned fixture character.");
        return RunInContainerAsync("MYSQL_PWD=\"$MYSQL_ROOT_PASSWORD\" exec mysql -uroot \"$1\"", Name, $"""
            CREATE TABLE IF NOT EXISTS world_luggables (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, goid SMALLINT UNSIGNED NOT NULL,
                district SMALLINT UNSIGNED NOT NULL, x DOUBLE NOT NULL, y DOUBLE NOT NULL, z DOUBLE NOT NULL
            ) ENGINE=InnoDB;
            ALTER TABLE world_luggables ADD CONSTRAINT qa_luggable_drop CHECK (goid<>596);
            DELIMITER $$
            CREATE TRIGGER qa_luggable_take BEFORE DELETE ON world_luggables FOR EACH ROW
            BEGIN
                IF OLD.goid=47276 AND EXISTS (
                    SELECT 1 FROM inventory WHERE charId={character} AND slot=1 AND goid=47276
                ) THEN
                    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='QA late luggable pickup refusal';
                END IF;
            END$$
            DELIMITER ;
            """);
    }

    /// <summary>Fixed late ability-insert failure inside this owned mxotest database; no table rebuild or mode change.</summary>
    public Task<string> InstallAcquisitionRollbackTriggerAsync(uint character,int descriptor)
    {
        if(character==0||character==2)throw new ArgumentException("Acquisition rollback requires the owned fixture character.");
        string sql="DELIMITER $$\nCREATE TRIGGER ability_acquisition_test_rollback BEFORE INSERT ON char_abilities FOR EACH ROW BEGIN IF NEW.char_id="+character+
            " AND NEW.ability_id="+descriptor+" THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Acquisition deliberate late archive rollback'; END IF; END$$\nDELIMITER ;\n";
        return RunInContainerAsync("MYSQL_PWD=\"$MYSQL_ROOT_PASSWORD\" exec mysql -uroot \"$1\"",Name,sql);
    }
    public Task<string> RemoveAcquisitionRollbackTriggerAsync() =>
        RunInContainerAsync("MYSQL_PWD=\"$MYSQL_ROOT_PASSWORD\" exec mysql -uroot \"$1\"",Name,"DROP TRIGGER IF EXISTS ability_acquisition_test_rollback");
    //Fixed late second-write failure only inside this harness-owned database; no settings/schema migration.
    public Task<string> InstallAttributeFailureAsync(uint character) => RunInContainerAsync(
        "MYSQL_PWD=\"$MYSQL_ROOT_PASSWORD\" exec mysql -uroot \"$1\"",Name,
        $"DELIMITER $$\nCREATE TRIGGER attribute_test_second_write BEFORE UPDATE ON char_abilities FOR EACH ROW BEGIN IF OLD.char_id={character} AND OLD.slot=601 AND NEW.level<>OLD.level THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Attribute deliberate second-write failure'; END IF; END$$\nDELIMITER ;\n");
    public Task<string> RemoveAttributeFailureAsync() => RunInContainerAsync(
        "MYSQL_PWD=\"$MYSQL_ROOT_PASSWORD\" exec mysql -uroot \"$1\"",Name,"DROP TRIGGER IF EXISTS attribute_test_second_write");

    public Task<string> InstallCreationFailureAsync(uint character) => RunInContainerAsync(
        "MYSQL_PWD=\"$MYSQL_ROOT_PASSWORD\" exec mysql -uroot \"$1\"",Name,
        $"DELIMITER $$\nCREATE TRIGGER creation_test_late_write BEFORE INSERT ON char_abilities FOR EACH ROW BEGIN IF NEW.char_id={character} AND NEW.slot=604 THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Creation deliberate final attribute failure'; END IF; END$$\nDELIMITER ;\n");
    public Task<string> RemoveCreationFailureAsync() => RunInContainerAsync(
        "MYSQL_PWD=\"$MYSQL_ROOT_PASSWORD\" exec mysql -uroot \"$1\"",Name,"DROP TRIGGER IF EXISTS creation_test_late_write");

    /// <summary>
    /// One value. A single plain SELECT goes through this database's long-lived mysql session (MysqlPollSession):
    /// sweep waits poll the mission checkpoint this way many times a second, and a docker exec per poll cost a process
    /// start each time. Anything else, or a session failure, runs as its own docker exec as before.
    /// </summary>
    public async Task<string> ScalarAsync(string sql)
    {
        if (MysqlPollSession.Pollable(sql))
        {
            string? polled = await Poll.TryQueryAsync(sql);
            if (polled != null) return polled.Trim();
        }
        return (await ExecuteAsync(sql)).Trim();
    }

    private MysqlPollSession? poll;
    private readonly object pollLock = new();
    private MysqlPollSession Poll { get { lock (pollLock) return poll ??= new MysqlPollSession(Container, Name); } }

    public async Task<long> LongAsync(string sql) => long.Parse(await ScalarAsync(sql), CultureInfo.InvariantCulture);

    private static async Task<string> RunInContainerAsync(string script, string name, string? input)
    {
        if (!name.StartsWith(Prefix, StringComparison.Ordinal) || name.Any(c => !char.IsAsciiLetterOrDigit(c) && c != '_'))
        {
            throw new ArgumentException("Refusing database name " + name);
        }

        ProcessStartInfo start = new("docker")
        {
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
        };
        foreach (string argument in new[] { "exec", "-i", Container, "sh", "-c", script, "sh", name })
        {
            start.ArgumentList.Add(argument);
        }

        using Process process = Process.Start(start) ?? throw new InvalidOperationException("Couldn't start docker");
        Task<string> output = process.StandardOutput.ReadToEndAsync();
        Task<string> error = process.StandardError.ReadToEndAsync();
        if (input != null)
        {
            await process.StandardInput.WriteAsync(input);
        }
        process.StandardInput.Close();
        await process.WaitForExitAsync();
        if (process.ExitCode != 0)
        {
            throw new InvalidOperationException($"mysql failed for {name}: {await error}");
        }
        return await output;
    }

    public void Dispose()
    {
        lock (pollLock) { poll?.Dispose(); poll = null; }
        RunInContainerAsync("MYSQL_PWD=\"$MYSQL_ROOT_PASSWORD\" exec mysql -uroot -e \"DROP DATABASE IF EXISTS \\`$1\\`;\"", Name, null)
            .GetAwaiter().GetResult();
    }

    /// <summary>Drops databases left by runs that were killed.</summary>
    public static async Task DropLeftoversAsync()
    {
        const string list = "MYSQL_PWD=\"$MYSQL_ROOT_PASSWORD\" exec mysql -uroot -N -B -e \"SHOW DATABASES LIKE 'mxotest\\\\_run\\\\_%';\"";
        string names = await RunInContainerAsync(list, Prefix + "list", null);
        foreach (string name in names.Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            new ThrowawayDatabase(name).Dispose();
        }
    }

    public static async Task DropInterruptedSweepAsync()
    {
        const string list = "MYSQL_PWD=\"$MYSQL_ROOT_PASSWORD\" exec mysql -uroot -N -B -e \"SHOW DATABASES LIKE 'mxotest\\\\_sweep\\\\_%';\"";
        string names=await RunInContainerAsync(list,Prefix+"list",null);
        foreach(string name in names.Split('\n',StringSplitOptions.RemoveEmptyEntries|StringSplitOptions.TrimEntries))
        {
            if(!name.StartsWith(Prefix+"sweep_",StringComparison.Ordinal))throw new InvalidDataException("Unexpected sweep database");
            new ThrowawayDatabase(name).Dispose();
        }
    }
}

/// <summary>A server process with its own ports, working directory and database.</summary>
public sealed class ServerInstance : IDisposable
{
    private const string Host = "127.0.0.1";
    private static readonly TimeSpan StartupTimeout = TimeSpan.FromSeconds(120);
    private readonly Process process;
    private readonly ServerPortLeases ports;
    private readonly StringBuilder output = new();
    private readonly TaskCompletionSource running = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private volatile string? consoleBindFailure;

    public ServerAddress Address { get; }
    public string WorkingDirectory { get; }
    public string SourceAssemblySha256 { get; }
    public string DatabaseName => process.StartInfo.Environment["MXO_DB_NAME"]!;
    // Address remains the allocated harness endpoint. Native fixed-port overrides are observed separately.
    public ServerAddress ConfiguredAddress => new(process.StartInfo.Environment["MXO_BIND_ADDRESS"] ?? Host,
        int.Parse(process.StartInfo.Environment["MXO_AUTH_PORT"]!,CultureInfo.InvariantCulture),
        int.Parse(process.StartInfo.Environment["MXO_MARGIN_PORT"]!,CultureInfo.InvariantCulture),
        int.Parse(process.StartInfo.Environment["MXO_WORLD_PORT"]!,CultureInfo.InvariantCulture));

    private ServerInstance(Process process, ServerAddress address, string workingDirectory, ServerPortLeases ports)
    {
        this.process = process;
        this.ports = ports;
        Address = address;
        WorkingDirectory = workingDirectory;
        SourceAssemblySha256 = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(File.ReadAllBytes(SourceAssembly)));
    }

    public static async Task<ServerInstance> StartAsync(string repositoryRoot, string databaseName,
        IReadOnlyDictionary<string, string>? extraEnvironment = null, string? missionFixture = null,
        string? testMobFixture = null, byte[]? testCharacterUi = null)
    {
        string serverDll = Path.GetFullPath(Environment.GetEnvironmentVariable("MXO_HEADLESS_SERVER_DLL") ?? FindServerDll(repositoryRoot));
        if(!File.Exists(serverDll)||!File.Exists(Path.ChangeExtension(serverDll,"runtimeconfig.json")))
            throw new FileNotFoundException("Headless server build is unavailable",serverDll);
        string workingDirectory = Path.Combine(Path.GetTempPath(), "mxo-headless", Guid.NewGuid().ToString("N")[..12]);
        Directory.CreateDirectory(workingDirectory);
        EngageFoesFixture.PrepareInitialNpcs(Path.GetDirectoryName(serverDll)!,workingDirectory,databaseName,extraEnvironment);
        if (testMobFixture != null)
        {
            if (!databaseName.StartsWith(ThrowawayDatabase.Prefix, StringComparison.Ordinal) ||
                extraEnvironment == null || !extraEnvironment.TryGetValue("MXO_MOBS", out string? mobMode) || mobMode != "test")
                throw new InvalidOperationException("A test mob fixture requires a disposable test-mode server.");
            string data = Path.Combine(workingDirectory, "data");
            Directory.CreateDirectory(data);
            File.Copy(testMobFixture, Path.Combine(data, "mob_just_some_and_winter.csv"));
        }
        if (testCharacterUi != null)
        {
            if (!databaseName.StartsWith(ThrowawayDatabase.Prefix, StringComparison.Ordinal) ||
                testCharacterUi.Length is <= 0 or > hds.QaCharacterUi.MaxLength)
                throw new InvalidOperationException("Character UI seeding requires an owned disposable server and a stock-sized profile.");
            using var ui = new FileStream(Path.Combine(workingDirectory, hds.QaCharacterUi.WorkingFile), FileMode.CreateNew);
            ui.Write(testCharacterUi);
        }
        if (missionFixture != null)
        {
            // A fixture replaces only this disposable server's mission catalog. Production data stays untouched.
            string missions = Path.Combine(workingDirectory, "data", "missions");
            Directory.CreateDirectory(missions);
            string fixtureSource=Path.IsPathRooted(missionFixture)?missionFixture:Path.Combine(repositoryRoot,"tools","HeadlessClient","Fixtures",missionFixture);
            File.Copy(fixtureSource,Path.Combine(missions,Path.GetFileName(missionFixture)));
        }

        if (extraEnvironment != null && extraEnvironment.TryGetValue("HEADLESS_HARDLINE_UPLOAD_REQUIRED",out string upload))
        {
            // Only an isolated ordinary file in this new GUID directory, never the source/output config.
            string target=Path.GetFullPath(Path.Combine(workingDirectory,"WorldConfig.xml"));
            if(!target.StartsWith(Path.GetFullPath(workingDirectory)+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase) || File.Exists(target))
                throw new InvalidOperationException("Unsafe fixture config target");
            // A NativeQa snapshot root holds only the server's bin, which carries the same linked WorldConfig.xml.dist.
            string source=Path.Combine(repositoryRoot,"WorldConfig.xml.dist");
            if(!File.Exists(source))source=Path.Combine(Path.GetDirectoryName(serverDll)!,"WorldConfig.xml.dist");
            File.Copy(source,target);
            var xml=new System.Xml.XmlDocument();xml.Load(target);
            var node=xml.SelectSingleNode("//HardlineUploadRequired");
            if(node==null){node=xml.CreateElement("HardlineUploadRequired");xml.DocumentElement!.AppendChild(node);}
            node.InnerText=upload=="1"?"true":"false";xml.Save(target);
        }

        var attempted = new HashSet<int>();
        try
        {
            return await StartAttemptAsync(serverDll, databaseName, workingDirectory, extraEnvironment, attempted);
        }
        catch (ServerStartException error) when (error.BindFailed)
        {
            Console.WriteLine($"[HEADLESS] Bind failed for {databaseName}; retrying startup once: {error.BindDiagnostic}");
            return await StartAttemptAsync(serverDll, databaseName, workingDirectory, extraEnvironment, attempted);
        }
    }

    private static async Task<ServerInstance> StartAttemptAsync(string serverDll, string databaseName, string workingDirectory,
        IReadOnlyDictionary<string, string>? extraEnvironment, HashSet<int> attempted)
    {
        var ports = new ServerPortLeases();
        ServerInstance? server = null;
        try
        {
            server = CreateAttempt(serverDll, databaseName, workingDirectory, extraEnvironment, attempted, ports);
            await server.WaitForStartAsync();
            return server;
        }
        catch (Exception error)
        {
            if (server == null)
            {
                ports.Dispose();
                throw;
            }

            server.Dispose();
            string output = server.FullOutput();
            string? diagnostic = BindDiagnosticFrom(output);
            throw new ServerStartException($"Server didn't start ({error.Message}). Output:\n{server.OutputTail(20)}",
                error, diagnostic);
        }
    }

    private static ServerInstance CreateAttempt(string serverDll, string databaseName, string workingDirectory,
        IReadOnlyDictionary<string, string>? extraEnvironment, HashSet<int> attempted, ServerPortLeases ports)
    {
        ServerAddress address = new(Host, ports.Take(SocketType.Stream, attempted), ports.Take(SocketType.Stream, attempted),
            ports.Take(SocketType.Dgram, attempted));
        ProcessStartInfo start = new("dotnet")
        {
            WorkingDirectory = workingDirectory,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            RedirectStandardInput = true,
            UseShellExecute = false,
        };
        start.ArgumentList.Add(serverDll);
        start.Environment["MXO_BIND_ADDRESS"] = Host;
        start.Environment["MXO_AUTH_PORT"] = address.AuthPort.ToString();
        start.Environment["MXO_MARGIN_PORT"] = address.MarginPort.ToString();
        start.Environment["MXO_WORLD_PORT"] = address.WorldPort.ToString();
        start.Environment["MXO_CONSOLE_PORT"] = ports.Take(SocketType.Stream, attempted).ToString(CultureInfo.InvariantCulture);
        start.Environment["MXO_DB_NAME"] = databaseName;
        start.Environment["MXO_DEV_ANY_PASSWORD"] = "1";
        start.Environment["MXO_DEV_COMMANDS"] = "1";
        start.Environment["MXO_DEBUG_LOG"] = "1";
        // NPC health regeneration would move the exact health many scenarios assert; scenarios that test it opt in.
        start.Environment["MXO_NPC_REGEN"] = "0";
        if (extraEnvironment != null)
        {
            foreach ((string key, string value) in extraEnvironment)
            {
                if(key!="HEADLESS_HARDLINE_UPLOAD_REQUIRED" && key!=EngageFoesFixture.InitialNpcsEnvironment)start.Environment[key] = value;
            }
        }

        start.Environment.Remove(EngageFoesFixture.InitialNpcsEnvironment);
        Process process = new() { StartInfo = start, EnableRaisingEvents = true };
        ServerInstance server = new(process, address, workingDirectory, ports);
        process.Exited += (_, _) => server.running.TrySetException(new IOException("Server exited during startup."));
        process.OutputDataReceived += (_, line) => server.Capture(line.Data);
        process.ErrorDataReceived += (_, line) => server.Capture(line.Data);
        return server;
    }

    private async Task WaitForStartAsync()
    {
        process.Start();
        process.BeginOutputReadLine();
        process.BeginErrorReadLine();
        using var deadline = new CancellationTokenSource(StartupTimeout);
        await running.Task.WaitAsync(deadline.Token);

        // Auth and Margin bind synchronously, but the world listener can still be scheduled
        // after the startup banner. Wait for the UDP endpoint without binding a probe to it.
        var configured = ConfiguredAddress;
        var world = new IPEndPoint(hds.NetworkBind.Parse(configured.Host), configured.WorldPort);
        var listeners = IPGlobalProperties.GetIPGlobalProperties();
        await Task.Delay(100, deadline.Token); // Let a fatal bind following the banner reach the parent.
        while (true)
        {
            if (process.HasExited) throw new IOException("Server exited during startup.");
            if (consoleBindFailure is { } failure) throw new IOException(failure);
            if (listeners.GetActiveUdpListeners().Contains(world)) return;
            await Task.Delay(25, deadline.Token);
        }
    }

    private sealed class ServerStartException(string message, Exception inner, string? bindDiagnostic)
        : InvalidOperationException(message, inner)
    {
        public string? BindDiagnostic => bindDiagnostic;
        public bool BindFailed => bindDiagnostic != null;
    }

    private static string? BindDiagnosticFrom(string output)
    {
        var lines = output.Split('\n');
        string? addressInUse = lines.FirstOrDefault(line => line.Contains("SocketException (10048)", StringComparison.Ordinal) ||
            line.Contains("SocketException (98)", StringComparison.Ordinal) ||
            line.Contains("SocketException (48)", StringComparison.Ordinal));
        if (addressInUse != null) return addressInUse.Trim();
        if (output.Contains("System.Net.Sockets.Socket.Bind(", StringComparison.Ordinal) ||
            output.Contains("System.Net.Sockets.Socket.DoBind(", StringComparison.Ordinal))
            return lines.FirstOrDefault(line => line.Contains("SocketException (", StringComparison.Ordinal))?.Trim();
        return lines.FirstOrDefault(IsConsoleBindFailure)?.Trim();
    }

    private static bool IsConsoleBindFailure(string line) =>
        line.Contains("[Console] Failed to start listener on port", StringComparison.Ordinal) &&
        (line.Contains("Address already in use", StringComparison.OrdinalIgnoreCase) ||
         line.Contains("Only one usage of each socket address", StringComparison.OrdinalIgnoreCase));

    private void Capture(string? line)
    {
        if (line == null)
        {
            return;
        }
        lock (output)
        {
            output.AppendLine(line);
        }
        if (IsConsoleBindFailure(line)) consoleBindFailure = line;
        if (line.Contains("Im'running"))
        {
            running.TrySetResult();
        }
        else if (line.Contains("Unhandled exception") || line.Contains("Health checks not passed"))
        {
            running.TrySetException(new InvalidOperationException(line));
        }
    }

    public string SourceAssembly => process.StartInfo.ArgumentList[0];
    public int ProcessId => process.Id; // Read-only metrics for this harness-owned process.
    public bool HasExited => process.HasExited;
    public int? ExitCode => process.HasExited ? process.ExitCode : null;

    /// <summary>Types one operator console line on the server's standard input (redirected and kept open for this).</summary>
    public void SendConsoleCommand(string line)
    {
        process.StandardInput.WriteLine(line);
        process.StandardInput.Flush();
    }

    /// <summary>
    /// The operator's graceful stop: console 'shutdown 0', then wait for the process to save everyone and exit by
    /// itself. Returns false if it was still running at the timeout (the caller's Dispose then kills it).
    /// </summary>
    public async Task<bool> ShutdownGracefullyAsync(TimeSpan timeout)
    {
        SendConsoleCommand("shutdown 0");
        using var deadline = new CancellationTokenSource(timeout);
        try
        {
            await process.WaitForExitAsync(deadline.Token);
            return true;
        }
        catch (OperationCanceledException)
        {
            return false;
        }
    }

    public string OutputTail(int lines)
    {
        lock (output)
        {
            string[] all = output.ToString().Split('\n');
            return string.Join('\n', all.Skip(Math.Max(0, all.Length - lines)));
        }
    }

    /// <summary>Every line of the server's output holding this text; the server's own account of what it did.</summary>
    public List<string> OutputLines(string text)
    {
        lock (output)
        {
            return output.ToString().Split('\n').Where(l => l.Contains(text)).ToList();
        }
    }

    public string FullOutput()
    {
        lock (output)
        {
            return output.ToString();
        }
    }

    /// <summary>The server's debug log so far (MXO_DEBUG_LOG), for asserting what the handlers decided.</summary>
    public string DebugLog()
    {
        string path = Path.Combine(WorkingDirectory, "DebugLog.txt");
        if (!File.Exists(path))
        {
            return "";
        }
        using FileStream stream = new(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        using StreamReader reader = new(stream);
        return reader.ReadToEnd();
    }

    /// <summary>
    /// Runs the server with the usual disposable-server environment plus <paramref name="extraEnvironment"/> and waits
    /// for it to exit on its own: for startup refusals (production guards). Returns null as the exit code, after
    /// killing it, if it is still running at <paramref name="timeout"/> (it got past the guard). Output is complete.
    /// </summary>
    public static async Task<(int? ExitCode, string Output)> RunUntilExitAsync(string repositoryRoot, string databaseName,
        IReadOnlyDictionary<string, string> extraEnvironment, TimeSpan timeout)
    {
        string serverDll = Path.GetFullPath(Environment.GetEnvironmentVariable("MXO_HEADLESS_SERVER_DLL") ?? FindServerDll(repositoryRoot));
        string workingDirectory = Path.Combine(Path.GetTempPath(), "mxo-headless", Guid.NewGuid().ToString("N")[..12]);
        Directory.CreateDirectory(workingDirectory);
        var attempted = new HashSet<int>();
        using var ports = new ServerPortLeases();
        ProcessStartInfo start = new("dotnet")
        {
            WorkingDirectory = workingDirectory,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            RedirectStandardInput = true,
            UseShellExecute = false,
        };
        start.ArgumentList.Add(serverDll);
        start.Environment["MXO_BIND_ADDRESS"] = Host;
        start.Environment["MXO_AUTH_PORT"] = ports.Take(SocketType.Stream, attempted).ToString(CultureInfo.InvariantCulture);
        start.Environment["MXO_MARGIN_PORT"] = ports.Take(SocketType.Stream, attempted).ToString(CultureInfo.InvariantCulture);
        start.Environment["MXO_WORLD_PORT"] = ports.Take(SocketType.Dgram, attempted).ToString(CultureInfo.InvariantCulture);
        start.Environment["MXO_CONSOLE_PORT"] = ports.Take(SocketType.Stream, attempted).ToString(CultureInfo.InvariantCulture);
        start.Environment["MXO_DB_NAME"] = databaseName;
        foreach ((string key, string value) in extraEnvironment) start.Environment[key] = value;
        var output = new System.Text.StringBuilder();
        using Process process = new() { StartInfo = start };
        process.OutputDataReceived += (_, line) => { if (line.Data != null) lock (output) output.AppendLine(line.Data); };
        process.ErrorDataReceived += (_, line) => { if (line.Data != null) lock (output) output.AppendLine(line.Data); };
        try
        {
            process.Start();
            process.StandardInput.Close();
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
            using var deadline = new CancellationTokenSource(timeout);
            try
            {
                await process.WaitForExitAsync(deadline.Token);
                process.WaitForExit(); // drains the redirected output
                lock (output) return (process.ExitCode, output.ToString());
            }
            catch (OperationCanceledException)
            {
                try { process.Kill(entireProcessTree: true); } catch (InvalidOperationException) { }
                process.WaitForExit();
                lock (output) return (null, output.ToString());
            }
        }
        finally
        {
            try { Directory.Delete(workingDirectory, recursive: true); } catch (IOException) { } catch (UnauthorizedAccessException) { }
        }
    }

    private static string FindServerDll(string repositoryRoot)
    {
        string binRoot = Path.Combine(repositoryRoot, "hds", "bin");
        string? newest = Directory.Exists(binRoot)
            ? Directory.EnumerateFiles(binRoot, "hds.dll", SearchOption.AllDirectories)
                .Where(path => File.Exists(Path.ChangeExtension(path, "runtimeconfig.json")))
                .OrderByDescending(File.GetLastWriteTimeUtc)
                .FirstOrDefault()
            : null;
        return newest ?? throw new FileNotFoundException("Build the server first: no hds.dll under " + binRoot);
    }

    public void Dispose()
    {
        try
        {
            if (!process.HasExited)
            {
                process.Kill(entireProcessTree: true);
                if (!process.WaitForExit(5000)) throw new TimeoutException("Disposable server did not exit.");
            }
            // Drain redirected streams before releasing port claims or classifying startup failures.
            process.WaitForExit();
        }
        catch (InvalidOperationException)
        {
        }
        finally
        {
            process.Dispose();
            ports.Dispose();
        }
    }
}
