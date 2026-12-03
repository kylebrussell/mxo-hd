using System.Net;
using MxoProxy;

namespace hds.Tests;

// web/proxy's production mode (docs/HOSTING.md): its option, origin, address and admission rules are plain C# compiled
// into this project from web/proxy/Hardening (hds.Tests.csproj), so CI covers them without the vendored proxy build.
public class WebProxyHardeningTests
{
    private const string Vendor = "C:/mxo/web/.local/headless";

    private static ProxyOptions Parse(string[] args, Dictionary<string, string>? env = null) =>
        ProxyOptions.Parse(args, Vendor, name => env != null && env.TryGetValue(name, out string? v) ? v : null);

    private static readonly string[] PublicArgs =
        { "--public", "--server", "127.0.0.1:10001:10002:10000", "--allowed-origin", "https://play.example.org" };

    // ---------- options ----------

    [Fact]
    public void Default_is_todays_dev_mode_with_no_limits()
    {
        ProxyOptions o = Parse(Array.Empty<string>());
        Assert.True(o.Dev);
        Assert.False(o.Production);
        Assert.Equal("127.0.0.1", o.BindAddress);
        Assert.Equal("http://127.0.0.1:5175", o.ListenUrl);
        Assert.Same(ProxyLimits.Dev, o.Limits);
        Assert.Equal(0, o.Limits.MaxSessions);
        Assert.Equal(0, o.Limits.MaxBacklog);
        Assert.Equal(TimeSpan.Zero, o.Limits.LoginDeadline);
        Assert.Empty(o.TrustedProxies);
    }

    [Fact]
    public void Public_mode_needs_a_persistent_server_and_an_origin()
    {
        Assert.Contains("--server", Assert.Throws<ArgumentException>(() => Parse(new[] { "--public", "--allowed-origin", "https://a.example" })).Message);
        Assert.Contains("--allowed-origin", Assert.Throws<ArgumentException>(() => Parse(new[] { "--public", "--server", "127.0.0.1:1:2:3" })).Message);

        ProxyOptions o = Parse(PublicArgs);
        Assert.True(o.Production);
        Assert.False(o.Dev);
        Assert.Equal(new[] { "https://play.example.org" }, o.AllowedOrigins);
        Assert.Equal(ProxyLimits.Production, o.Limits);
        Assert.True(o.Limits.MaxSessions > 0 && o.Limits.MaxSessionsPerIp > 0 && o.Limits.MaxBacklog > 0);
        Assert.True(o.Limits.LoginDeadline > TimeSpan.Zero && o.Limits.IdleTimeout > TimeSpan.Zero && o.Limits.MessagesPerSecond > 0);
    }

    [Fact]
    public void Mxo_env_production_is_public_mode_and_reads_its_settings_from_the_environment()
    {
        ProxyOptions o = Parse(Array.Empty<string>(), new Dictionary<string, string>
        {
            ["MXO_ENV"] = "production",
            ["MXO_PROXY_SERVER"] = "10.0.0.5:10001:10002:10000",
            ["MXO_PROXY_ALLOWED_ORIGINS"] = "https://play.example.org, https://www.example.org",
            ["MXO_PROXY_TRUSTED_PROXIES"] = "127.0.0.1,10.0.0.0/8",
            ["MXO_PROXY_BIND"] = "0.0.0.0",
        });
        Assert.True(o.Production);
        Assert.Equal("10.0.0.5:10001:10002:10000", o.ServerSpec);
        Assert.Equal(2, o.AllowedOrigins.Count);
        Assert.Equal(2, o.TrustedProxies.Count);
        Assert.Equal("http://0.0.0.0:5175", o.ListenUrl);
    }

    [Theory]
    [InlineData("--dev")]
    [InlineData("--observer")]
    [InlineData("--drop-leftovers")]
    [InlineData("--allow-default-ports")]
    public void Public_mode_refuses_dev_switches(string flag)
    {
        var e = Assert.Throws<ArgumentException>(() => Parse(PublicArgs.Append(flag).ToArray()));
        Assert.Contains(flag, e.Message);
    }

    [Theory]
    [InlineData("MXO_PROXY_RTT_MS", "80")]
    [InlineData("MXO_DEV_ANY_PASSWORD", "1")]
    public void Public_mode_refuses_dev_environment(string name, string value)
    {
        var e = Assert.Throws<ArgumentException>(() => Parse(PublicArgs, new Dictionary<string, string> { [name] = value }));
        Assert.Contains(name, e.Message);
        Parse(PublicArgs, new Dictionary<string, string> { ["MXO_DEV_ANY_PASSWORD"] = "0" }); // explicitly off is fine
    }

    [Fact]
    public void Dev_mode_never_binds_off_loopback()
    {
        Assert.Contains("--public", Assert.Throws<ArgumentException>(() => Parse(new[] { "--bind", "0.0.0.0" })).Message);
        Assert.Equal("http://[::1]:5175", Parse(new[] { "--bind", "::1" }).ListenUrl);
        Assert.Equal("http://0.0.0.0:9000", Parse(PublicArgs.Concat(new[] { "--bind", "0.0.0.0", "--port", "9000" }).ToArray()).ListenUrl);
    }

