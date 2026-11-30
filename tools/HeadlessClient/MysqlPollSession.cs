using System.Diagnostics;
using System.Text.RegularExpressions;
using System.Threading.Channels;

namespace HeadlessClient;

/// <summary>
/// One long-lived `docker exec -i mysql -N -B --force` per disposable database, for single plain SELECTs. Each query is
/// followed by a SELECT of a unique marker on stdout and a deliberately failing SELECT whose error names a unique marker
/// on stderr, so each stream is read up to its own marker and errors stay with their query. Output is the same mysql
/// client's batch output as a one-shot docker exec. Only statements with no session effect are sent here (Pollable), so
/// sharing one session can't change what they return.
/// </summary>
public sealed class MysqlPollSession : IDisposable
{
    private static readonly Regex Session = new(@"@|\bLAST_INSERT_ID\b|\bFOUND_ROWS\b|\bROW_COUNT\b|\bCONNECTION_ID\b|\bGET_LOCK\b|\bRELEASE_LOCK\b|\bSLEEP\b|\bINTO\b|\bFOR\s+UPDATE\b|\bLOCK\s+IN\b|\bDELIMITER\b",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    /// <summary>One SELECT, no other statement, nothing session-scoped, no comment that could swallow the markers.</summary>
    public static bool Pollable(string sql)
    {
        string s = sql.Trim();
        if (s.EndsWith(';')) s = s[..^1].TrimEnd();
        return s.StartsWith("SELECT ", StringComparison.OrdinalIgnoreCase) && !s.Contains(';') && !s.Contains('\n') &&
               !s.Contains("--") && !s.Contains('#') && !s.Contains("/*") && !Session.IsMatch(s);
    }

    private readonly string container, database;
    private readonly SemaphoreSlim gate = new(1, 1);
    private Process? process;
    private Channel<string>? stdout, stderr;
    private bool disposed;

    public MysqlPollSession(string container, string database)
    {
        this.container = container;
        this.database = database;
    }

    /// <summary>
    /// The query's tab-separated rows, or null when the session could not answer (it is then closed and a later query
    /// starts a new one); the caller falls back to a one-shot docker exec. An SQL error throws as a one-shot would.
    /// </summary>
    public async Task<string?> TryQueryAsync(string sql, TimeSpan? timeout = null)
    {
        if (!Pollable(sql)) throw new ArgumentException("Not a pollable single SELECT", nameof(sql));
        await gate.WaitAsync();
        try
        {
            if (disposed) return null;
            if (process == null || process.HasExited) Start();
            string marker = "mxo_poll_" + Guid.NewGuid().ToString("N");
            string statement = sql.Trim().TrimEnd(';');
            using var deadline = new CancellationTokenSource(timeout ?? TimeSpan.FromSeconds(30));
            try
            {
                await process!.StandardInput.WriteAsync(statement + ";\nSELECT '" + marker + "';\nSELECT 1 FROM `" + marker + "`;\n");
                await process.StandardInput.FlushAsync();
                var rows = new List<string>();
                while (true)
                {
                    string line = await stdout!.Reader.ReadAsync(deadline.Token);
                    if (line == marker) break;
                    rows.Add(line);
                }
                var errors = new List<string>();
                while (true)
                {
                    string line = await stderr!.Reader.ReadAsync(deadline.Token);
                    if (line.Contains(marker, StringComparison.Ordinal)) break;
                    if (!line.StartsWith("mysql: [Warning]", StringComparison.Ordinal)) errors.Add(line);
                }
                if (errors.Count > 0)
                    throw new InvalidOperationException($"mysql failed for {database}: {string.Join("\n", errors)}");
                return rows.Count == 0 ? "" : string.Join("\n", rows) + "\n";
            }
            catch (Exception error) when (error is OperationCanceledException || error is ChannelClosedException || error is IOException)
            {
                Stop();
                return null;
            }
        }
        finally
        {
            gate.Release();
        }
    }

    private void Start()
    {
        Stop();
        var start = new ProcessStartInfo("docker")
        {
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false,
        };
        foreach (string argument in new[] { "exec", "-i", container, "sh", "-c",
                     "MYSQL_PWD=\"$MYSQL_PASSWORD\" exec mysql -u\"$MYSQL_USER\" -N -B --force \"$1\"", "sh", database })
            start.ArgumentList.Add(argument);
        process = Process.Start(start) ?? throw new InvalidOperationException("Couldn't start docker");
        stdout = Pump(process.StandardOutput);
        stderr = Pump(process.StandardError);
    }

    private static Channel<string> Pump(StreamReader reader)
    {
        var channel = Channel.CreateUnbounded<string>(new UnboundedChannelOptions { SingleReader = true, SingleWriter = true });
        var thread = new Thread(() =>
        {
            try { for (string? line; (line = reader.ReadLine()) != null;) channel.Writer.TryWrite(line); }
            catch (Exception) { }
            finally { channel.Writer.TryComplete(); }
        }) { IsBackground = true, Name = "mysql poll pump" };
        thread.Start();
        return channel;
    }

    private void Stop()
    {
        var old = process;
        process = null;
        if (old == null) return;
        try { old.StandardInput.Close(); } catch (Exception) { }
        try { if (!old.WaitForExit(2000)) old.Kill(true); } catch (Exception) { }
        old.Dispose();
    }

    public void Dispose()
    {
        gate.Wait();
        try { disposed = true; Stop(); }
        finally { gate.Release(); }
    }
}
