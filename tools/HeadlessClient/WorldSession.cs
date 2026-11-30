using System.Collections;
using System.Net;
using System.Net.Sockets;
using hds;

namespace HeadlessClient;

/// <summary>
/// The world UDP session: sequence numbers, acks, encryption, and the two protocols (03 views, 04 RPCs). Holds what the
/// server sent, for HeadlessPlayer to wait on, and counts anything a real client would have tripped over.
/// </summary>
public sealed class WorldSession : IDisposable
{
    private readonly UdpClient udp;
    private readonly IPEndPoint server;
    private readonly CancellationTokenSource stop = new();
    // Dedicated threads, not thread-pool work: sweep conditions block pool threads on docker/mysql polls, and a starved
    // pool used to stop receiving, acking and keeping the session alive until the server reaped it after 30 seconds.
    private readonly Thread receiveLoop;
    private readonly Thread keepAliveLoop;
    private readonly TimeSpan keepAliveInterval;

    // The server's WorldEncryption keeps an IV as state, shared by encrypt and decrypt. Here each direction has its own.
    // Both start on the old fixed key and switch to the login's session key before the first encrypted packet
    // (SetSessionKey, or SendSessionRequest finding it from MarginSession).
    private WorldEncryption sendCypher = new();
    private WorldEncryption receiveCypher = new();
    private bool hasSessionKey;

    private readonly object sendLock = new();
    private ushort ownSeq;
    private ushort lastServerSeq;
    private byte pss;
    // Server sequences received lately, for the ack bits: as the real client does, bit i says lastServerSeq - (i + 1)
    // arrived. Without them the server can't tell which packets came, and sends their RPCs again.
    private readonly HashSet<ushort> receivedServerSeqs = new();
    private ushort rpcCounter;
    private byte[]? lastRpcPlain;
    private int? expectedServerRpc;
    private bool resetAnswered;
    private bool disposed;
    private bool disconnecting;
    private bool holdWorldSetupAcks;
    private Func<ushort, WorldPayload, bool>? dropServerPacket;

    internal string DisconnectAfterRpc(byte[] request)
    {
        string endpoint;
        lock (sendLock)
        {
            endpoint = udp.Client.LocalEndPoint!.ToString()!;
            SendRpcs(request);
            disconnecting = true;
        }
        Dispose();
        return endpoint;
    }

    private readonly object logLock = new();
    private readonly List<RpcRecord> rpcLog = new();
    private readonly List<byte[]> viewLog = new();
    private readonly List<ViewCreation> creations = new();
    private readonly OwnViewLifeLog ownViewLife = new();
    private readonly List<string> problems = new();
    private int rawPackets;
    private long version;

    /// <summary>A world session under this login's session key (MarginSession.SessionKey).</summary>
    public WorldSession(string host, int port, byte[]? sessionKey) : this(host, port)
    {
        if (sessionKey != null) SetSessionKey(sessionKey);
    }

    /// <summary>Uses the session key margin sent for this login, for both directions.</summary>
    public void SetSessionKey(byte[] sessionKey)
    {
        lock (sendLock)
        {
            sendCypher = new WorldEncryption(sessionKey);
            receiveCypher = new WorldEncryption(sessionKey);
            hasSessionKey = true;
        }
    }

    /// <param name="keepAlive">How often a bare ack goes out on its own; 5 seconds unless a test asks otherwise.</param>
    public WorldSession(string host, int port, TimeSpan? keepAlive = null)
    {
        keepAliveInterval = keepAlive ?? TimeSpan.FromSeconds(5);
        server = new IPEndPoint(IPAddress.Parse(host), port);
        udp = new UdpClient(new IPEndPoint(IPAddress.Parse(host), 0));
        receiveLoop = new Thread(ReceiveLoop) { IsBackground = true, Name = "WorldSession receive" };
        keepAliveLoop = new Thread(KeepAliveLoop) { IsBackground = true, Name = "WorldSession keep-alive" };
        receiveLoop.Start();
        keepAliveLoop.Start();
    }

