using System.Net;
using HeadlessClient;
using hds.accounts;
using Microsoft.AspNetCore.Http;
using Xunit;

namespace hds.Tests;

/// <summary>
/// What the containers in deploy/docker-compose.prod.yml need: the web proxy reaches hds by service name from another
/// container, and hds's sign-up API sees the host's reverse proxy as the network gateway (docs/HOSTING.md).
/// </summary>
public class ContainerDeployTests
{
    [Fact]
    public void WorldSessionKeepsLoopbackAndAcceptsOtherHostsAndNames()
    {
        Assert.Equal(new IPEndPoint(IPAddress.Loopback, 0), WorldSession.LocalEndPointFor(WorldSession.ResolveServer("127.0.0.1")));
        Assert.Equal(new IPEndPoint(IPAddress.Any, 0), WorldSession.LocalEndPointFor(IPAddress.Parse("172.30.77.2")));
        Assert.Equal(new IPEndPoint(IPAddress.IPv6Any, 0), WorldSession.LocalEndPointFor(IPAddress.Parse("fd00::2")));
        Assert.True(IPAddress.IsLoopback(WorldSession.ResolveServer("localhost")));
    }

    private static HttpContext Request(string peer, string forwardedFor = null, string cloudflare = null)
    {
        var context = new DefaultHttpContext();
        context.Connection.RemoteIpAddress = IPAddress.Parse(peer);
        if (forwardedFor != null) context.Request.Headers["X-Forwarded-For"] = forwardedFor;
        if (cloudflare != null) context.Request.Headers["CF-Connecting-IP"] = cloudflare;
        return context;
    }

    [Fact]
    public void SignupBelievesForwardedForOnlyFromAListedProxy()
    {
        var plain = new SignupSettings();
        var docker = new SignupSettings { TrustedProxies = new[] { IPAddress.Parse("172.30.77.1") } };

        // Unchanged without the setting: the peer, whatever the headers say.
        Assert.Equal("172.30.77.1", SignupHost.ClientIp(Request("172.30.77.1", "203.0.113.9"), plain));
        Assert.Equal("127.0.0.1", SignupHost.ClientIp(Request("127.0.0.1", "203.0.113.9"), plain));
        // The listed gateway: the last X-Forwarded-For hop (what the host's reverse proxy saw), not a client-sent one.
        Assert.Equal("203.0.113.9", SignupHost.ClientIp(Request("172.30.77.1", "198.51.100.1, 203.0.113.9"), docker));
        Assert.Equal("172.30.77.1", SignupHost.ClientIp(Request("172.30.77.1", "garbage"), docker));
        // Anyone else (and loopback) can't pick their own bucket.
        Assert.Equal("172.30.77.5", SignupHost.ClientIp(Request("172.30.77.5", "203.0.113.9"), docker));
        Assert.Equal("127.0.0.1", SignupHost.ClientIp(Request("127.0.0.1", "203.0.113.9"), docker));
    }

    [Fact]
    public void SignupCloudflareHeaderFromLoopbackOrAListedProxy()
    {
        var cf = new SignupSettings { TrustCloudflareIp = true, TrustedProxies = new[] { IPAddress.Parse("172.30.77.1") } };
        Assert.Equal("203.0.113.7", SignupHost.ClientIp(Request("127.0.0.1", cloudflare: "203.0.113.7"), cf));
        Assert.Equal("203.0.113.7", SignupHost.ClientIp(Request("172.30.77.1", "10.0.0.1", "203.0.113.7"), cf));
        Assert.Equal("172.30.77.5", SignupHost.ClientIp(Request("172.30.77.5", cloudflare: "203.0.113.7"), cf));
    }
}
