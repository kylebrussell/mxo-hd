using System.Net;
using hds.auth;

namespace hds.Tests;

// The proxy's F0 frame (hds/auth/ForwardedClientAddress.cs, docs/HOSTING.md): web logins are throttled per player,
// not per proxy. The end-to-end lockout is HeadlessClient's auth-forwarded-address scenario.
public class ForwardedClientAddressTests
{
    private static byte[] Framed(byte[] body) => new[] { (byte)body.Length }.Concat(body).ToArray();

    [Theory]
    [InlineData("203.0.113.7")]
    [InlineData("2001:db8::7")]
    public void Frame_round_trips(string address)
    {
        IPAddress a = IPAddress.Parse(address);
        byte[] body = ForwardedClientAddress.BuildBody(a);
        Assert.Equal(ForwardedClientAddress.Opcode, body[0]);
        Assert.Equal(ForwardedClientAddress.Opcode, AuthHandler.PeekOpcode(Framed(body)));
        Assert.Equal(a, ForwardedClientAddress.Parse(Framed(body)));
    }

    [Fact]
    public void Mapped_v4_is_sent_as_v4()
    {
        byte[] body = ForwardedClientAddress.BuildBody(IPAddress.Parse("::ffff:203.0.113.7"));
        Assert.Equal(6, body.Length);
        Assert.Equal(IPAddress.Parse("203.0.113.7"), ForwardedClientAddress.Parse(Framed(body)));
    }

    [Theory]
    [InlineData("02 f0 04")]
    [InlineData("06 f0 05 01 02 03 04")]
    [InlineData("07 f0 04 01 02 03 04 05")]
    [InlineData("06 08 04 01 02 03 04")]
    public void Malformed_frames_are_refused(string hex)
    {
        Assert.Throws<AuthException>(() => ForwardedClientAddress.Parse(Convert.FromHexString(hex.Replace(" ", ""))));
    }

    [Fact]
    public void Only_loopback_and_listed_peers_are_trusted()
    {
        var listed = ForwardedClientAddress.ParseList("10.0.0.5, 2001:db8::5 ;bogus");
        Assert.Equal(2, listed.Count);
        Assert.True(ForwardedClientAddress.IsTrustedPeer(IPAddress.Loopback, listed));
        Assert.True(ForwardedClientAddress.IsTrustedPeer(IPAddress.IPv6Loopback, listed));
        Assert.True(ForwardedClientAddress.IsTrustedPeer(IPAddress.Parse("::ffff:10.0.0.5"), listed));
        Assert.True(ForwardedClientAddress.IsTrustedPeer(IPAddress.Parse("2001:db8::5"), listed));
        Assert.False(ForwardedClientAddress.IsTrustedPeer(IPAddress.Parse("10.0.0.6"), listed));
        Assert.False(ForwardedClientAddress.IsTrustedPeer(null!, listed));
        Assert.Empty(ForwardedClientAddress.ParseList(null!));
    }

    private static AuthHandler Handler(string peer) => new(null!)
    {
        PeerOverride = IPAddress.Parse(peer),
        TrustedProxies = ForwardedClientAddress.ParseList("10.0.0.5"),
    };

    [Fact]
    public void A_trusted_proxys_address_is_what_the_throttle_counts()
    {
        AuthHandler loopbackProxy = Handler("127.0.0.1");
        Assert.Equal(IPAddress.Loopback, loopbackProxy.ThrottleAddress);
        loopbackProxy.ProcessPacket(new PacketReader(Framed(ForwardedClientAddress.BuildBody(IPAddress.Parse("203.0.113.7")))), 7);
        Assert.Equal(IPAddress.Parse("203.0.113.7"), loopbackProxy.ThrottleAddress);

        AuthHandler containerProxy = Handler("10.0.0.5");
        containerProxy.ProcessForwardedClientAddress(Framed(ForwardedClientAddress.BuildBody(IPAddress.Parse("198.51.100.9"))));
        Assert.Equal(IPAddress.Parse("198.51.100.9"), containerProxy.ThrottleAddress);
    }

    [Fact]
    public void Anyone_else_forwarding_an_address_is_dropped()
    {
        AuthHandler stranger = Handler("198.51.100.20");
        Assert.Throws<AuthException>(() =>
            stranger.ProcessForwardedClientAddress(Framed(ForwardedClientAddress.BuildBody(IPAddress.Parse("203.0.113.7")))));
        Assert.Equal(IPAddress.Parse("198.51.100.20"), stranger.ThrottleAddress);
    }

    [Fact]
    public void The_address_comes_once_and_before_the_auth_request()
    {
        byte[] frame = Framed(ForwardedClientAddress.BuildBody(IPAddress.Parse("203.0.113.7")));
        AuthHandler twice = Handler("127.0.0.1");
        twice.ProcessForwardedClientAddress(frame);
        Assert.Throws<AuthException>(() => twice.ProcessForwardedClientAddress(Framed(ForwardedClientAddress.BuildBody(IPAddress.Parse("203.0.113.8")))));
        Assert.Equal(IPAddress.Parse("203.0.113.7"), twice.ThrottleAddress);

        AuthHandler late = Handler("127.0.0.1");
        byte[] shortAuthRequest = { 0x03, 0x08, 0x00, 0x00 };
        Assert.Throws<AuthException>(() => late.ProcessPacket(new PacketReader(shortAuthRequest), shortAuthRequest.Length));
        Assert.Throws<AuthException>(() => late.ProcessForwardedClientAddress(frame));
        Assert.Equal(IPAddress.Loopback, late.ThrottleAddress);
    }
}
