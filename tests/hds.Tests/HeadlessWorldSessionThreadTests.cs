using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using HeadlessClient;
namespace hds.Tests;

[CollectionDefinition("ThreadPoolStarvation", DisableParallelization = true)]
public class ThreadPoolStarvationCollection { }

/// <summary>
/// The mission sweep blocks pool threads on docker/mysql polls. The world session's receive and keep-alive loops must
/// not wait for a pool thread, or a starved pool stops acks and keep-alives and the server reaps the player after 30 s.
/// </summary>
[Collection("ThreadPoolStarvation")]
public class HeadlessWorldSessionThreadTests
{
    [Fact]
    public void ReceivesAndKeepsAliveWhileThePoolIsStarved()
    {
        using var server = new UdpClient(new IPEndPoint(IPAddress.Loopback, 0));
        server.Client.ReceiveTimeout = 3000;
        int port = ((IPEndPoint)server.Client.LocalEndPoint!).Port;
        using var session = new WorldSession("127.0.0.1", port, TimeSpan.FromMilliseconds(100));

        // The session's first raw packet tells the fake server where it is.
        session.SendSessionRequest(0x7fff0001);
        IPEndPoint? client = null;
        Assert.Equal(16, server.Receive(ref client).Length);

        // Not disposed: blockers still queued when the test ends wait on it after it returns.
        var release = new ManualResetEventSlim();
        ThreadPool.GetMinThreads(out int minWorkers, out _);
        int blockers = minWorkers + 64; // More than the pool can inject during the test.
        for (int i = 0; i < blockers; i++)
        {
            ThreadPool.UnsafeQueueUserWorkItem(_ => release.Wait(TimeSpan.FromSeconds(15)), null);
        }
        try
        {
            Thread.Sleep(100); // Let the blockers occupy every running pool thread.
            server.Send(new byte[] { 0x00, 0x01 }, 2, client);
            var clock = Stopwatch.StartNew();
            while (session.RawPackets == 0 && clock.Elapsed < TimeSpan.FromSeconds(1)) Thread.Sleep(10);
            Assert.Equal(1, session.RawPackets);

            // Keep-alive acks keep arriving at their own interval meanwhile.
            int acks = 0;
            clock.Restart();
            while (acks < 3 && clock.Elapsed < TimeSpan.FromSeconds(2))
            {
                byte[] datagram = server.Receive(ref client);
                if (datagram.Length > 0 && datagram[0] == 0x01) acks++;
            }
            Assert.Equal(3, acks);
        }
        finally
        {
            release.Set();
        }
    }
}
