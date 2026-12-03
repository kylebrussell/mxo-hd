using System.Net;

namespace MxoProxy;

/// <summary>Which pages may open a game WebSocket (the browser's Origin header).</summary>
public sealed class OriginPolicy
{
    private readonly HashSet<string> allowed;
    private readonly bool production;

    public OriginPolicy(IEnumerable<string> allowedOrigins, bool production)
    {
        allowed = new HashSet<string>(allowedOrigins.Select(o => ProxyOptions.NormalizeOrigin(o) ?? o), StringComparer.Ordinal);
        this.production = production;
    }

    /// <summary>
    /// Dev: no Origin (Node tools, the headless harness) or a local page, plus any configured origin. Production: only
    /// the configured origins; a request without one is refused (every browser sends it on a WebSocket upgrade).
    /// </summary>
    public bool Allows(string? origin)
    {
        if (string.IsNullOrEmpty(origin)) return !production;
        string? normalized = ProxyOptions.NormalizeOrigin(origin);
        if (normalized != null && allowed.Contains(normalized)) return true;
        return !production && IsLocalOrigin(origin);
    }

    public static bool IsLocalOrigin(string origin) =>
        Uri.TryCreate(origin, UriKind.Absolute, out Uri? u) && (u.Host is "127.0.0.1" or "localhost" or "[::1]");
}

/// <summary>
/// The browser's address: the TCP peer, or, when that peer is a configured reverse proxy, the nearest address in
/// X-Forwarded-For that isn't one (walked from the right: each proxy appends the address it saw). Without trusted
/// proxies the header is ignored, so a client can't choose its own address.
/// </summary>
public static class ClientAddress
{
    public static IPAddress Resolve(IPAddress? peer, string? forwardedFor, IReadOnlyList<IPNetwork> trustedProxies)
    {
        IPAddress remote = Normalize(peer ?? IPAddress.Loopback);
        if (trustedProxies.Count == 0 || !IsTrusted(remote, trustedProxies) || string.IsNullOrWhiteSpace(forwardedFor)) return remote;
        string[] hops = forwardedFor.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        IPAddress? leftmost = null;
        for (int i = hops.Length - 1; i >= 0; i--)
        {
            if (!TryParseHop(hops[i], out IPAddress hop)) return remote; // garbage in the chain: don't guess
            leftmost = hop;
            if (!IsTrusted(hop, trustedProxies)) return hop;
        }
        return leftmost ?? remote;
    }

    private static bool IsTrusted(IPAddress a, IReadOnlyList<IPNetwork> trusted) => trusted.Any(n => n.Contains(a));

    /// <summary>An X-Forwarded-For entry: an address, maybe with a port ("1.2.3.4:5678", "[2001:db8::1]:443").</summary>
    private static bool TryParseHop(string text, out IPAddress address)
    {
        address = IPAddress.None;
        if (IPAddress.TryParse(text, out IPAddress? a)) { address = Normalize(a); return true; }
        if (IPEndPoint.TryParse(text, out IPEndPoint? ep)) { address = Normalize(ep.Address); return true; }
        return false;
    }

    public static IPAddress Normalize(IPAddress a) => a.IsIPv4MappedToIPv6 ? a.MapToIPv4() : a;
}

/// <summary>
/// Admission: open sessions overall and per address, and new connections per address per minute. Thread-safe. A
/// limit of 0 is off. Every <see cref="TryAdmit"/> that returns a ticket must be <see cref="Release"/>d once.
/// </summary>
public sealed class ConnectionGate
{
    public enum Verdict { Admitted, ServerFull, TooManyFromAddress, ConnectingTooFast }

    private readonly ProxyLimits limits;
    private readonly Func<long> clockMs;
    private readonly object gate = new();
    private readonly Dictionary<IPAddress, int> open = new();
    private readonly Dictionary<IPAddress, Queue<long>> recent = new();
    private int total;

    public ConnectionGate(ProxyLimits limits, Func<long>? clockMs = null)
    {
        this.limits = limits;
        this.clockMs = clockMs ?? (() => Environment.TickCount64);
    }

    public int Open { get { lock (gate) return total; } }

    public Verdict TryAdmit(IPAddress address)
    {
        long now = clockMs();
        lock (gate)
        {
            if (limits.ConnectsPerMinutePerIp > 0)
            {
                if (!recent.TryGetValue(address, out Queue<long>? times)) recent[address] = times = new Queue<long>();
                while (times.Count > 0 && now - times.Peek() >= 60_000) times.Dequeue();
                if (times.Count >= limits.ConnectsPerMinutePerIp) return Verdict.ConnectingTooFast;
                times.Enqueue(now); // refused-for-capacity attempts below count too: retry storms slow down
                if (recent.Count > 10_000) Prune(now);
            }
            if (limits.MaxSessions > 0 && total >= limits.MaxSessions) return Verdict.ServerFull;
            open.TryGetValue(address, out int mine);
            if (limits.MaxSessionsPerIp > 0 && mine >= limits.MaxSessionsPerIp) return Verdict.TooManyFromAddress;
            open[address] = mine + 1;
            total++;
            return Verdict.Admitted;
        }
    }

    public void Release(IPAddress address)
    {
        lock (gate)
        {
            if (!open.TryGetValue(address, out int mine)) return;
            if (mine <= 1) open.Remove(address); else open[address] = mine - 1;
            total--;
        }
    }

    private void Prune(long now)
    {
        foreach (IPAddress stale in recent.Where(p => p.Value.Count == 0 || now - p.Value.Last() >= 60_000).Select(p => p.Key).ToList())
            recent.Remove(stale);
    }
}

/// <summary>Messages from one browser: a token bucket (rate a second, up to burst). Rate 0 = unlimited. Not thread-safe (one receive loop).</summary>
public sealed class MessageRateLimiter
{
    private readonly double rate;
    private readonly double burst;
    private readonly Func<long> clockMs;
    private double tokens;
    private long last;

    public MessageRateLimiter(double perSecond, int burst, Func<long>? clockMs = null)
    {
        rate = perSecond;
        this.burst = Math.Max(1, burst);
        this.clockMs = clockMs ?? (() => Environment.TickCount64);
        tokens = this.burst;
        last = this.clockMs();
    }

    /// <summary>Takes one token; false when the browser is over its rate.</summary>
    public bool TryTake()
    {
        if (rate <= 0) return true;
        long now = clockMs();
        tokens = Math.Min(burst, tokens + (now - last) * rate / 1000.0);
        last = now;
        if (tokens < 1) return false;
        tokens -= 1;
        return true;
    }
}
