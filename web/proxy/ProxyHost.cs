using System.Collections.Concurrent;
using System.Globalization;
using System.Net.WebSockets;
using HeadlessClient;

namespace MxoProxy;

public static class ProxyHost
{
    public static async Task<int> RunAsync(ProxyOptions options)
    {
        void Log(string s) => Console.WriteLine($"{DateTime.Now:HH:mm:ss.fff} {s}");

        DevServer? dev = null;
        ServerAddress address;
        if (options.Dev)
        {
            if (options.DropLeftovers) await DevServer.DropLeftoversAsync(Log);
            dev = await DevServer.StartAsync(options, Log);
            address = dev.Server.Address;
        }
        else
        {
            string[] p = options.ServerSpec!.Split(':');
            address = new ServerAddress(p[0], int.Parse(p[1]), int.Parse(p[2]), int.Parse(p[3]));
            if (!options.AllowDefaultPorts && new[] { address.AuthPort, address.MarginPort, address.WorldPort }.Any(DevServer.ReservedPorts.Contains))
            {
                Console.Error.WriteLine("Refusing to proxy to a default port (another session's emulator lives there). Pass --allow-default-ports to override.");
                return 2;
            }
        }

        ConcurrentDictionary<string, BrowserSession> sessions = new();
        OriginPolicy origins = new(options.AllowedOrigins, options.Production);
        ConnectionGate gate = new(options.Limits);
        Observer? observer = null;
        using CancellationTokenSource shutdown = new();
        try
        {
            if (dev != null && options.Observer)
                observer = await Observer.StartAsync(address, sessions, Log, shutdown.Token);

            WebApplicationBuilder builder = WebApplication.CreateBuilder();
            builder.Logging.SetMinimumLevel(LogLevel.Warning);
            builder.WebHost.UseUrls(options.ListenUrl);
            WebApplication app = builder.Build();
            // No protocol keepalive: .NET 8 sends it as an unsolicited Pong every interval, which Node 20's WebSocket
            // (the tools under tools/) delivers as a message with data null: the "bare null frame" of docs/STAGE6.md.
            // Browsers ignore it; the socket is local and the world pump keeps it busy. See docs/COMBAT.md.
            app.UseWebSockets(new WebSocketOptions { KeepAliveInterval = TimeSpan.Zero });

            app.Map("/ws", async context =>
            {
                if (!context.WebSockets.IsWebSocketRequest) { context.Response.StatusCode = 400; return; }
                string origin = context.Request.Headers.Origin.ToString();
                System.Net.IPAddress client = ClientAddress.Resolve(context.Connection.RemoteIpAddress,
                    context.Request.Headers["X-Forwarded-For"].ToString(), options.TrustedProxies);
                if (!origins.Allows(origin))
                {
                    if (options.Production) Log($"refused origin {(origin.Length > 0 ? origin : "(none)")} from {client}");
                    context.Response.StatusCode = 403;
                    return;
                }
                ConnectionGate.Verdict verdict = gate.TryAdmit(client);
                if (verdict != ConnectionGate.Verdict.Admitted)
                {
                    Log($"refused {client}: {verdict}");
                    context.Response.StatusCode = verdict == ConnectionGate.Verdict.ServerFull ? 503 : 429;
                    context.Response.Headers.RetryAfter = verdict == ConnectionGate.Verdict.ServerFull ? "30" : "60";
                    return;
                }
                try
                {
                    using WebSocket socket = await context.WebSockets.AcceptWebSocketAsync();
                    // The browser's address goes to auth for its per-address lockout; loopback (dev) is sent as nothing,
                    // so a local session's login is byte-for-byte what it was.
                    using BrowserSession session = new(socket, address, Log, options.Limits,
                        System.Net.IPAddress.IsLoopback(client) ? null : client);
                    sessions[session.Id] = session;
                    Log($"[{session.Id}] browser connected ({(origin.Length > 0 ? origin : "no origin")}{(options.Production ? ", " + client : "")})");
                    try
                    {
                        // Production says nothing about the emulator behind it.
                        object hello = options.Production
                            ? new { t = "hello", session = session.Id, dev = false, observer = (string?)null }
                            : new { t = "hello", session = session.Id, dev = dev != null, observer = observer?.Handle,
                                server = new { address.Host, address.AuthPort, address.MarginPort, address.WorldPort } };
                        await session.RunAsync(hello);
                    }
                    finally { sessions.TryRemove(session.Id, out _); }
                }
                finally { gate.Release(client); }
            });

            app.MapGet("/health", (int? gc) => !options.Production
                // Not in production: the managed heap too, live after a full collection with ?gc=1 (docs/HOSTING.md "Memory").
                ? Results.Json(new { ok = true, sessions = sessions.Count, dev = dev != null, heapBytes = GC.GetTotalMemory(gc == 1) })
                : Results.Json(new { ok = true, sessions = sessions.Count, dev = false }));
            if (dev != null)
            {
                // Dev-only evidence endpoints: what the disposable server saved and said. Never on a real server.
                app.MapGet("/dev/position", async (string handle) =>
                {
                    var saved = await dev.SavedPositionAsync(handle);
                    return saved == null ? Results.NotFound() : Results.Json(new { handle, saved.Value.X, saved.Value.Y, saved.Value.Z, saved.Value.Rotation });
                });
                app.MapGet("/dev/rsi", async (string user) =>
                    Results.Json((await dev.RsiValuesAsync(user)).Select(r => new { charId = r.CharId, values = r.Values })));
                app.MapGet("/dev/log", (string? q, int? n) =>
                {
                    string[] lines = q == null ? dev.Server.OutputTail(n ?? 100).Split('\n') : dev.Server.OutputLines(q).TakeLast(n ?? 100).ToArray();
                    return Results.Text(string.Join('\n', lines.Select(l => l.TrimEnd('\r'))));
                });
                // [throws] The server's debug log (DebugLog.txt in its working folder), filtered: e2e evidence of server-side timings.
                app.MapGet("/dev/debuglog", (string q, int? n) => Results.Text(string.Join('\n', dev.DebugLogLines(q, n ?? 100))));
                // Ability-use records (80 b9) as the proxy got and forwarded them (wall-clock ms): where a late cast was held.
                app.MapGet("/dev/rpctrace", () => Results.Json(BrowserSession.CastTrace.Select(t => new { received = t.Received, sent = t.Sent, hex = t.Hex }).ToArray()));
                app.MapGet("/dev/castbartrace", () => Results.Json(BrowserSession.CastBarTrace.Select(t => new { received = t.Received, sent = t.Sent, hex = t.Hex }).ToArray()));
                app.MapGet("/dev/observer", () => observer == null ? Results.NotFound() : Results.Json(observer.Summary()));
                // Graceful stop (kills the disposable server, drops its database). A hard kill leaves both behind.
                app.MapPost("/dev/shutdown", (IHostApplicationLifetime life) => { life.StopApplication(); return Results.Ok(); });
            }

            // Pre-login deadline and idle timeout (production limits; off in dev).
            if (options.Limits.LoginDeadline > TimeSpan.Zero || options.Limits.IdleTimeout > TimeSpan.Zero)
            {
                _ = Task.Run(async () =>
                {
                    using PeriodicTimer timer = new(TimeSpan.FromSeconds(1));
                    try
                    {
                        while (await timer.WaitForNextTickAsync(shutdown.Token))
                        {
                            long now = Environment.TickCount64;
                            foreach (BrowserSession s in sessions.Values) s.CheckTimers(now);
                        }
                    }
                    catch (OperationCanceledException) { }
                });
            }

            app.Lifetime.ApplicationStopping.Register(() =>
            {
                shutdown.Cancel();
                foreach (BrowserSession s in sessions.Values) s.Dispose(); // ends open sockets so the host stops promptly
            });
            Log($"proxy listening on {options.ListenUrl.Replace("http", "ws")}/ws -> {address.Host} auth {address.AuthPort} margin {address.MarginPort} world {address.WorldPort}" +
                (dev != null ? " (disposable dev server)" : "") + (options.Production ? " (production)" : ""));
            if (options.Production)
            {
                ProxyLimits l = options.Limits;
                Log($"production: origins {string.Join(", ", options.AllowedOrigins)}; trusted proxies " +
                    (options.TrustedProxies.Count == 0 ? "none (the TCP peer is the client)" : string.Join(", ", options.TrustedProxies)) +
                    $"; sessions {l.MaxSessions} ({l.MaxSessionsPerIp} per address, {l.ConnectsPerMinutePerIp} connects/min); login within {l.LoginDeadline.TotalSeconds:0} s, " +
                    $"{l.MaxLoginAttempts} attempts; idle {l.IdleTimeout.TotalSeconds:0} s; {l.MessagesPerSecond}/s burst {l.MessageBurst}; backlog {l.MaxBacklog}; send timeout {l.SendTimeout.TotalSeconds:0} s");
            }
            if (dev != null)
                Log("dev accounts: " + string.Join(", ", DevServer.Seeds.GroupBy(s => s.User).Select(g => $"{g.Key} ({string.Join("/", g.Select(s => s.Handle))})")) +
                    "; any password");
            await app.RunAsync();
            return 0;
        }
        finally
        {
            shutdown.Cancel();
            foreach (BrowserSession s in sessions.Values) s.Dispose();
            observer?.Dispose();
            if (dev != null)
            {
                Log("stopping disposable server and dropping its database…");
                dev.Dispose();
            }
        }
    }

}

