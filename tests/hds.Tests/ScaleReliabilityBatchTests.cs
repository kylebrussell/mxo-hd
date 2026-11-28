using System;
using System.Buffers.Binary;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Runtime.CompilerServices;
using hds;
using hds.shared;

namespace hds.Tests;

[Collection("ConcentrationEnvironment")]
public class ScaleReliabilityBatchTests : IDisposable
{
    private readonly Dictionary<string, WorldClient> oldClients = WorldServer.Clients;
    private readonly WorldServer oldWorld = Store.world;
    private readonly bool oldObjectResend = SequencedMessage.ObjectResendEnabled;

    public ScaleReliabilityBatchTests()
    {
        WorldServer.Clients = new Dictionary<string, WorldClient>();
    }

    public void Dispose()
    {
        WorldServer.Clients = oldClients;
        Store.world = oldWorld;
        SequencedMessage.ObjectResendEnabled = oldObjectResend;
    }

    private static void SetField(object target, string field, object? value) =>
        target.GetType().GetField(field, BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(target, value);

    private static WorldClient MakeClient(uint charId, ulong entityId, bool isBot = true)
    {
        var c = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        c.Alive = true;
        SetField(c, "lastUsedTime", TimeUtils.getUnixTimeUint32());
        SetField(c, "processLock", new object());
        SetField(c, "receivedPackets", new Queue<byte[]>());
        SetField(c, "flushLock", new object());
        SetField(c, "lastFlushTick", 0L);
        SetField(c, "<TransportFence>k__BackingField", new WorldSendFence());
        SetField(c, "<IsBot>k__BackingField", isBot);
        SetField(c, "cypher", new WorldEncryption(new byte[16]));
        c.playerData = new ClientData();
        c.playerData.setCharID(charId);
        c.playerData.setEntityId(entityId);
        c.playerData.setDistrictId(1);
        c.playerData.setOnWorld(true);
        c.playerInstance = new PlayerCharacter();
        c.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(100, 1000, 200));
        c.messageQueue = new MessageQueue();
        c.viewMan = new ViewManager();
        return c;
    }

    [Fact]
    public void CleanNakPacketsEvictsSentOneShotObjectMessagesButRetainsUnsentAndReliable()
    {
        SequencedMessage.ObjectResendEnabled = false;
        WorldClient client = MakeClient(1001, 5001);

        // 1) Sent one-shot movement message (sendCounter == 1)
        var move = new SelfViewUpdateValue(
            flags: 0x0E, hasAction: true, action: 0x05, hasYaw: true, yaw: 12,
            hasPosition: true, x: 1f, y: 2f, z: 3f, end: 15);
        client.messageQueue.AddOrCoalesceMovement(42, in move);
        var sentOneShot = (SequencedMessage)client.messageQueue.ObjectMessagesQueue[0]!;
        sentOneShot.isSent = true;
        sentOneShot.sendCounter = 1;
        client.messageQueue.OnObjectMessageSentLocked(sentOneShot);

        // 2) Unsent one-shot object message (sendCounter == 0)
        var unsentOneShot = new SequencedMessage(new byte[] { 0x01, 0x02, 0x03 });
        client.messageQueue.ObjectMessagesQueue.Add(unsentOneShot);

        // 3) Sent ReliableObject message below MaxReliableObjectSends
        var reliable = new SequencedMessage(new byte[] { 0x04, 0x05, 0x06 })
        {
            ReliableObject = true,
            isSent = true,
            sendCounter = 2
        };
        client.messageQueue.ObjectMessagesQueue.Add(reliable);
        client.messageQueue.ReliableObjectCount = 1;

        MethodInfo cleanNak = typeof(WorldClient).GetMethod("CleanNakPackets", BindingFlags.Instance | BindingFlags.NonPublic)!;
        cleanNak.Invoke(client, null);

        Assert.Equal(2, client.messageQueue.ObjectMessagesQueue.Count);
        Assert.Same(unsentOneShot, client.messageQueue.ObjectMessagesQueue[0]);
        Assert.Same(reliable, client.messageQueue.ObjectMessagesQueue[1]);
        Assert.Equal(1, client.messageQueue.ReliableObjectCount);

        // When ObjectResendEnabled is true, sendCounter == 1 is retained until MaxObjectSends.
        SequencedMessage.ObjectResendEnabled = true;
        unsentOneShot.isSent = true;
        unsentOneShot.sendCounter = 1;
        cleanNak.Invoke(client, null);
        Assert.Equal(2, client.messageQueue.ObjectMessagesQueue.Count);
    }