    /// <summary>Things a real client would have trouble with: corrupt packets, RPC counter gaps, unreadable records.</summary>
    public IReadOnlyList<string> Problems
    {
        get { lock (logLock) { return problems.ToList(); } }
    }

    public int RawPackets
    {
        get { lock (logLock) { return rawPackets; } }
    }

    /// <summary>Goes up when anything arrives. Waiters poll against this.</summary>
    public long Version => Interlocked.Read(ref version);

    public List<RpcRecord> RpcSnapshot()
    {
        lock (logLock) { return rpcLog.ToList(); }
    }

    public List<byte[]> ViewSnapshot()
    {
        lock (logLock) { return viewLog.ToList(); }
    }

    public List<ViewCreation> CreationSnapshot()
    {
        lock (logLock) { return creations.ToList(); }
    }

    public OwnViewLifeSnapshot CurrentOwnViewLife()
    {
        lock (logLock) { return ownViewLife.Snapshot(); }
    }

    /// <summary>
    /// The first, unencrypted packet: 00, 10 bytes the server doesn't read, the character id. The server answers with
    /// raw packets and starts the session. The 10 bytes are zeros here; what retail put there is not known.
    /// </summary>
    public void SendSessionRequest(uint charId)
    {
        if (!hasSessionKey && MarginSession.SessionKeyFor(charId) is byte[] key) SetSessionKey(key);
        byte[] packet = new byte[16];
        BitConverter.GetBytes(charId).CopyTo(packet, 11);
        udp.Send(packet, packet.Length, server);
    }

    /// <summary>Sends RPC records as one list under the next counter value.</summary>
    public void SendRpcs(params byte[][] records)
    {
        lock (sendLock)
        {
            byte[] plain = WireFormat.BuildRpcPacket(rpcCounter, records);
            rpcCounter += (ushort)records.Length;
            lastRpcPlain = plain;
            SendEncrypted(plain);
        }
    }

    /// <summary>Sends the last RPC list again with the same counter and bytes under a new packet sequence: what the real client does when an ack is late.</summary>
    public void ResendLastRpcs()
    {
        lock (sendLock)
        {
            if (lastRpcPlain == null)
            {
                throw new InvalidOperationException("No RPC list has been sent yet");
            }
            SendEncrypted(lastRpcPlain);
        }
    }

    /// <summary>Sends a client 03 section (the player's own view).</summary>
    public void SendViewList(byte[] viewList)
    {
        lock (sendLock)
        {
            SendEncrypted(WireFormat.BuildViewPacket(viewList));
        }
    }

    public void SendAck()
    {
        lock (sendLock)
        {
            SendEncrypted(new byte[] { 0x02 });
        }
    }

    // World-load replay only. Keep the ACK at the world command while receiving newer server packets.
    internal void HoldWorldSetupAcks()
    {
        lock (sendLock) holdWorldSetupAcks = true;
    }

    internal void ReleaseWorldSetupAcks()
    {
        lock (sendLock)
        {
            holdWorldSetupAcks = false;
            SendEncrypted(new byte[] { 0x02 });
        }
    }

    // Test-only: simulate UDP loss of matching server datagrams before updating ACK history or logs.
    internal void SetServerDropFilter(Func<ushort, WorldPayload, bool>? filter)
    {
        lock (sendLock) dropServerPacket = filter;
    }

    private byte AckBits(ushort ack)
    {
        byte bits = 0;
        for (int i = 0; i < SequencedMessage.AckHistoryBits; i++)
        {
            if (receivedServerSeqs.Contains((ushort)((ack - i - 1) & 0xfff)))
            {
                bits |= (byte)(1 << i);
            }
        }
        return bits;
    }

