using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using HeadlessClient;

namespace hds.Tests;

/// <summary>
/// WorldSession.Streaming, what mxo-web's proxy uses (docs/HOSTING.md): records go to a channel in arrival order and are
/// not kept, so a session's memory doesn't grow with its length; a bounded stream that fills ends instead of blocking
/// the receive thread. A fake server sends encrypted RPC datagrams on the old fixed key (no margin session here).
/// </summary>
public class WorldSessionStreamingTests
{
    private sealed class FakeServer : IDisposable
    {
        public readonly UdpClient Udp = new(new IPEndPoint(IPAddress.Loopback, 0));
        private readonly WorldEncryption cipher = new();
        private IPEndPoint? client;
        private ushort seq;
        private ushort counter;

        public int Port => ((IPEndPoint)Udp.Client.LocalEndPoint!).Port;

        public void Accept(WorldSession session)
        {
            Udp.Client.ReceiveTimeout = 3000;
            session.SendSessionRequest(0x7ffe0001);
            Assert.Equal(16, Udp.Receive(ref client).Length);
        }

        /// <summary>One datagram with these records as the next RPC list.</summary>
        public void SendRpcs(params byte[][] records)
        {
            byte[] plain = WireFormat.BuildRpcPacket(counter, records);
            counter += (ushort)records.Length;
            seq = (ushort)((seq + 1) & 0xfff);
            byte[] packet;
            do packet = cipher.encrypt(plain, plain.Length, 0, 0, seq); while (packet[5] == 0); // the stock client drops IV[4] == 0
            Udp.Send(packet, packet.Length, client);
        }

        /// <summary>Datagrams the session sent back since the last call (acks).</summary>
        public int Drain()
        {
            int n = 0;
            while (Udp.Available > 0) { IPEndPoint? from = null; Udp.Receive(ref from); n++; }
            return n;
        }

        public void Dispose() => Udp.Dispose();
    }

    private static byte[] Record(int i) => new byte[] { 0x80, 0xb0, (byte)i, (byte)(i >> 8) };

    private static async Task<List<WorldEvent>> ReadAsync(WorldSession session, int count)
    {
        List<WorldEvent> got = new();
        using CancellationTokenSource timeout = new(TimeSpan.FromSeconds(5));
        while (got.Count < count) got.Add(await session.Events.ReadAsync(timeout.Token));
        return got;
    }

    [Fact]
    public async Task Streams_every_rpc_in_order_and_keeps_none()
    {
        using FakeServer server = new();
        using WorldSession session = WorldSession.Streaming("127.0.0.1", server.Port, 64);
        server.Accept(session);
        for (int d = 0; d < 3; d++) server.SendRpcs(Record(2 * d), Record(2 * d + 1));

        List<WorldEvent> events = await ReadAsync(session, 6);
        Assert.Equal(Enumerable.Range(0, 6).Select(i => Convert.ToHexString(Record(i))),
            events.Select(e => Convert.ToHexString(Assert.IsType<WorldRpcEvent>(e).Rpc.Bytes)));
        Assert.Equal(new[] { 0, 1, 2, 3, 4, 5 }, events.Select(e => (((WorldRpcEvent)e).Rpc.ListCounter + ((WorldRpcEvent)e).Rpc.Index) & 0xffff));
        Assert.Empty(session.RpcSnapshot());
        Assert.Empty(session.ViewSnapshot());
        Assert.Empty(session.CreationSnapshot());
        Assert.Empty(session.Problems);
        Assert.False(session.StreamOverflowed);
    }

    [Fact]
    public async Task A_long_session_keeps_nothing_once_it_is_read()
    {
        using FakeServer server = new();
        using WorldSession session = WorldSession.Streaming("127.0.0.1", server.Port, 8192);
        server.Accept(session);
        const int datagrams = 400, perDatagram = 10;
        Task<List<WorldEvent>> reader = ReadAsync(session, datagrams * perDatagram);
        for (int d = 0; d < datagrams; d++)
        {
            server.SendRpcs(Enumerable.Range(d * perDatagram, perDatagram).Select(Record).ToArray());
            if (d % 50 == 49) await Task.Delay(20); // the loopback socket's buffer is the only queue
        }
        List<WorldEvent> events = await reader;
        Assert.Equal(datagrams * perDatagram, events.Count);
        Assert.Empty(session.RpcSnapshot());
        Assert.False(session.Events.TryPeek(out _));
        Assert.False(session.StreamOverflowed);
    }

    [Fact]
    public async Task A_full_bounded_stream_ends_without_blocking_the_session()
    {
        using FakeServer server = new();
        using WorldSession session = WorldSession.Streaming("127.0.0.1", server.Port, 4);
        server.Accept(session);
        server.Drain();
        server.SendRpcs(Enumerable.Range(0, 6).Select(Record).ToArray());
        Stopwatch clock = Stopwatch.StartNew();
        while (!session.StreamOverflowed && clock.Elapsed < TimeSpan.FromSeconds(3)) await Task.Delay(10);
        Assert.True(session.StreamOverflowed);

        // The receive thread wasn't blocked: it still acks the next datagram.
        server.SendRpcs(Record(6));
        clock.Restart();
        int acks = 0;
        while (acks < 2 && clock.Elapsed < TimeSpan.FromSeconds(3)) { acks += server.Drain(); await Task.Delay(10); }
        Assert.True(acks >= 2, "acks after the overflow: " + acks);

        // The consumer gets what fitted, then the overflow.
        List<WorldEvent> fitted = new();
        await Assert.ThrowsAsync<WorldStreamOverflowException>(async () =>
        {
            await foreach (WorldEvent e in session.Events.ReadAllAsync()) fitted.Add(e);
        });
        Assert.Equal(4, fitted.Count);
        Assert.Empty(session.RpcSnapshot());
    }

    [Fact]
    public async Task Unbounded_stream_completes_on_dispose()
    {
        using FakeServer server = new();
        WorldSession session = WorldSession.Streaming("127.0.0.1", server.Port, 0);
        server.Accept(session);
        server.SendRpcs(Record(1));
        Assert.Single(await ReadAsync(session, 1));
        session.Dispose();
        List<WorldEvent> rest = new();
        await foreach (WorldEvent e in session.Events.ReadAllAsync()) rest.Add(e);
        Assert.Empty(rest);
    }

    [Fact]
    public void History_sessions_still_keep_everything()
    {
        using FakeServer server = new();
        using WorldSession session = new("127.0.0.1", server.Port);
        server.Accept(session);
        server.SendRpcs(Record(0), Record(1));
        Stopwatch clock = Stopwatch.StartNew();
        while (session.RpcSnapshot().Count < 2 && clock.Elapsed < TimeSpan.FromSeconds(3)) Thread.Sleep(10);
        Assert.Equal(2, session.RpcSnapshot().Count);
        Assert.Single(session.RpcsFrom(1));
        Assert.Empty(session.RpcsFrom(2));
        Assert.Throws<InvalidOperationException>(() => session.Events);
    }
}
