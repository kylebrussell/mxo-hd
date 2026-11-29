using System;
using System.Reflection;
using System.Runtime.CompilerServices;
using hds;
using hds.shared;
using Xunit;

namespace hds.Tests;

public class EmergencyJackoutParityTests
{
    private static WorldClient MakePlayer(uint charId, bool alive = true, bool onWorld = true)
    {
        var client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        client.Alive = alive;
        client.playerData = new ClientData();
        client.messageQueue = new MessageQueue();
        client.playerData.setCharID(charId);
        client.playerData.setOnWorld(onWorld);
        client.playerData.setDistrictId(1u);
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.CharacterName.setValue("JackoutTester" + charId);
        client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(17000, 495, 2300));
        typeof(WorldClient).GetField("lastFlushTick", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, Environment.TickCount64);
        typeof(WorldClient).GetField("lastUsedTime", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(client, TimeUtils.getUnixTimeUint32());
        return client;
    }

    [Fact]
    public void BuildJackoutEffect_MatchesRetail34ByteRecord()
    {
        // Exact retail capture from while_jackout_process:L690:
        // 02 00 03 28 05 c0 00 74 00 10 8a cf ea c5 f8 df ec 44 ac 35 8b 46 65 12 a7 1f 80 80 80 80 80 80 10 01
        float x = BitConverter.ToSingle(new byte[] { 0x8a, 0xcf, 0xea, 0xc5 }, 0);
        float y = BitConverter.ToSingle(new byte[] { 0xf8, 0xdf, 0xec, 0x44 }, 0);
        float z = BitConverter.ToSingle(new byte[] { 0xac, 0x35, 0x8b, 0x46 }, 0);
        uint simMs = 0x1fa71265u;

        byte[] actual = ServerPackets.BuildJackoutEffect(0x05, x, y, z, simMs);
        byte[] expected =
        {
            0x02, 0x00, 0x03, 0x28, 0x05, 0xc0, 0x00, 0x74, 0x00, 0x10,
            0x8a, 0xcf, 0xea, 0xc5, 0xf8, 0xdf, 0xec, 0x44, 0xac, 0x35, 0x8b, 0x46,
            0x65, 0x12, 0xa7, 0x1f,
            0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x10, 0x01
        };

        Assert.Equal(34, actual.Length);
        Assert.Equal(expected, actual);
    }

    [Fact]
    public void BuildJackoutCancelSelf_MatchesRetail11ByteRecord()
    {
        // Exact retail capture from while_jackout_process:L1514:
        // 02 00 02 80 80 80 80 80 80 10 00
        byte[] expected = { 0x02, 0x00, 0x02, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x10, 0x00 };
        byte[] actual = ServerPackets.BuildJackoutCancelSelf();

        Assert.Equal(11, actual.Length);
        Assert.Equal(expected, actual);
    }

    [Fact]
    public void BuildChatStringId_MatchesRetail36ByteSystemNotice()
    {
        byte[] start = ServerPackets.BuildChatStringId(ServerPackets.JackoutStartedStringId);
        byte[] cancel = ServerPackets.BuildChatStringId(ServerPackets.JackoutCancelledStringId);

        Assert.Equal(36, start.Length);
        Assert.Equal(0x2e, start[0]);
        Assert.Equal(0x07, start[1]);
        Assert.Equal(ServerPackets.JackoutStartedStringId, BitConverter.ToUInt32(start, 13));

        Assert.Equal(36, cancel.Length);
        Assert.Equal(0x2e, cancel[0]);
        Assert.Equal(0x07, cancel[1]);
        Assert.Equal(ServerPackets.JackoutCancelledStringId, BitConverter.ToUInt32(cancel, 13));
    }

