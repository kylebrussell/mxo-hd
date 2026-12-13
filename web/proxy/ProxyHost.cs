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
        Observer? observer = null;
        using CancellationTokenSource shutdown = new();
        try
        {
            if (dev != null && options.Observer)
                observer = await Observer.StartAsync(address, sessions, Log, shutdown.Token);

            WebApplicationBuilder builder = WebApplication.CreateBuilder();
            builder.Logging.SetMinimumLevel(LogLevel.Warning);
            builder.WebHost.UseUrls($"http://127.0.0.1:{options.Port}");
            WebApplication app = builder.Build();
            // No protocol keepalive: .NET 8 sends it as an unsolicited Pong every interval, which Node 20's WebSocket
            // (the tools under tools/) delivers as a message with data null: the "bare null frame" of docs/STAGE6.md.
            // Browsers ignore it; the socket is local and the world pump keeps it busy. See docs/COMBAT.md.
            app.UseWebSockets(new WebSocketOptions { KeepAliveInterval = TimeSpan.Zero });

            app.Map("/ws", async context =>
            {
                if (!context.WebSockets.IsWebSocketRequest) { context.Response.StatusCode = 400; return; }
                string origin = context.Request.Headers.Origin.ToString();
                string? publicOrigin = Environment.GetEnvironmentVariable("MXO_PUBLIC_ORIGIN");
                bool allowed = string.IsNullOrEmpty(publicOrigin)
                    ? origin.Length == 0 || IsLocalOrigin(origin)
                    : string.Equals(origin, publicOrigin, StringComparison.OrdinalIgnoreCase);
                if (!allowed) { context.Response.StatusCode = 403; return; }
                using WebSocket socket = await context.WebSockets.AcceptWebSocketAsync();
                using BrowserSession session = new(socket, address, Log);
                sessions[session.Id] = session;
                Log($"[{session.Id}] browser connected ({(origin.Length > 0 ? origin : "no origin")})");
                try
                {
                    await session.RunAsync(new { t = "hello", session = session.Id, dev = dev != null, observer = observer?.Handle,
                        server = new { address.Host, address.AuthPort, address.MarginPort, address.WorldPort } });
                }
                finally { sessions.TryRemove(session.Id, out _); }
            });

            app.MapGet("/health", () => Results.Json(new { ok = true, sessions = sessions.Count, dev = dev != null }));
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

            app.Lifetime.ApplicationStopping.Register(() =>
            {
                shutdown.Cancel();
                foreach (BrowserSession s in sessions.Values) s.Dispose(); // ends open sockets so the host stops promptly
            });
            Log($"proxy listening on ws://127.0.0.1:{options.Port}/ws -> {address.Host} auth {address.AuthPort} margin {address.MarginPort} world {address.WorldPort}" +
                (dev != null ? " (disposable dev server)" : ""));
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

    private static bool IsLocalOrigin(string origin) =>
        Uri.TryCreate(origin, UriKind.Absolute, out Uri? u) && (u.Host is "127.0.0.1" or "localhost" or "[::1]");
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