    [Fact]
    public void Limit_flags_override_the_defaults_in_either_mode()
    {
        ProxyOptions o = Parse(PublicArgs.Concat(new[] { "--max-sessions", "2", "--max-sessions-per-ip", "1", "--idle-timeout", "0",
            "--message-rate", "5", "--message-burst", "10", "--max-backlog", "100", "--login-deadline", "3" }).ToArray());
        Assert.Equal(2, o.Limits.MaxSessions);
        Assert.Equal(1, o.Limits.MaxSessionsPerIp);
        Assert.Equal(TimeSpan.Zero, o.Limits.IdleTimeout);
        Assert.Equal(5, o.Limits.MessagesPerSecond);
        Assert.Equal(10, o.Limits.MessageBurst);
        Assert.Equal(100, o.Limits.MaxBacklog);
        Assert.Equal(TimeSpan.FromSeconds(3), o.Limits.LoginDeadline);
        Assert.Equal(ProxyLimits.Production.SendTimeout, o.Limits.SendTimeout);

        Assert.Equal(4, Parse(new[] { "--max-sessions-per-ip", "4" }).Limits.MaxSessionsPerIp); // dev can opt in to one
        Assert.Throws<ArgumentException>(() => Parse(new[] { "--max-sessions", "-1" }));
        Assert.Throws<ArgumentException>(() => Parse(new[] { "--max-sessions" }));
    }

    [Theory]
    [InlineData("https://Play.Example.org", "https://play.example.org")]
    [InlineData("https://play.example.org:443", "https://play.example.org")]
    [InlineData("https://play.example.org:8443", "https://play.example.org:8443")]
    [InlineData("http://localhost:5440", "http://localhost:5440")]
    [InlineData("https://play.example.org/", "https://play.example.org")]
    [InlineData("https://play.example.org/play.html", null)]
    [InlineData("ftp://play.example.org", null)]
    [InlineData("play.example.org", null)]
    public void Origins_are_normalized(string input, string? expected) => Assert.Equal(expected, ProxyOptions.NormalizeOrigin(input));

    [Fact]
    public void A_bad_origin_or_trusted_proxy_is_refused_at_startup()
    {
        Assert.Throws<ArgumentException>(() => Parse(new[] { "--public", "--server", "h:1:2:3", "--allowed-origin", "https://a.example/path" }));
        Assert.Throws<ArgumentException>(() => Parse(PublicArgs.Concat(new[] { "--trusted-proxy", "not-an-ip" }).ToArray()));
    }

    // ---------- origins ----------

    [Fact]
    public void Dev_origins_are_local_pages_tools_without_an_origin_and_configured_ones()
    {
        OriginPolicy dev = new(new[] { "https://staging.example.org" }, production: false);
        Assert.True(dev.Allows(null));
        Assert.True(dev.Allows(""));
        Assert.True(dev.Allows("http://127.0.0.1:5440"));
        Assert.True(dev.Allows("http://localhost:5173"));
        Assert.True(dev.Allows("https://staging.example.org"));
        Assert.False(dev.Allows("https://evil.example"));
        Assert.False(dev.Allows("null"));
    }

    [Fact]
    public void Production_origins_are_only_the_configured_ones()
    {
        OriginPolicy prod = new(new[] { "https://play.example.org" }, production: true);
        Assert.True(prod.Allows("https://play.example.org"));
        Assert.True(prod.Allows("https://PLAY.example.org:443"));
        Assert.False(prod.Allows(null));
        Assert.False(prod.Allows(""));
        Assert.False(prod.Allows("http://play.example.org"));      // scheme matters
        Assert.False(prod.Allows("https://play.example.org.evil.example"));
        Assert.False(prod.Allows("http://127.0.0.1:5440"));       // no local pages in production
        Assert.False(prod.Allows("http://localhost"));
    }

    // ---------- client address ----------

    private static readonly IPAddress Edge = IPAddress.Parse("127.0.0.1");

    [Fact]
    public void Without_trusted_proxies_the_header_is_ignored()
    {
        IPAddress peer = IPAddress.Parse("198.51.100.20");
        Assert.Equal(peer, ClientAddress.Resolve(peer, "203.0.113.7", Array.Empty<IPNetwork>()));
        Assert.Equal(Edge, ClientAddress.Resolve(Edge, "203.0.113.7", Array.Empty<IPNetwork>()));
    }

