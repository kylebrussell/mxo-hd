using System;
using System.Buffers.Binary;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Threading.Tasks;
using hds;
using hds.shared;

namespace hds.Tests;

[Collection("ConcentrationEnvironment")]
public class StatelessCryptoAndFlushTests : IDisposable
{
    private readonly Dictionary<string, WorldClient> oldClients = WorldServer.Clients;
    private readonly WorldServer oldWorld = Store.world;
    private readonly WorldClient oldCurrentClient = Store.currentClient;
    private readonly bool oldObjectResend = SequencedMessage.ObjectResendEnabled;

    public StatelessCryptoAndFlushTests()
    {
        WorldServer.Clients = new Dictionary<string, WorldClient>();
    }

    public void Dispose()
    {
        WorldServer.Clients = oldClients;
        Store.world = oldWorld;
        Store.currentClient = oldCurrentClient;
        SequencedMessage.ObjectResendEnabled = oldObjectResend;
    }

    private static void SetField(object target, string field, object? value) =>
        target.GetType().GetField(field, BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(target, value);

    private static object? GetField(object target, string field) =>
        target.GetType().GetField(field, BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(target);

    private static WorldClient MakeClient(uint charId, ulong entityId)
    {
        var c = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        c.Alive = true;
        SetField(c, "lastUsedTime", TimeUtils.getUnixTimeUint32());
        SetField(c, "processLock", new object());
        SetField(c, "receivedPackets", new Queue<byte[]>());
        SetField(c, "flushLock", new object());
        SetField(c, "lastFlushTick", Environment.TickCount64);
        SetField(c, "protocolManager", new MultiProtocolManager());
        SetField(c, "<TransportFence>k__BackingField", new WorldSendFence());
        SetField(c, "<IsBot>k__BackingField", false);
        SetField(c, "cypher", new WorldEncryption(Enumerable.Range(1, 16).Select(i => (byte)i).ToArray()));
        c.playerData = new ClientData();
        c.playerData.setCharID(charId);
        c.playerData.setEntityId(entityId);
        c.playerData.setDistrictId(1);
        c.playerData.setOnWorld(true);
        c.playerInstance = new PlayerCharacter();
        c.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(10, 100, 20));
        c.messageQueue = new MessageQueue();
        c.viewMan = new ViewManager();
        return c;
    }

    [Fact]
    public void StatelessWorldEncryptionIsThreadSafeAcrossConcurrentEncryptAndDecrypt()
    {
        byte[] key = Enumerable.Range(0, 16).Select(i => (byte)(0xA5 ^ (i * 17))).ToArray();
        var crypto = new WorldEncryption(key);

        Parallel.For(0, 8, worker =>
        {
            var rng = new Random(1000 + worker);
            byte[] workBuf = new byte[2048];
            byte[] wireBuf = new byte[2048];
            byte[] decBuf = new byte[2048];
            int[] sizes = { 1, 7, 16, 47, 128, 513, 1290 };

            for (int iter = 0; iter < 400; iter++)
            {
                int payloadLen = sizes[iter % sizes.Length];
                byte[] expected = new byte[payloadLen];
                rng.NextBytes(expected);
                expected[0] = 0x02;

                ushort pss = (ushort)(iter & 0x7F);
                ushort cseq = (ushort)((worker * 300 + iter) & 0xFFF);
                ushort sseq = (ushort)((worker * 500 + iter * 3) & 0xFFF);

                Buffer.BlockCopy(expected, 0, workBuf, 14, payloadLen);
                crypto.EncryptFromWorkBuffer(workBuf, payloadLen, pss, cseq, sseq, wireBuf, out int wireLen);
                Assert.Equal(WorldEncryption.ComputeWireLength(payloadLen), wireLen);
                Assert.Equal(0x01, wireBuf[0]);
                Assert.NotEqual(0, wireBuf[5]); // IV[4] must never be 0

                Array.Fill(decBuf, (byte)0xCC);
                Assert.True(crypto.TryDecryptInto(wireBuf, wireLen, decBuf, out int outLen,
                    out ushort outPss, out ushort outCseq, out ushort outSseq, stripTimedHeader: false));
                Assert.Equal(payloadLen, outLen);
                Assert.Equal(pss, outPss);
                // S->C encrypt places sseq in low 12 bits and cseq in mid 12 bits; C->S decrypt reads low 12 as cseq and mid 12 as sseq.
                Assert.Equal(sseq, outCseq);
                Assert.Equal(cseq, outSseq);
                Assert.True(expected.AsSpan().SequenceEqual(decBuf.AsSpan(0, outLen)));
            }
        });
    }

    [Fact]
    public void TryDecryptIntoMatchesTryDecryptForPlainAndTimedPayloadsAndRejectsInvalid()
    {
        var crypto = new WorldEncryption(Enumerable.Range(10, 16).Select(i => (byte)i).ToArray());

        // Normal 0x02 payload
        byte[] plain = { 0x02, 0x03, 0x02, 0x00, 0x01, 0x02, 0x17, 0x00, 0x00 };
        byte[] wire = crypto.encrypt(plain, plain.Length, 0x55, 0x123, 0x456);

        Assert.True(crypto.TryDecrypt(wire, wire.Length, out byte[] refPayload, out ushort refPss, out ushort refCseq, out ushort refSseq, stripTimedHeader: true));
        byte[] scratch = new byte[512];
        Array.Fill(scratch, (byte)0xEE);
        Assert.True(crypto.TryDecryptInto(wire, wire.Length, scratch, out int len, out ushort pss, out ushort cseq, out ushort sseq, stripTimedHeader: true));
        Assert.Equal(refPayload.Length, len);
        Assert.Equal(refPss, pss);
        Assert.Equal(refCseq, cseq);
        Assert.Equal(refSseq, sseq);
        Assert.True(refPayload.AsSpan().SequenceEqual(scratch.AsSpan(0, len)));

        // Timed 0x82 payload with 4-byte sim time stripped
        byte[] timed = { 0x82, 0x11, 0x22, 0x33, 0x44, 0x03, 0x02, 0x00, 0x01, 0x02, 0x19, 0x00, 0x00 };
        byte[] timedWire = crypto.encrypt(timed, timed.Length, 0x7F, 0x222, 0x333);
        Assert.True(crypto.TryDecrypt(timedWire, timedWire.Length, out byte[] refTimed, out _, out _, out _, stripTimedHeader: true));
        Array.Fill(scratch, (byte)0xDD);
        Assert.True(crypto.TryDecryptInto(timedWire, timedWire.Length, scratch, out int timedLen, out _, out _, out _, stripTimedHeader: true));
        Assert.Equal(refTimed.Length, timedLen);
        Assert.Equal(0x02, scratch[0]);
        Assert.True(refTimed.AsSpan().SequenceEqual(scratch.AsSpan(0, timedLen)));

        // Reject undersized destination, bad length, or corrupted ciphertext
        Assert.False(crypto.TryDecryptInto(wire, wire.Length, new byte[4], out _, out _, out _, out _));
        Assert.False(crypto.TryDecryptInto(wire, 16, scratch, out _, out _, out _, out _));
        wire[wire.Length - 1] ^= 0xFF;
        Assert.False(crypto.TryDecryptInto(wire, wire.Length, scratch, out _, out _, out _, out _));
    }

    [Fact]
    public void MultiProtocolManagerParseSliceIgnoresTrailingScratchGarbage()
    {
        Store.world = (WorldServer)RuntimeHelpers.GetUninitializedObject(typeof(WorldServer));
        WorldClient sender = MakeClient(4001, 8001);
        Store.currentClient = sender;

        // Build an encrypted MPM payload: 02 (ack) 03 (obj proto) 02 00 (view 2) 01 (PartState) 0E (action|yaw|pos) ... 00 00
        byte[] scratch = new byte[2048];
        Array.Fill(scratch, (byte)0xFF); // hostile trailing garbage beyond logical length
        int p = 0;
        scratch[p++] = 0x02;
        scratch[p++] = 0x03;
        scratch[p++] = 0x02; scratch[p++] = 0x00;
        scratch[p++] = SelfViewEntry.PartState;
        scratch[p++] = 0x0E; // action | yaw | pos
        scratch[p++] = 0x1A; // action
        scratch[p++] = 0x64; // yaw
        BinaryPrimitives.WriteSingleLittleEndian(scratch.AsSpan(p, 4), 250.5f); p += 4;
        BinaryPrimitives.WriteSingleLittleEndian(scratch.AsSpan(p, 4), 1020.25f); p += 4;
        BinaryPrimitives.WriteSingleLittleEndian(scratch.AsSpan(p, 4), -125.75f); p += 4;
        scratch[p++] = 0x00; scratch[p++] = 0x00;

        var mpm = new MultiProtocolManager();
        mpm.ParseSlice(true, scratch, p);

        Assert.Equal(0x1A, sender.playerInstance.Action.getValue()[0]);
        Assert.Equal(0x64, sender.playerInstance.YawInterval.getValue()[0]);
        double x = 0, y = 0, z = 0;
        NumericalUtils.LtVector3dToDoubles(sender.playerInstance.Position.getValue(), ref x, ref y, ref z);
        Assert.Equal(250.5, x, 3);
        Assert.Equal(1020.25, y, 3);
        Assert.Equal(-125.75, z, 3);
    }

    [Fact]
    public void HasFlushableMessagesSkipsSentOneShotObjectsWithoutSuppressingTimersOrNewWork()
    {
        SequencedMessage.ObjectResendEnabled = false;
        WorldClient client = MakeClient(5001, 9001);

        Assert.False(client.HasFlushableMessages());
        Assert.False(client.HasPendingMessages());

        // Non-forced FlushQueue with nothing flushable must NOT arm flushPending.
        client.FlushQueue();
        Assert.False((bool)GetField(client, "flushPending")!);

        // Add one sent one-shot object message with FirstUnsentObjectIndex == Count.
        var sentOneShot = new SequencedMessage(new byte[] { 0x02, 0x00, 0x01, 0x02, 0x05 })
        {
            isSent = true,
            sendCounter = 1
        };
        client.messageQueue.ObjectMessagesQueue.Add(sentOneShot);
        client.messageQueue.FirstUnsentObjectIndex = 1;

        Assert.False(client.HasFlushableMessages());
        Assert.True(client.HasPendingMessages()); // TimersThread still sees it for CleanNakPackets

        // Queueing a new unsent object flips HasFlushableMessages to true.
        client.messageQueue.addObjectMessage(new byte[] { 0x02, 0x00, 0x01, 0x02, 0x06 }, false);
        Assert.True(client.HasFlushableMessages());

        // ReliableObject also keeps HasFlushableMessages true even if FirstUnsentObjectIndex == Count.
        client.messageQueue.FirstUnsentObjectIndex = client.messageQueue.ObjectMessagesQueue.Count;
        Assert.False(client.HasFlushableMessages());
        client.messageQueue.ReliableObjectCount = 1;
        Assert.True(client.HasFlushableMessages());
        client.messageQueue.ReliableObjectCount = 0;

        // ObjectResendEnabled == true also keeps HasFlushableMessages true.
        SequencedMessage.ObjectResendEnabled = true;
        Assert.True(client.HasFlushableMessages());
        SequencedMessage.ObjectResendEnabled = false;

        // CleanupOnDisconnect drops per-client scratch buffers.
        SetField(client, "flushWorkBuf", new byte[1536]);
        SetField(client, "flushWireBuf", new byte[1536]);
        SetField(client, "decryptScratch", new byte[2048]);
        client.CleanupOnDisconnect();
        Assert.Null(GetField(client, "flushWorkBuf"));
        Assert.Null(GetField(client, "flushWireBuf"));
        Assert.Null(GetField(client, "decryptScratch"));
    }
}