    private void SendEncrypted(byte[] plain)
    {
        if (disconnecting) return;
        // Sequence word: own sequence in the low 12 bits, the last server sequence seen in the next 12. The server's
        // encrypt() parameter names are from its side: there, cseq is the peer's number and sseq its own.
        ownSeq = (ushort)((ownSeq + 1) & 0xfff);
        bool holding = holdWorldSetupAcks && lastServerSeq > 1;
        byte[] packet = sendCypher.encrypt(plain, plain.Length, holding ? (byte)1 : pss,
            holding ? (ushort)1 : lastServerSeq, ownSeq);
        udp.Send(packet, packet.Length, server);
    }

    private void ReceiveLoop()
    {
        IPEndPoint? from = null;
        while (!stop.IsCancellationRequested)
        {
            byte[] received;
            try
            {
                received = udp.Receive(ref from); // Dispose closes the socket, which ends this wait.
            }
            catch (ObjectDisposedException)
            {
                return;
            }
            catch (SocketException)
            {
                if (stop.IsCancellationRequested) return;
                // Windows reports ICMP port-unreachable here if the server has gone: keep trying until disposed
                continue;
            }

            try
            {
                if (stop.IsCancellationRequested) return;
                Handle(received);
            }
            catch (ObjectDisposedException) when (stop.IsCancellationRequested)
            {
                return; // A final acknowledgement raced normal client shutdown.
            }
            catch (Exception ex)
            {
                AddProblem("Unreadable packet: " + ex.Message);
            }
            Interlocked.Increment(ref version);
        }
    }

    private void Handle(byte[] packet)
    {
        if (packet.Length == 0)
        {
            return;
        }
        if (packet[0] == 0x00)
        {
            lock (logLock)
            {
                rawPackets++;
            }
            return;
        }
        // Stock client.dll's CThreadedUDPDriver::GetPacket (0x623C096F..0x623C098A) drops any datagram whose
        // raw byte 5 (IV[4] on an encrypted 0x01 packet) is 0x00 without checking (raw[0] & 1).
        if (packet.Length > 5 && packet[5] == 0x00)
        {
            AddProblem("Encrypted server packet has wire[5] (IV[4]) == 0x00; stock client CThreadedUDPDriver::GetPacket drops it");
            return;
        }

        ArrayList? decrypted = receiveCypher.decrypt(packet, packet.Length);
        if (decrypted == null)
        {
            AddProblem("Corrupt packet from the server (CRC or length), " + packet.Length + " bytes");
            return;
        }
        byte[] plain = (byte[])decrypted[0]!;
        byte packetPss = (byte)(ushort)decrypted[1]!;
        ushort serverSeq = (ushort)decrypted[2]!;

        WorldPayload payload = WireFormat.ParsePayload(plain);
        Func<ushort, WorldPayload, bool>? dropFilter;
        lock (sendLock) dropFilter = dropServerPacket;
        if (dropFilter != null && dropFilter(serverSeq, payload))
        {
            return;
        }
        // Retransmissions of the previous epoch's reset cannot contribute ACK history
        // after HandleReset has cleared the sequence window.
        if (payload.ResetRequested && resetAnswered) return;
        lock (sendLock)
        {
            receivedServerSeqs.Add(serverSeq);
            if (((serverSeq - lastServerSeq) & 0xfff) < 0x800)
            {
                lastServerSeq = serverSeq;
            }
            pss = AckBits(lastServerSeq);
        }

        lock (logLock)
        {
            var parsedCreations = payload.ViewSection == null ? new List<ViewCreation>() : WireFormat.FindCreations(payload.ViewSection);
            ownViewLife.Observe(payload.ResetRequested, payload.ViewSection, viewLog.Count, parsedCreations);
            if (payload.ViewSection != null)
            {
                viewLog.Add(payload.ViewSection);
                creations.AddRange(parsedCreations);
            }
            // Match stock client.dll CLTMessageBargeGuar::RCCInfoGuar::HandleInput (0x623C73B0..0x623C7798):
            // each 0x04 block is checked by its starting counter only; if blockStart < expected (mod 65536), the
            // stock client skips the entire block and drops any unreceived tail RPCs (permanent stream deadlock).
            int rpcOffset = 0;
            foreach ((ushort blockStart, int blockCount) in payload.RpcLists)
            {
                if (expectedServerRpc.HasValue)
                {
                    int startDiff = (blockStart - expectedServerRpc.Value) & 0xffff;
                    if (startDiff >= 0x8000)
                    {
                        ushort blockEnd = (ushort)(blockStart + blockCount);
                        int tailDiff = (blockEnd - expectedServerRpc.Value) & 0xffff;
                        if (tailDiff > 0 && tailDiff < 0x8000)
                        {
                            problems.Add(
                                $"Overlapping RPC block {blockStart}..{(ushort)(blockEnd - 1)} starts before expected " +
                                $"{expectedServerRpc.Value}; stock client.dll CLTMessageBargeGuar skips the whole block " +
                                $"and drops {expectedServerRpc.Value}..{(ushort)(blockEnd - 1)}");
                        }
                        rpcOffset += blockCount;
                        continue;
                    }
                    if (blockStart != expectedServerRpc.Value)
                    {
                        problems.Add($"Server RPC counter jumped: expected {expectedServerRpc.Value}, got {blockStart}");
                    }
                }
                for (int i = 0; i < blockCount; i++)
                {
                    RpcRecord rpc = payload.Rpcs[rpcOffset + i];
                    rpcLog.Add(rpc with { DatagramSequence = serverSeq, DatagramSimTime = payload.SimTime, DatagramViewSection = payload.ViewSection });
                }
                rpcOffset += blockCount;
                expectedServerRpc = (ushort)(blockStart + blockCount);
            }
        }

        if (payload.ResetRequested)
        {
            resetAnswered = true;
            HandleReset();
            return;
        }
        resetAnswered = false;
        // Bit 7 explicitly requests a reply even on a bare ACK.
        if (!payload.IsAckOnly || (packetPss & SequencedMessage.ForceAckBit) != 0)
        {
            SendAck();
        }
    }

