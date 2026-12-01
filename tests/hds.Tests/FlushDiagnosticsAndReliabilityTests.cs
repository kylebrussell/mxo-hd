using System;
using System.Buffers.Binary;
using System.Collections;
using System.Collections.Generic;
using System.Reflection;
using hds;

namespace hds.Tests;

[Collection("WorldState")]
public class FlushDiagnosticsAndReliabilityTests
{
    [Fact]
    public void ScaleHistogramRecordPlacesExactBoundsAndOverflowCorrectly()
    {
        var hist = new ScaleHistogram();
        hist.Record(0.0);
        hist.Record(0.125);
        hist.Record(0.126);
        hist.Record(30000.0);
        hist.Record(30000.5);

        ScaleMetric snap = hist.Snapshot();
        Assert.Equal(5, snap.Count);
        Assert.Equal(1, snap.OverflowCount);
        Assert.Equal(30000.5, snap.MaxMs);
        Assert.Equal(2, snap.Bins[0]); // 0.0 and 0.125
        Assert.Equal(1, snap.Bins[1]); // 0.126 <= 0.25
        Assert.Equal(1, snap.Bins[ScaleHistogram.Bounds.Count - 1]); // 30000.0
        Assert.Equal(1, snap.Bins[ScaleHistogram.Bounds.Count]);     // 30000.5 overflow

        Assert.Throws<ArgumentOutOfRangeException>(() => hist.Record(-0.1));
        Assert.Throws<ArgumentOutOfRangeException>(() => hist.Record(double.NaN));
        Assert.Throws<ArgumentOutOfRangeException>(() => hist.Record(double.PositiveInfinity));
    }

    [Fact]
    public void SequencedMessageTryClaimScaleFirstSendIsSingleShot()
    {
        var msg = new SequencedMessage(new byte[] { 0x01, 0x02 });
        FieldInfo enqueuedField = typeof(SequencedMessage).GetField("scaleEnqueued", BindingFlags.Instance | BindingFlags.NonPublic)!;
        enqueuedField.SetValue(msg, 12345L);

        Assert.True(msg.TryClaimScaleFirstSend(out long first));
        Assert.Equal(12345L, first);
        Assert.False(msg.TryClaimScaleFirstSend(out long second));
        Assert.Equal(0L, second);

        // Zero timestamp cannot be claimed.
        var disabled = new SequencedMessage(new byte[] { 0x01 });
        enqueuedField.SetValue(disabled, 0L);
        Assert.False(disabled.TryClaimScaleFirstSend(out _));
    }

    [Fact]
    public void MessageQueueBulkClearPendingMovementsAllowsFreshCoalescingAfterFlush()
    {
        var mq = new MessageQueue();
        var move1 = new SelfViewUpdateValue(0x0E, true, 0x05, true, 10, true, 1f, 2f, 3f, 15);
        var move2 = new SelfViewUpdateValue(0x0E, true, 0x06, true, 20, true, 4f, 5f, 6f, 15);
        mq.AddOrCoalesceMovement(10, in move1);
        mq.AddOrCoalesceMovement(20, in move2);
        Assert.Equal(2, mq.ObjectMessagesQueue.Count);

        // Simulate FlushQueue marking all queued movements sent and bulk-clearing the map once.
        lock (mq.ObjectMessagesQueue.SyncRoot)
        {
            foreach (SequencedMessage m in mq.ObjectMessagesQueue)
            {
                m.MarkObjectSent(1000);
            }
            mq.ClearPendingMovementsMapLocked();
        }

        // Subsequent movements for the same view IDs create fresh unsent entries and coalesce into those.
        var move3 = new SelfViewUpdateValue(0x02, true, 0x07, false, 0, false, 0f, 0f, 0f, 2);
        var move4 = new SelfViewUpdateValue(0x04, false, 0, true, 30, false, 0f, 0f, 0f, 2);
        mq.AddOrCoalesceMovement(10, in move3);
        mq.AddOrCoalesceMovement(10, in move4);

        Assert.Equal(3, mq.ObjectMessagesQueue.Count);
        var third = (SequencedMessage)mq.ObjectMessagesQueue[2]!;
        Assert.False(third.isSent);
        Assert.Equal(0x06, third.MovementFlags);
        Assert.Equal(0x07, third.MovementAction);
        Assert.Equal(30, third.MovementYaw);
    }

    [Fact]
    public void MobVisibilityCachePopulatesMobEntryEntityId()
    {
        var mobA = new Mob();
        mobA.setEntityId(420001UL);
        mobA.setDistrict(1);
        mobA.setXPos(100);
        mobA.setZPos(200);
        mobA.setIsSpawned(true);

        var mobB = new Mob();
        mobB.setEntityId(420002UL);
        mobB.setDistrict(2);
        mobB.setXPos(-50);
        mobB.setZPos(75);
        mobB.setIsSpawned(true);

        var list = new ArrayList { mobA, mobB };
        var cache = new WorldThreads.MobVisibilityCache();
        cache.UpdateFromList(list);

        Assert.Equal(420001UL, cache.Entries[0].EntityId);
        Assert.Equal(420002UL, cache.Entries[1].EntityId);
        Assert.Same(mobA, cache.Entries[0].Mob);
        Assert.Same(mobB, cache.Entries[1].Mob);
    }

    [Fact]
    public void TimeUtilsUnixHelpersMatchDateTimeOffsetUtcNow()
    {
        long before = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        uint actual = TimeUtils.getUnixTimeUint32();
        long after = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        Assert.InRange((long)actual, before - 1, after + 1);

        byte[] plusTen = TimeUtils.getUnixTime(10);
        Assert.Equal(4, plusTen.Length);
        uint decoded = BinaryPrimitives.ReadUInt32LittleEndian(plusTen);
        Assert.InRange((long)decoded, before + 9, after + 11);
    }

    [Fact]
    public void DelayedActionsIgnoresNullAndIsolatesThrowingCallbacks()
    {
        DelayedActions.After(0, null!);
        DelayedActions.After(0.01, null!);

        bool secondRan = false;
        DelayedActions.After(0.001, () => throw new InvalidOperationException("simulated delayed fault"));
        DelayedActions.After(0.001, () => secondRan = true);
        DelayedActions.RunDue(TimeUtils.GetSimTimeSeconds() + 10.0);

        Assert.True(secondRan);
    }
}
