using System;
using System.Buffers.Binary;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using hds;
using hds.shared;
using Xunit;

namespace hds.Tests;

[Collection("DelayedActions")]
public class JumpLifecycleParityTests
{
    private static WorldClient MakeClient(uint charId, string handle, double x = 17000, double z = 2300, uint districtId = 1)
    {
        var client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        var flags = BindingFlags.Instance | BindingFlags.NonPublic;
        typeof(WorldClient).GetField("lastFlushTick", flags)!.SetValue(client, long.MaxValue);
        typeof(WorldClient).GetField("lastUsedTime", flags)!.SetValue(client, TimeUtils.getUnixTimeUint32());
        typeof(WorldClient).GetField("<TransportFence>k__BackingField", flags)!.SetValue(client, new WorldSendFence());
        client.playerData = new ClientData();
        client.playerData.setCharID(charId);
        client.playerData.setEntityId(0x50000000ul + charId);
        client.playerData.setOnWorld(true);
        client.playerData.setDistrictId(districtId);
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.CharacterName.setValue(handle);
        client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(x, 495, z));
        client.viewMan = new ViewManager();
        client.messageQueue = new MessageQueue();
        client.Alive = true;
        return client;
    }

    private static byte[] MakeJumpBody(double x, double y, double z, float peak = 197f, byte isHyperJump = 0, uint sample = 1)
    {
        var body = new byte[39];
        BitConverter.GetBytes(x).CopyTo(body, 0);
        BitConverter.GetBytes(y).CopyTo(body, 8);
        BitConverter.GetBytes(z).CopyTo(body, 16);
        BinaryPrimitives.WriteUInt16LittleEndian(body.AsSpan(24), 0xffff);
        BinaryPrimitives.WriteUInt16LittleEndian(body.AsSpan(26), 0xfffe);
        BinaryPrimitives.WriteUInt16LittleEndian(body.AsSpan(28), 0xfffd);
        BitConverter.GetBytes(peak).CopyTo(body, 30);
        body[34] = isHyperJump;
        BinaryPrimitives.WriteUInt32LittleEndian(body.AsSpan(35), sample);
        return body;
    }

    [Fact]
    public void CanProcessJump_RejectsDeadDuelDeathLaAndTransitions()
    {
        var client = MakeClient(94501, "JumpGuard");
        Assert.True(AbilityHandler.CanProcessJump(client));

        client.playerData.isDead = true;
        Assert.False(AbilityHandler.CanProcessJump(client));
        client.playerData.isDead = false;

        client.playerData.duelDeath = true;
        Assert.False(AbilityHandler.CanProcessJump(client));
        client.playerData.duelDeath = false;

        client.playerData.setDistrictId((uint)MxOLocations.LA);
        Assert.False(AbilityHandler.CanProcessJump(client));
        client.playerData.setDistrictId(1u);

        client.playerData.worldChangePending = true;
        Assert.False(AbilityHandler.CanProcessJump(client));
        client.playerData.worldChangePending = false;

        client.playerData.waitForRPCShutDown = true;
        Assert.False(AbilityHandler.CanProcessJump(client));
        client.playerData.waitForRPCShutDown = false;
    }

    [Fact]
    public void ProcessJump_CancelsEmergencyJackoutAndClearsSittingStance()
    {
        var previousClient = Store.currentClient;
        var client = MakeClient(94502, "JumpCleanup");
        try
        {
            Store.currentClient = client;
            client.playerData.isJackoutInProgress = true;
            client.playerData.jackoutStartTime = 12345u;
            EmoteHandler.SetStance(client, AnimationPackets.StanceSitting, playAnimation: false);
            client.messageQueue.RPCMessagesQueue.Clear();
            client.messageQueue.ObjectMessagesQueue.Clear();

            byte[] body = MakeJumpBody(17100, 495, 2300, peak: 197f, isHyperJump: 0, sample: 42);
            new AbilityHandler().ProcessJump(ref body);

            Assert.False(client.playerData.isJackoutInProgress);
            Assert.Equal(0u, client.playerData.jackoutStartTime);
            Assert.Equal(AnimationPackets.StanceStanding, EmoteHandler.Stance(client));
            Assert.Equal(0u, client.playerData.conditionStateFlags & AnimationPackets.SittingFlag);

            bool hasCancelNotice = client.messageQueue.RPCMessagesQueue
                .OfType<SequencedMessage>()
                .Any(m => m.content != null && m.content.Length == 37 &&
                          m.content[1] == 0x2e && m.content[2] == 0x07 &&
                          BitConverter.ToUInt32(m.content, 14) == ServerPackets.JackoutCancelledStringId);
            Assert.True(hasCancelNotice, "Jumping cancels emergency jackout with retail 0x2e000025 notice");
        }
        finally
        {
            Store.currentClient = previousClient;
            TeleportHandler.CancelEmergencyJackout(client, notify: false);
        }
    }
}