    [Fact]
    public void MessageQueueReceiptTrackingSurvivesZeroToActiveToZeroTransitions()
    {
        var mq = new MessageQueue();

        // Dispatching with 0 active receipts still advances the monotonic sequence tracker without error.
        mq.RecordDispatchedReceipts(10, new List<SequencedMessage>());

        var firstReceipt = new ObjectMessageReceipt();
        mq.AddTrackedObject(new byte[] { 0x01, 0x02 }, firstReceipt);
        var firstMsg = (SequencedMessage)mq.ObjectMessagesQueue[0]!;
        mq.RecordDispatchedReceipts(100, new List<SequencedMessage> { firstMsg });
        Assert.False(firstReceipt.Received);

        var ack100 = new SequencedMessage.AckWindow(100, 0x0001);
        mq.ObserveObjectReceipts(in ack100);
        Assert.True(firstReceipt.Received);

        // Back at 0 active receipts: sequence advances to 200; repeating 200 on a new receipt must not register,
        // while advancing to 201 registers and completes on ack.
        mq.RecordDispatchedReceipts(200, new List<SequencedMessage>());

        var secondReceipt = new ObjectMessageReceipt();
        SequencedMessage secondMsg = mq.AddReliableObject(new byte[] { 0x03, 0x04 }, 1, 1, receipt: secondReceipt);
        mq.RecordDispatchedReceipts(200, new List<SequencedMessage> { secondMsg });
        var ack200 = new SequencedMessage.AckWindow(200, 0x0001);
        mq.ObserveObjectReceipts(in ack200);
        Assert.False(secondReceipt.Received);

        mq.RecordDispatchedReceipts(201, new List<SequencedMessage> { secondMsg });
        var ack201 = new SequencedMessage.AckWindow(201, 0x0001);
        mq.ObserveObjectReceipts(in ack201);
        Assert.True(secondReceipt.Received);
    }

    [Fact]
    public void SelfViewEntryTryParseValueMatchesTryParseAndProducesIdenticalWireBytes()
    {
        // Case 1: subview=0x01 (PartState), flags=0x0E (action|yaw|pos) + fields
        byte[] full = new byte[1 + 1 + 1 + 1 + 12];
        full[0] = SelfViewEntry.PartState;
        full[1] = 0x0E; // action(2) | yaw(4) | pos(8)
        full[2] = 0x17; // action
        full[3] = 0x8A; // yaw
        BinaryPrimitives.WriteSingleLittleEndian(full.AsSpan(4, 4), 123.5f);
        BinaryPrimitives.WriteSingleLittleEndian(full.AsSpan(8, 4), 1005.25f);
        BinaryPrimitives.WriteSingleLittleEndian(full.AsSpan(12, 4), -456.75f);

        Assert.True(SelfViewEntry.TryParse(full, 0, out SelfViewEntry parsedRef, out string failRef));
        Assert.True(SelfViewEntry.TryParseValue(full, 0, out SelfViewEntryValue parsedVal, out string failVal));
        Assert.Null(failRef);
        Assert.Null(failVal);
        Assert.Equal(parsedRef.SubView, parsedVal.SubView);
        Assert.Equal(parsedRef.Start, parsedVal.Start);
        Assert.Equal(parsedRef.End, parsedVal.End);
        Assert.NotNull(parsedRef.State);
        Assert.True(parsedVal.HasState);
        Assert.Equal(parsedRef.State.Flags, parsedVal.State.Flags);
        Assert.Equal(parsedRef.State.Action, parsedVal.State.HasAction ? (byte?)parsedVal.State.Action : null);
        Assert.Equal(parsedRef.State.Yaw, parsedVal.State.HasYaw ? (byte?)parsedVal.State.Yaw : null);
        Assert.Equal(parsedRef.State.HasPosition, parsedVal.State.HasPosition);
        Assert.Equal(parsedRef.State.X, parsedVal.State.X);
        Assert.Equal(parsedRef.State.Y, parsedVal.State.Y);
        Assert.Equal(parsedRef.State.Z, parsedVal.State.Z);

        // Coalesced wire bytes must be byte-for-byte identical between reference and value overloads.
        var mqRef = new MessageQueue();
        var mqVal = new MessageQueue();
        mqRef.AddOrCoalesceMovement(77, parsedRef.State, parsedRef.State.ToForwardedUpdate(full));
        mqVal.AddOrCoalesceMovement(77, in parsedVal.State);
        var msgRef = (SequencedMessage)mqRef.ObjectMessagesQueue[0]!;
        var msgVal = (SequencedMessage)mqVal.ObjectMessagesQueue[0]!;
        Assert.Equal(msgRef.content, msgVal.content);

        // Case 2: action-only update coalesced on top of yaw+pos
        byte[] actionOnly = { SelfViewEntry.PartState, SelfViewUpdate.FlagAction, 0x22 };
        Assert.True(SelfViewEntry.TryParse(actionOnly, 0, out SelfViewEntry actRef, out _));
        Assert.True(SelfViewEntry.TryParseValue(actionOnly, 0, out SelfViewEntryValue actVal, out _));
        mqRef.AddOrCoalesceMovement(77, actRef.State, actRef.State.ToForwardedUpdate(actionOnly));
        mqVal.AddOrCoalesceMovement(77, in actVal.State);
        Assert.Single(mqRef.ObjectMessagesQueue);
        Assert.Single(mqVal.ObjectMessagesQueue);
        Assert.Equal(
            ((SequencedMessage)mqRef.ObjectMessagesQueue[0]!).content,
            ((SequencedMessage)mqVal.ObjectMessagesQueue[0]!).content);

        // Case 3: malformed / truncated inputs must be rejected identically
        foreach (byte[] bad in new[]
        {
            Array.Empty<byte>(),
            new byte[] { SelfViewEntry.PartState },
            new byte[] { SelfViewEntry.PartState, SelfViewUpdate.FlagPosition, 0x01, 0x02 },
            new byte[] { SelfViewEntry.PartState, SelfViewUpdate.FlagAction, 0x01, 0x99 }
        })
        {
            Assert.False(SelfViewEntry.TryParse(bad, 0, out _, out _));
            Assert.False(SelfViewEntry.TryParseValue(bad, 0, out _, out _));
        }
    }