    /// <summary>
    /// 0x40 from the server: reset. The client says it is done with 0x40 on its own packet, and both sides start their
    /// numbers again (MultiProtocolManager CLIENTFLAGS_RESETDONE).
    /// </summary>
    private void HandleReset()
    {
        lock (sendLock)
        {
            lastServerSeq = 0;
            pss = 0;
            receivedServerSeqs.Clear();
            ownSeq = 0;
            SendEncrypted(new byte[] { 0x42 });
            rpcCounter = 0;
            lastRpcPlain = null;
        }
        lock (logLock)
        {
            expectedServerRpc = null;
        }
    }

    private void KeepAliveLoop()
    {
        try
        {
            // WorldClient.Alive drops a client after 30 seconds of silence
            while (!stop.Token.WaitHandle.WaitOne(keepAliveInterval))
            {
                SendAck();
            }
        }
        catch (ObjectDisposedException)
        {
        }
        catch (SocketException)
        {
        }
    }

    private void AddProblem(string problem)
    {
        lock (logLock)
        {
            problems.Add(problem);
        }
    }

    public void Dispose()
    {
        if (disposed)
        {
            return;
        }
        disposed = true;
        lock (logLock) { ownViewLife.EndLife(); }
        stop.Cancel();
        udp.Dispose();
        foreach (Thread loop in new[] { receiveLoop, keepAliveLoop })
        {
            if (loop != Thread.CurrentThread) loop.Join(TimeSpan.FromSeconds(2));
        }
        // A loop still inside Handle after the join timeout may yet read the token: leave it to the finalizer then.
        if (!receiveLoop.IsAlive && !keepAliveLoop.IsAlive) stop.Dispose();
    }
}