/// <summary>
/// Dev only: a second, headless character (WebWatcher) standing next to the browser's character. What the server
/// relays to it about other players is the server's own account of where they are: positions it accepted.
/// Its records are forwarded to every browser tab with src "observer".
/// </summary>
public sealed class Observer : IDisposable
{
    private readonly HeadlessPlayer player;
    private readonly CancellationTokenSource stop;
    public string Handle => player.Handle;

    private Observer(HeadlessPlayer player, CancellationTokenSource stop)
    {
        this.player = player;
        this.stop = stop;
    }

    public static async Task<Observer> StartAsync(ServerAddress address, ConcurrentDictionary<string, BrowserSession> sessions,
        Action<string> log, CancellationToken shutdown)
    {
        var seed = DevServer.Seeds.First(s => s.User == "webwatcher");
        HeadlessPlayer player = await HeadlessPlayer.LoginAsync(address, seed.User, seed.Handle);
        await player.EnterWorldAsync();
        log($"observer {seed.Handle} in world at {seed.X.ToString(CultureInfo.InvariantCulture)},{seed.Y},{seed.Z}");
        CancellationTokenSource stop = CancellationTokenSource.CreateLinkedTokenSource(shutdown);
        _ = Task.Run(() => BrowserSession.PumpLoopAsync(player.World,
            async m => { foreach (BrowserSession s in sessions.Values) await s.SendAsync(m); }, "observer", stop.Token));
        return new Observer(player, stop);
    }

    public object Summary() => new
    {
        handle = player.Handle,
        creations = player.World.CreationSnapshot().Select(c => new { c.ViewId, c.Goid, c.Name }),
        viewLists = player.World.ViewSnapshot().Count,
        rpcs = player.World.RpcSnapshot().Count,
        problems = player.World.Problems,
    };

    public void Dispose()
    {
        stop.Cancel();
        player.Dispose();
    }
}