    [Fact]
    public void MobUpdateAnimationEncodesExact16BytePayloadAndHonorsRecipientsOverride()
    {
        Store.world = (WorldServer)RuntimeHelpers.GetUninitializedObject(typeof(WorldServer));
        var mob = new Mob();
        mob.setEntityId(900123UL);
        mob.setDistrict(1);
        mob.setXPos(12.5);
        mob.setYPos(1000.25);
        mob.setZPos(-34.75);
        mob.setRotation(0x42);

        WorldClient recipient = MakeClient(2001, 6001, isBot: false);
        WorldClient excluded = MakeClient(2002, 6002, isBot: false);

        ClientView viewA = recipient.viewMan.addView(mob.getEntityId(), 599);
        viewA.viewCreated = true;
        ClientView viewB = excluded.viewMan.addView(mob.getEntityId(), 599);
        viewB.viewCreated = true;

        WorldServer.Clients["a"] = recipient;
        WorldServer.Clients["b"] = excluded;

        mob.updateAnimation((byte)Mob.Animations.WALK, new List<WorldClient> { recipient });

        Assert.Single(recipient.messageQueue.ObjectMessagesQueue);
        Assert.Empty(excluded.messageQueue.ObjectMessagesQueue);

        byte[] content = ((SequencedMessage)recipient.messageQueue.ObjectMessagesQueue[0]!).content;
        Assert.Equal(18, content.Length); // 2-byte viewId + 16-byte 02 0e packet
        Assert.Equal(viewA.ViewID, BinaryPrimitives.ReadUInt16LittleEndian(content.AsSpan(0, 2)));
        Assert.Equal(0x02, content[2]);
        Assert.Equal(0x0E, content[3]);
        Assert.Equal((byte)Mob.Animations.WALK, content[4]);
        Assert.Equal(0x42, content[5]);
        Assert.Equal(12.5f, BinaryPrimitives.ReadSingleLittleEndian(content.AsSpan(6, 4)));
        Assert.Equal(1000.25f, BinaryPrimitives.ReadSingleLittleEndian(content.AsSpan(10, 4)));
        Assert.Equal(-34.75f, BinaryPrimitives.ReadSingleLittleEndian(content.AsSpan(14, 4)));
    }

