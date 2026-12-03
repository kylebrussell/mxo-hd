using System.Net;

namespace MxoProxy;

/// <summary>
/// Abuse limits for public hosting (docs/HOSTING.md). Every limit is off (0) in dev mode, which behaves as it always
/// has; <see cref="Production"/> holds the defaults `--public` starts from. Each one can be set with its flag.
/// </summary>
public sealed record ProxyLimits
{
    /// <summary>Open browser sessions, all addresses together. --max-sessions</summary>
    public int MaxSessions { get; init; }
    /// <summary>Open browser sessions from one client address. --max-sessions-per-ip</summary>
    public int MaxSessionsPerIp { get; init; }
    /// <summary>New WebSocket connections from one address in any 60 s. --connects-per-minute</summary>
    public int ConnectsPerMinutePerIp { get; init; }
    /// <summary>A connection that hasn't logged in by then is closed. --login-deadline</summary>
    public TimeSpan LoginDeadline { get; init; }
    /// <summary>Login messages one connection may send (each is an auth attempt). --max-login-attempts</summary>
    public int MaxLoginAttempts { get; init; }
    /// <summary>A connection that sends nothing for this long is closed (an idle player's position isn't sent). --idle-timeout</summary>
    public TimeSpan IdleTimeout { get; init; }
    /// <summary>Messages a second from the browser, sustained (token bucket). --message-rate</summary>
    public double MessagesPerSecond { get; init; }
    /// <summary>Bucket size: the burst above the sustained rate. --message-burst</summary>
    public int MessageBurst { get; init; }
    /// <summary>World events waiting for a slow browser before the session is shed (0 = unbounded). --max-backlog</summary>
    public int MaxBacklog { get; init; }
    /// <summary>One frame to the browser taking longer than this sheds the session. --send-timeout</summary>
    public TimeSpan SendTimeout { get; init; }

    public static readonly ProxyLimits Dev = new();

    public static readonly ProxyLimits Production = new()
    {
        MaxSessions = 500,
        MaxSessionsPerIp = 8,
        ConnectsPerMinutePerIp = 30,
        LoginDeadline = TimeSpan.FromSeconds(30),
        MaxLoginAttempts = 5,
        IdleTimeout = TimeSpan.FromMinutes(30),
        MessagesPerSecond = 60,
        MessageBurst = 300,
        MaxBacklog = 20_000,
        SendTimeout = TimeSpan.FromSeconds(15),
    };
}

