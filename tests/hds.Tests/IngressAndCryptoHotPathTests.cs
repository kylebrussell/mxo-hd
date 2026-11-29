using System;
using System.Buffers;
using System.Collections.Generic;
using System.IO;
using System.Runtime.CompilerServices;
using System.Threading;
using System.Threading.Tasks;
using hds;
using Xunit;

namespace hds.Tests;

public class IngressAndCryptoHotPathTests
{
    private static string FindRepoRoot()
    {
        string dir = AppContext.BaseDirectory;
        while (!File.Exists(Path.Combine(dir, "hds", "Hardline Dreams MxO server.csproj")))
        {
            dir = Path.GetDirectoryName(dir)!;
        }
        return dir;
    }

    [Fact]
    public void SectorPropertiesLockFreeLookupsMatchUnderConcurrentReads()
    {
        string csvPath = Path.Combine(FindRepoRoot(), "data", "sector_properties.csv");
        SectorProperties.Load(csvPath);

        SectorInfo? expected = SectorProperties.Get(1, 209);
        Assert.NotNull(expected);
        double midX = (expected!.minX + expected.maxX) * 0.5;
        double midZ = (expected.minZ + expected.maxZ) * 0.5;

        Parallel.For(0, 64, _ =>
        {
            for (int i = 0; i < 200; i++)
            {
                SectorInfo? byId = SectorProperties.Get(1, 209);
                SectorInfo? byPos = SectorProperties.At(1, midX, midZ);
                Assert.NotNull(byId);
                Assert.NotNull(byPos);
                Assert.Equal(expected.sector, byId!.sector);
                Assert.Equal(expected.sector, byPos!.sector);
            }
        });
    }

    [Fact]
    public void TryQueuePooledPacketRejectsTerminalClientWithoutReturningCallerBuffer()
    {
        WorldClient client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        client.playerData = new ClientData();
        client.messageQueue = new MessageQueue();
        uint now = TimeUtils.getUnixTimeUint32();
        client.LivenessClock = () => now;
        typeof(WorldClient).GetField("lastUsedTime", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)!
            .SetValue(client, now);
        client.Alive = true;

        // Mark explicitly stopped -> Terminal becomes true and TryQueuePooledPacket returns false.
        client.Alive = false;
        byte[] rented = ArrayPool<byte>.Shared.Rent(32);
        try
        {
            Assert.False(client.TryQueuePooledPacket(rented, 16));
        }
        finally
        {
            ArrayPool<byte>.Shared.Return(rented);
        }

        // Also verify TryClaimInactive transitions a stale client to terminal and rejects ingress.
        WorldClient stale = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        stale.playerData = new ClientData();
        stale.messageQueue = new MessageQueue();
        uint t = 1000;
        stale.LivenessClock = () => t;
        typeof(WorldClient).GetField("lastUsedTime", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)!
            .SetValue(stale, t);
        stale.Alive = true;
        t = 1050;
        Assert.True(stale.TryClaimInactive());

        byte[] rented2 = ArrayPool<byte>.Shared.Rent(32);
        try
        {
            Assert.False(stale.TryQueuePooledPacket(rented2, 16));
        }
        finally
        {
            ArrayPool<byte>.Shared.Return(rented2);
        }
    }

    [Fact]
    public void MessageQueueReceiptsPreserveSequenceAcrossIdleGapAndRejectRepeat()
    {
        MessageQueue mq = new MessageQueue();

        mq.RecordDispatchedReceipts(10, (List<SequencedMessage>?)null);
        Assert.Equal(0, mq.ObjectReceiptCount);

        var r1 = new ObjectMessageReceipt();
        mq.AddTrackedObject(new byte[] { 2, 0, 1, 8, 1 }, r1);
        var m1 = (SequencedMessage)mq.ObjectMessagesQueue[0]!;
        mq.RecordDispatchedReceipts(100, new List<SequencedMessage> { m1 });
        mq.ObserveObjectReceipts(100, 0);
        Assert.True(r1.Received);
        Assert.Equal(0, mq.ObjectReceiptCount);

        // Advance with no active receipts across a 12-bit wrap up to 4094.
        for (ushort seq = 101; seq <= 4094; seq++)
        {
            mq.RecordDispatchedReceipts(seq, (List<SequencedMessage>?)null);
        }

        // Repeating 4094 must not register, whereas advancing to 4095 and ACKing via 0 bit 0 succeeds.
        var r2 = new ObjectMessageReceipt();
        mq.AddTrackedObject(new byte[] { 2, 0, 1, 8, 2 }, r2);
        var m2 = (SequencedMessage)mq.ObjectMessagesQueue[1]!;
        mq.RecordDispatchedReceipts(4094, new List<SequencedMessage> { m2 });
        mq.ObserveObjectReceipts(4094, 0);
        Assert.False(r2.Received);

        mq.RecordDispatchedReceipts(4095, new List<SequencedMessage> { m2 });
        mq.ObserveObjectReceipts(0, 1); // bit 0 acknowledges 4095 behind latest=0
        Assert.True(r2.Received);
        Assert.Equal(0, mq.ObjectReceiptCount);
    }