    [Fact]
    public void MobMotionStepPrimitiveOverloadMatchesArrayOverloadAndRejectsInvalidInputs()
    {
        string root = AppContext.BaseDirectory;
        while (!File.Exists(Path.Combine(root, "data", "sector_properties.csv")))
        {
            root = Path.GetDirectoryName(root)!;
        }
        SectorProperties.Load(Path.Combine(root, "data", "sector_properties.csv"));
        NavMesh.UseDirectory(Path.Combine(root, "data", "navmesh"));

        Assert.False(MobMotion.Step(1, double.NaN, 0, 0, 10, 0, 10, 0.5, MobMotion.WalkSpeed, out _));
        Assert.False(MobMotion.Step(1, 0, 0, 0, double.PositiveInfinity, 0, 10, 0.5, MobMotion.WalkSpeed, out _));
        Assert.False(MobMotion.Step(1, 0, 0, 0, 10, 0, 10, 0, MobMotion.WalkSpeed, out _));
        Assert.False(MobMotion.Step(1, 0, 0, 0, 10, 0, 10, 0.5, -1, out _));
        Assert.False(MobMotion.Step(1, 0, 0, 0, 10, 200, 10, 0.5, MobMotion.WalkSpeed, out _));

        double[] from = { -26000, 1300, -56000 };
        double[] to = { -25800, 1300, -56000 };
        bool okArr = MobMotion.Step(1, from, to, 0.5, MobMotion.WalkSpeed, out NavPoint nextArr);
        bool okPrim = MobMotion.Step(1, from[0], from[1], from[2], to[0], to[1], to[2], 0.5, MobMotion.WalkSpeed, out NavPoint nextPrim);
        Assert.Equal(okArr, okPrim);
        Assert.Equal(nextArr.x, nextPrim.x);
        Assert.Equal(nextArr.y, nextPrim.y);
        Assert.Equal(nextArr.z, nextPrim.z);
    }

    [Theory]
    [InlineData((ushort)1, 0u)]
    [InlineData((ushort)1, 9u)]
    [InlineData((ushort)1, 10u)]
    [InlineData((ushort)25, 123456u)]
    [InlineData((ushort)65535, uint.MaxValue)]
    public void CombineDecimalEntityIdMatchesStringConcatParse(ushort metrId, uint staticId)
    {
        ulong expected = ulong.Parse("" + metrId + "" + staticId);
        Assert.Equal(expected, WorldThreads.CombineDecimalEntityId(metrId, staticId));
    }

    [Fact]
    public void SteadyStateContactSubwayAndStaticCachesInvalidateOnMoveViewClearAndDisconnect()
    {
        WorldClient client = MakeClient(3001, 7001);
        var samples = new[]
        {
            new WorldThreads.PlayerSample
            {
                Client = client,
                Eligible = true,
                District = 1,
                X = 100.0,
                Z = 200.0,
                Entity = 7001UL,
                Goid = 599
            }
        };

        MissionContactNpcs.CheckViews(samples, 1);
        Assert.True(client.HasContactsCache);
        long verAfterFirst = client.LastContactsViewVersion;

        // Repeat pass at same coords/district/version keeps cache valid.
        MissionContactNpcs.CheckViews(samples, 1);
        Assert.True(client.HasContactsCache);
        Assert.Equal(verAfterFirst, client.LastContactsViewVersion);

        // Moving updates cached coords.
        samples[0].X = 150.0;
        MissionContactNpcs.CheckViews(samples, 1);
        Assert.True(client.HasContactsCache);
        Assert.Equal(150.0, client.LastContactsX);

        // External view mutation invalidates cache and refreshes stored version on next pass.
        client.viewMan.addView(999999UL, 599);
        Assert.NotEqual(client.LastContactsViewVersion, client.viewMan.VersionLockFree);
        MissionContactNpcs.CheckViews(samples, 1);
        Assert.Equal(client.viewMan.VersionLockFree, client.LastContactsViewVersion);

        // Becoming ineligible clears cache.
        samples[0].Eligible = false;
        MissionContactNpcs.CheckViews(samples, 1);
        Assert.False(client.HasContactsCache);

        // CleanupOnDisconnect clears all steady-state caches.
        client.HasStaticObjectsCache = true;
        client.HasSubwaysCache = true;
        client.HasContactsCache = true;
        client.LastContactsTableRef = new object();
        client.CleanupOnDisconnect();
        Assert.False(client.HasStaticObjectsCache);
        Assert.False(client.HasSubwaysCache);
        Assert.False(client.HasContactsCache);
        Assert.Null(client.LastContactsTableRef);
    }
}
