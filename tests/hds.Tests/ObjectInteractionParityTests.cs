using System;
using System.Reflection;
using System.Runtime.CompilerServices;
using hds;
using hds.shared;
using Xunit;

namespace hds.Tests;

[Collection("ConcentrationEnvironment")]
public class ObjectInteractionParityTests
{
    private static readonly FieldInfo DataLoaderInstanceField =
        typeof(DataLoader).GetField("Instance", BindingFlags.Static | BindingFlags.NonPublic)!;

    private static WorldClient CreateUnconnectedClient(ushort districtId = 1)
    {
        var client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        client.messageQueue = new MessageQueue();
        client.playerData = new ClientData();
        client.playerData.setCharID(701);
        client.playerData.setDistrictId(districtId);
        client.playerData.setOnWorld(true);
        client.viewMan = new ViewManager();
        client.playerInstance = new PlayerCharacter();
        typeof(WorldClient).GetField("lastFlushTick", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, Environment.TickCount64);
        typeof(WorldClient).GetField("lastUsedTime", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, TimeUtils.getUnixTimeUint32());
        return client;
    }

    [Fact]
    public void TryParseInteractionPacketRejectsNullAndTruncatedBodies()
    {
        Assert.False(ObjectInteractionHandler.TryParseInteractionPacket(null, out _, out _, out _));
        Assert.False(ObjectInteractionHandler.TryParseInteractionPacket(Array.Empty<byte>(), out _, out _, out _));
        Assert.False(ObjectInteractionHandler.TryParseInteractionPacket(new byte[] { 0xeb, 0x01, 0x30, 0x39 }, out _, out _, out _));

        byte[] valid = { 0xeb, 0x01, 0x30, 0x39, 0x00, 0x00 };
        Assert.True(ObjectInteractionHandler.TryParseInteractionPacket(valid, out uint objId, out ushort sector, out byte action));
        Assert.Equal(0x393001ebu, objId);
        Assert.Equal((ushort)0x3930, sector);
        Assert.Equal((byte)0x00, action);
    }

    [Fact]
    public void StaticAndDynamicMalformedPacketsDoNotThrowOrQueueReplies()
    {
        WorldClient previous = Store.currentClient;
        try
        {
            WorldClient client = CreateUnconnectedClient();
            Store.currentClient = client;
            var handler = new ObjectInteractionHandler();

            byte[] empty = Array.Empty<byte>();
            byte[] shortBuf = { 0x01, 0x02, 0x03, 0x04 };
            byte[] nullBuf = null!;

            handler.processObjectStatic(ref empty);
            handler.processObjectStatic(ref shortBuf);
            handler.processObjectStatic(ref nullBuf);
            handler.processObjectDynamic(ref empty);
            handler.processObjectDynamic(ref shortBuf);
            handler.processObjectDynamic(ref nullBuf);

            Assert.Empty(client.messageQueue.RPCMessagesQueue);
            Assert.Empty(client.messageQueue.ObjectMessagesQueue);
        }
        finally
        {
            Store.currentClient = previous;
        }
    }

    [Theory]
    [InlineData(0x00)] // ENVIROMENT (missing static object -> previously threw NullReferenceException / sent modals)
    [InlineData(0x01)] // COLLECTOR (previously sent debug modal)
    [InlineData(0x04)] // HARDLINE_UPLOAD on non-booth (previously ran remote upload)
    [InlineData(0x05)] // HARDLINE_LAEXIT on non-booth (previously sent debug modal + exit prompt)
    [InlineData(0x08)] // HARDLINE_SYNC on non-booth (previously sent debug modal)
    [InlineData(0x7f)] // unknown static action (previously sent debug modal)
    public void StaticNonBoothAndUnhandledActionsEmitNoModalsOrSideEffects(byte action)
    {
        WorldClient previousClient = Store.currentClient;
        object? previousLoader = DataLoaderInstanceField.GetValue(null);
        try
        {
            DataLoaderInstanceField.SetValue(null, DataLoader.CreateEmptyForTesting());
            WorldClient client = CreateUnconnectedClient();
            Store.currentClient = client;
            var handler = new ObjectInteractionHandler();

            // Non-existent static id in district 1: exercises fallback switch cleanly without booth/elevator match.
            byte[] packet = { 0xff, 0xff, 0x30, 0x39, action, 0x00 };
            handler.processObjectStatic(ref packet);

            Assert.Empty(client.messageQueue.RPCMessagesQueue);
            Assert.Empty(client.messageQueue.ObjectMessagesQueue);
        }
        finally
        {
            DataLoaderInstanceField.SetValue(null, previousLoader);
            Store.currentClient = previousClient;
        }
    }

    [Theory]
    [InlineData(0x04)] // dynamic upload on non-booth view (previously bypassed HardlineBooths.IsBooth)
    [InlineData(0x7f)] // unknown dynamic action (previously sent debug modal)
    public void DynamicNonBoothUploadAndUnknownActionEmitNoModalsOrSideEffects(byte action)
    {
        WorldClient previous = Store.currentClient;
        try
        {
            WorldClient client = CreateUnconnectedClient();
            Store.currentClient = client;
            var handler = new ObjectInteractionHandler();

            byte[] packet = { 0x09, 0x00, 0x01, 0x00, action, 0x00 };
            handler.processObjectDynamic(ref packet);

            Assert.Empty(client.messageQueue.RPCMessagesQueue);
            Assert.Empty(client.messageQueue.ObjectMessagesQueue);
        }
        finally
        {
            Store.currentClient = previous;
        }
    }
}