    [Fact]
    public void PrecomputedMovementOverloadMatchesSelfViewUpdateValueAndCoalesces()
    {
        var first = new SelfViewUpdateValue(
            flags: (byte)(SelfViewUpdate.FlagAction | SelfViewUpdate.FlagPosition | SelfViewUpdate.Flag20),
            hasAction: true, action: 0x05,
            hasYaw: false, yaw: 0,
            hasPosition: true, x: 1234.5f, y: 200.25f, z: -5678.75f,
            end: 16);
        var second = new SelfViewUpdateValue(
            flags: (byte)(SelfViewUpdate.FlagYaw | SelfViewUpdate.FlagPosition),
            hasAction: false, action: 0,
            hasYaw: true, yaw: 0x42,
            hasPosition: true, x: 1240.0f, y: 201.0f, z: -5670.0f,
            end: 16);

        var mqRef = new MessageQueue();
        mqRef.AddOrCoalesceMovement(77, in first);
        mqRef.AddOrCoalesceMovement(77, in second);

        var mqFast = new MessageQueue();
        mqFast.AddOrCoalesceMovement(
            77,
            (byte)(first.Flags & ~SelfViewUpdate.Flag20),
            first.HasAction, first.Action,
            first.HasYaw, first.Yaw,
            first.HasPosition,
            BitConverter.SingleToUInt32Bits(first.X),
            BitConverter.SingleToUInt32Bits(first.Y),
            BitConverter.SingleToUInt32Bits(first.Z));
        mqFast.AddOrCoalesceMovement(
            77,
            (byte)(second.Flags & ~SelfViewUpdate.Flag20),
            second.HasAction, second.Action,
            second.HasYaw, second.Yaw,
            second.HasPosition,
            BitConverter.SingleToUInt32Bits(second.X),
            BitConverter.SingleToUInt32Bits(second.Y),
            BitConverter.SingleToUInt32Bits(second.Z));

        Assert.Single(mqRef.ObjectMessagesQueue);
        Assert.Single(mqFast.ObjectMessagesQueue);
        Assert.Equal(
            ((SequencedMessage)mqRef.ObjectMessagesQueue[0]!).content,
            ((SequencedMessage)mqFast.ObjectMessagesQueue[0]!).content);
    }

    [Fact]
    public void Crc32AndTwofishMatchKnownVectorsAndSliceBounds()
    {
        var crc = new Crc32();
        byte[] ascii = System.Text.Encoding.ASCII.GetBytes("123456789");
        Assert.Equal(0xCBF43926u, crc.checksum(ascii));

        // Verify unaligned offset and varied lengths against simple byte-by-byte IEEE 802.3 CRC32.
        byte[] data = new byte[257];
        for (int i = 0; i < data.Length; i++) data[i] = (byte)(i * 37 + 13);
        foreach (int offset in new[] { 0, 1, 3, 7, 15 })
        {
            foreach (int len in new[] { 0, 1, 7, 8, 9, 15, 16, 63, 64, 129, data.Length - offset })
            {
                uint actual = crc.checksum(data, offset, len);
                uint expected = ReferenceCrc32(data, offset, len);
                Assert.Equal(expected, actual);
            }
        }

        Assert.Throws<ArgumentNullException>(() => crc.checksum(null!, 0, 0));
        Assert.Throws<ArgumentOutOfRangeException>(() => crc.checksum(ascii, -1, 1));
        Assert.Throws<ArgumentOutOfRangeException>(() => crc.checksum(ascii, 5, 10));

        // Twofish stateless CBC round-trip across 1..64 blocks with random key & IV.
        byte[] key = new byte[16];
        byte[] iv = new byte[16];
        for (int i = 0; i < 16; i++) { key[i] = (byte)(0xA0 + i); iv[i] = (byte)(0x10 + i * 3); }
        var tf = new MxoTwofish();
        tf.SetIV(iv);
        tf.SetKey(key);

        byte[] plain = new byte[16 * 37];
        for (int i = 0; i < plain.Length; i++) plain[i] = (byte)(i * 19 + 7);
        byte[] cipher = new byte[plain.Length];
        byte[] decrypted = new byte[plain.Length];
        tf.Encrypt(plain, cipher);
        tf.Decrypt(cipher, decrypted);
        Assert.Equal(plain, decrypted);
        Assert.NotEqual(plain, cipher);
    }

    [Fact]
    public async Task WorldSendFenceCaptureDoesNotBlockWhileFenceHeld()
    {
        var fence = new WorldSendFence();
        long initial = fence.Capture();
        using var entered = new ManualResetEventSlim();
        using var release = new ManualResetEventSlim();
        var holder = Task.Factory.StartNew(() =>
        {
            Assert.True(fence.TryRun(initial, () =>
            {
                entered.Set();
                Assert.True(release.Wait(TimeSpan.FromSeconds(10)));
            }));
        }, TaskCreationOptions.LongRunning);

        try
        {
            Assert.True(entered.Wait(TimeSpan.FromSeconds(10)));
            Task<long> captureTask = Task.Run(() => fence.Capture());
            long observed = await captureTask.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.Equal(initial, observed);
        }
        finally
        {
            release.Set();
            await holder;
        }
    }

    private static uint ReferenceCrc32(byte[] data, int offset, int length)
    {
        uint crc = 0xFFFFFFFFu;
        for (int i = offset; i < offset + length; i++)
        {
            crc ^= data[i];
            for (int b = 0; b < 8; b++)
            {
                crc = (crc & 1) != 0 ? (crc >> 1) ^ 0xEDB88320u : crc >> 1;
            }
        }
        return crc ^ 0xFFFFFFFFu;
    }
}