    [Fact]
    public void BuildJackoutOtherEffect_EncodesWatcherAnimationAndPosition()
    {
        byte[] payload = ServerPackets.BuildJackoutOtherEffect(0x09, 17000f, 495f, 2300f);

        Assert.Equal(21, payload.Length);
        Assert.Equal(new byte[] { 0x01, 0x2a, 0x09, 0xc0, 0x00, 0x74, 0x00, 0x10, 0x00 }, payload[..9]);
        Assert.Equal(17000f, BitConverter.ToSingle(payload, 9));
        Assert.Equal(495f, BitConverter.ToSingle(payload, 13));
        Assert.Equal(2300f, BitConverter.ToSingle(payload, 17));
    }

    [Fact]
    public void CancelEmergencyJackout_ClearsStateQueuesCancelRecordsOnceAndHonorsNotifyFlag()
    {
        var client = MakePlayer(10);
        client.playerData.isJackoutInProgress = true;
        client.playerData.jackoutStartTime = 123456;

        Assert.True(TeleportHandler.CancelEmergencyJackout(client, notify: true));
        Assert.False(client.playerData.isJackoutInProgress);
        Assert.Equal(0u, client.playerData.jackoutStartTime);
        Assert.Single(client.messageQueue.ObjectMessagesQueue);
        Assert.Single(client.messageQueue.RPCMessagesQueue);
        Assert.Equal(ServerPackets.BuildJackoutCancelSelf(), ((SequencedMessage)client.messageQueue.ObjectMessagesQueue[0]!).content);
        byte[] queuedRpc = ((SequencedMessage)client.messageQueue.RPCMessagesQueue[0]!).content;
        Assert.Equal((byte)36, queuedRpc[0]);
        Assert.Equal(ServerPackets.BuildChatStringId(ServerPackets.JackoutCancelledStringId), queuedRpc[1..]);

        // Second cancel is an idempotent no-op.
        Assert.False(TeleportHandler.CancelEmergencyJackout(client, notify: true));
        Assert.Single(client.messageQueue.ObjectMessagesQueue);
        Assert.Single(client.messageQueue.RPCMessagesQueue);

        // Silent cancel clears state without queueing records.
        var silent = MakePlayer(11);
        silent.playerData.isJackoutInProgress = true;
        silent.playerData.jackoutStartTime = 654321;
        Assert.True(TeleportHandler.CancelEmergencyJackout(silent, notify: false));
        Assert.False(silent.playerData.isJackoutInProgress);
        Assert.Equal(0u, silent.playerData.jackoutStartTime);
        Assert.Empty(silent.messageQueue.ObjectMessagesQueue);
        Assert.Empty(silent.messageQueue.RPCMessagesQueue);
    }

    [Fact]
    public void ProcessHardlineExitConfirm_RejectsEmptyDeadLaAndDuplicateEmergencyJackout()
    {
        var previousClient = Store.currentClient;
        try
        {
            var handler = new TeleportHandler();

            // Empty payload does not throw.
            var client = MakePlayer(20);
            Store.currentClient = client;
            byte[] empty = Array.Empty<byte>();
            handler.processHardlineExitConfirm(ref empty);
            Assert.False(client.playerData.isJackoutInProgress);

            // Dead player cannot start emergency jackout.
            client.playerData.isDead = true;
            byte[] emergency = { 0x02 };
            handler.processHardlineExitConfirm(ref emergency);
            Assert.False(client.playerData.isJackoutInProgress);
            client.playerData.isDead = false;

            // Player in Loading Area cannot start emergency jackout.
            client.playerData.setDistrictId((uint)MxOLocations.LA);
            handler.processHardlineExitConfirm(ref emergency);
            Assert.False(client.playerData.isJackoutInProgress);
            client.playerData.setDistrictId(1u);

            // Duplicate request while already jacking out is ignored (no second message queued).
            client.playerData.isJackoutInProgress = true;
            client.playerData.jackoutStartTime = 999999;
            handler.processHardlineExitConfirm(ref emergency);
            Assert.Equal(999999u, client.playerData.jackoutStartTime);
            Assert.Empty(client.messageQueue.ObjectMessagesQueue);
            Assert.Empty(client.messageQueue.RPCMessagesQueue);
        }
        finally
        {
            Store.currentClient = previousClient;
        }
    }
}