/// <summary>
/// Command line and environment. Dev (the default) is today's local setup: a disposable server, local origins only,
/// 127.0.0.1, /dev/* evidence routes, no limits. `--public` (or MXO_ENV=production) is the hosted mode: it needs a
/// persistent emulator (--server) and the site's origin(s), refuses every dev switch, turns the limits on and the dev
/// routes off. See docs/HOSTING.md.
/// </summary>
public sealed record ProxyOptions(int Port, bool Dev, bool Observer, string RepositoryRoot, string ServerDll,
    string? ServerSpec, bool AllowDefaultPorts, bool DropLeftovers)
{
    public bool Production { get; init; }
    /// <summary>The address the HTTP listener binds: loopback unless --bind (production, behind a TLS reverse proxy).</summary>
    public string BindAddress { get; init; } = "127.0.0.1";
    /// <summary>Origins (scheme://host[:port]) allowed to open a WebSocket besides local ones in dev; the only ones in production.</summary>
    public IReadOnlyList<string> AllowedOrigins { get; init; } = Array.Empty<string>();
    /// <summary>Peers whose X-Forwarded-For is believed (the reverse proxy). Empty: the TCP peer is the client.</summary>
    public IReadOnlyList<IPNetwork> TrustedProxies { get; init; } = Array.Empty<IPNetwork>();
    public ProxyLimits Limits { get; init; } = ProxyLimits.Dev;

    public static ProxyOptions Parse(string[] args, string vendor) =>
        Parse(args, vendor, Environment.GetEnvironmentVariable);

    public static ProxyOptions Parse(string[] args, string vendor, Func<string, string?> env)
    {
        string webRoot = Path.GetFullPath(Path.Combine(vendor, "..", ".."));
        int port = int.TryParse(env("MXO_PROXY_PORT"), out int envPort) ? envPort : 5175;
        bool dev = true, observer = false, allowDefault = false, drop = false, devFlag = false;
        bool production = env("MXO_ENV")?.Trim().ToLowerInvariant() is "production" or "prod"; // as hds DeploymentEnvironment
        string repo = Path.GetFullPath(Path.Combine(webRoot, ".."));   // web/ lives inside the mxo-hd repository
        string serverDll = Path.Combine(webRoot, ".local", "hds", "hds.dll");
        string? server = env("MXO_PROXY_SERVER") is { Length: > 0 } s ? s : null;
        string? bind = env("MXO_PROXY_BIND") is { Length: > 0 } b ? b : null;
        List<string> origins = SplitList(env("MXO_PROXY_ALLOWED_ORIGINS")).ToList();
        List<string> trusted = SplitList(env("MXO_PROXY_TRUSTED_PROXIES")).ToList();
        List<(string Flag, string Value)> limitFlags = new();
        for (int i = 0; i < args.Length; i++)
        {
            string Next() => i + 1 < args.Length ? args[++i] : throw new ArgumentException(args[i] + " needs a value");
            switch (args[i])
            {
                case "--port": port = int.Parse(Next()); break;
                case "--dev": devFlag = true; break;
                case "--observer": observer = true; break;
                case "--repo": repo = Path.GetFullPath(Next()); break;
                case "--server-dll": serverDll = Path.GetFullPath(Next()); break;
                case "--server": server = Next(); break;
                case "--allow-default-ports": allowDefault = true; break;
                case "--drop-leftovers": drop = true; break;
                case "--public": production = true; break;
                case "--bind": bind = Next(); break;
                case "--allowed-origin": origins.AddRange(SplitList(Next())); break;
                case "--trusted-proxy": trusted.AddRange(SplitList(Next())); break;
                case "--max-sessions": case "--max-sessions-per-ip": case "--connects-per-minute": case "--login-deadline":
                case "--max-login-attempts": case "--idle-timeout": case "--message-rate": case "--message-burst":
                case "--max-backlog": case "--send-timeout":
                    limitFlags.Add((args[i], Next())); break;
                default: throw new ArgumentException("Unknown argument " + args[i]);
            }
        }
        if (server != null) dev = false;

        List<string> normalizedOrigins = origins.Select(o => NormalizeOrigin(o) ?? throw new ArgumentException(
            $"--allowed-origin {o}: expected an http(s) origin such as https://play.example.org")).Distinct().ToList();
        List<IPNetwork> trustedNetworks = trusted.Select(ParseNetwork).ToList();

        if (production)
        {
            List<string> refused = new();
            if (devFlag) refused.Add("--dev");
            if (observer) refused.Add("--observer");
            if (drop) refused.Add("--drop-leftovers");
            if (allowDefault) refused.Add("--allow-default-ports");
            if (env("MXO_PROXY_RTT_MS") is { Length: > 0 }) refused.Add("MXO_PROXY_RTT_MS");
            if (env("MXO_DEV_ANY_PASSWORD") is { Length: > 0 } any && any != "0") refused.Add("MXO_DEV_ANY_PASSWORD");
            if (refused.Count > 0) throw new ArgumentException("production mode refuses dev switches: " + string.Join(", ", refused));
            if (server == null) throw new ArgumentException("production mode needs a persistent emulator: --server host:auth:margin:world");
            if (normalizedOrigins.Count == 0) throw new ArgumentException("production mode needs the site's origin: --allowed-origin https://play.example.org");
        }
        else if (bind != null && !IsLoopback(bind))
        {
            // Dev mode serves /dev/shutdown and a disposable server with any-password accounts: never off this machine.
            throw new ArgumentException("--bind to a non-loopback address needs --public (dev mode stays on loopback)");
        }

        ProxyLimits limits = production ? ProxyLimits.Production : ProxyLimits.Dev;
        foreach ((string flag, string value) in limitFlags) limits = ApplyLimit(limits, flag, value);

        return new ProxyOptions(port, dev, observer, repo, serverDll, server, allowDefault, drop)
        {
            Production = production,
            BindAddress = bind ?? "127.0.0.1",
            AllowedOrigins = normalizedOrigins,
            TrustedProxies = trustedNetworks,
            Limits = limits,
        };
    }

    private static ProxyLimits ApplyLimit(ProxyLimits l, string flag, string value)
    {
        int Int() => int.TryParse(value, out int n) && n >= 0 ? n : throw new ArgumentException($"{flag} {value}: expected a whole number >= 0");
        TimeSpan Seconds() => TimeSpan.FromSeconds(Int());
        return flag switch
        {
            "--max-sessions" => l with { MaxSessions = Int() },
            "--max-sessions-per-ip" => l with { MaxSessionsPerIp = Int() },
            "--connects-per-minute" => l with { ConnectsPerMinutePerIp = Int() },
            "--login-deadline" => l with { LoginDeadline = Seconds() },
            "--max-login-attempts" => l with { MaxLoginAttempts = Int() },
            "--idle-timeout" => l with { IdleTimeout = Seconds() },
            "--message-rate" => l with { MessagesPerSecond = Int() },
            "--message-burst" => l with { MessageBurst = Int() },
            "--max-backlog" => l with { MaxBacklog = Int() },
            "--send-timeout" => l with { SendTimeout = Seconds() },
            _ => throw new ArgumentException("Unknown limit " + flag),
        };
    }

    /// <summary>The URL the listener binds: http (TLS ends at the reverse proxy), IPv6 in brackets.</summary>
    public string ListenUrl => IPAddress.TryParse(BindAddress, out IPAddress? a) && a.AddressFamily == System.Net.Sockets.AddressFamily.InterNetworkV6
        ? $"http://[{BindAddress}]:{Port}" : $"http://{BindAddress}:{Port}";

    internal static IEnumerable<string> SplitList(string? list) =>
        string.IsNullOrWhiteSpace(list) ? Array.Empty<string>()
            : list.Split(new[] { ',', ' ', ';' }, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

    /// <summary>scheme://host[:port], lower case, default ports dropped; null if it isn't an http(s) origin.</summary>
    public static string? NormalizeOrigin(string origin)
    {
        if (!Uri.TryCreate(origin.Trim(), UriKind.Absolute, out Uri? u)) return null;
        if (u.Scheme != Uri.UriSchemeHttp && u.Scheme != Uri.UriSchemeHttps) return null;
        if (u.AbsolutePath != "/" || u.Query.Length > 0 || u.Fragment.Length > 0 || u.UserInfo.Length > 0) return null;
        return u.IsDefaultPort ? $"{u.Scheme}://{u.IdnHost}" : $"{u.Scheme}://{u.IdnHost}:{u.Port}";
    }

    public static IPNetwork ParseNetwork(string text)
    {
        if (IPNetwork.TryParse(text, out IPNetwork n)) return n;
        if (IPAddress.TryParse(text, out IPAddress? a))
        {
            if (a.IsIPv4MappedToIPv6) a = a.MapToIPv4();
            return new IPNetwork(a, a.AddressFamily == System.Net.Sockets.AddressFamily.InterNetwork ? 32 : 128);
        }
        throw new ArgumentException($"--trusted-proxy {text}: expected an address or a CIDR range");
    }

    private static bool IsLoopback(string host) =>
        host is "localhost" || (IPAddress.TryParse(host, out IPAddress? a) && IPAddress.IsLoopback(a));
}