    [Fact]
    public void A_trusted_proxy_forwards_the_nearest_untrusted_address()
    {
        IPNetwork[] trusted = { ProxyOptions.ParseNetwork("127.0.0.1"), ProxyOptions.ParseNetwork("10.0.0.0/8") };
        Assert.Equal(IPAddress.Parse("203.0.113.7"), ClientAddress.Resolve(Edge, "203.0.113.7", trusted));
        // A client-supplied first entry is skipped: the right-most untrusted one is what our edge saw.
        Assert.Equal(IPAddress.Parse("203.0.113.7"), ClientAddress.Resolve(Edge, "1.2.3.4, 203.0.113.7, 10.1.2.3", trusted));
        Assert.Equal(IPAddress.Parse("203.0.113.7"), ClientAddress.Resolve(Edge, "203.0.113.7:51234", trusted));
        Assert.Equal(IPAddress.Parse("2001:db8::7"), ClientAddress.Resolve(Edge, "[2001:db8::7]:443", trusted));
        Assert.Equal(IPAddress.Parse("203.0.113.7"), ClientAddress.Resolve(IPAddress.Parse("::ffff:127.0.0.1"), "203.0.113.7", trusted));
        Assert.Equal(Edge, ClientAddress.Resolve(Edge, "", trusted));
        Assert.Equal(Edge, ClientAddress.Resolve(Edge, "garbage", trusted));
        Assert.Equal(IPAddress.Parse("10.9.9.9"), ClientAddress.Resolve(Edge, "10.9.9.9", trusted)); // all trusted: the left-most
    }

    [Fact]
    public void An_untrusted_peer_cant_choose_its_address()
    {
        IPNetwork[] trusted = { ProxyOptions.ParseNetwork("127.0.0.1") };
        IPAddress attacker = IPAddress.Parse("198.51.100.20");
        Assert.Equal(attacker, ClientAddress.Resolve(attacker, "203.0.113.7", trusted));
    }

    // ---------- admission ----------

    [Fact]
    public void Gate_caps_sessions_overall_and_per_address()
    {
        ConnectionGate gate = new(ProxyLimits.Dev with { MaxSessions = 3, MaxSessionsPerIp = 2 });
        IPAddress a = IPAddress.Parse("203.0.113.1"), b = IPAddress.Parse("203.0.113.2"), c = IPAddress.Parse("203.0.113.3");
        Assert.Equal(ConnectionGate.Verdict.Admitted, gate.TryAdmit(a));
        Assert.Equal(ConnectionGate.Verdict.Admitted, gate.TryAdmit(a));
        Assert.Equal(ConnectionGate.Verdict.TooManyFromAddress, gate.TryAdmit(a));
        Assert.Equal(ConnectionGate.Verdict.Admitted, gate.TryAdmit(b));
        Assert.Equal(ConnectionGate.Verdict.ServerFull, gate.TryAdmit(c));
        Assert.Equal(3, gate.Open);
        gate.Release(a);
        Assert.Equal(ConnectionGate.Verdict.Admitted, gate.TryAdmit(c));
        gate.Release(b);
        Assert.Equal(ConnectionGate.Verdict.Admitted, gate.TryAdmit(a));
        Assert.Equal(3, gate.Open);
        gate.Release(IPAddress.Parse("192.0.2.99")); // never admitted: no effect
        Assert.Equal(3, gate.Open);
    }

    [Fact]
    public void Gate_limits_connects_per_minute_per_address()
    {
        long now = 0;
        ConnectionGate gate = new(ProxyLimits.Dev with { ConnectsPerMinutePerIp = 3 }, () => now);
        IPAddress a = IPAddress.Parse("203.0.113.1");
        for (int i = 0; i < 3; i++) { Assert.Equal(ConnectionGate.Verdict.Admitted, gate.TryAdmit(a)); gate.Release(a); now += 1000; }
        Assert.Equal(ConnectionGate.Verdict.ConnectingTooFast, gate.TryAdmit(a));
        Assert.Equal(ConnectionGate.Verdict.Admitted, gate.TryAdmit(IPAddress.Parse("203.0.113.2")));
        now = 60_000; // the first connect is a minute old
        Assert.Equal(ConnectionGate.Verdict.Admitted, gate.TryAdmit(a));
    }

    [Fact]
    public void Dev_gate_admits_everything()
    {
        ConnectionGate gate = new(ProxyLimits.Dev);
        for (int i = 0; i < 1000; i++) Assert.Equal(ConnectionGate.Verdict.Admitted, gate.TryAdmit(IPAddress.Loopback));
    }

    [Fact]
    public void Message_rate_is_a_token_bucket()
    {
        long now = 0;
        MessageRateLimiter limiter = new(10, 5, () => now);
        for (int i = 0; i < 5; i++) Assert.True(limiter.TryTake());
        Assert.False(limiter.TryTake());
        now += 100; // one token back at 10/s
        Assert.True(limiter.TryTake());
        Assert.False(limiter.TryTake());
        now += 10_000; // refills only up to the burst
        for (int i = 0; i < 5; i++) Assert.True(limiter.TryTake());
        Assert.False(limiter.TryTake());

        MessageRateLimiter off = new(0, 0, () => now);
        for (int i = 0; i < 10_000; i++) Assert.True(off.TryTake());
    }
}
