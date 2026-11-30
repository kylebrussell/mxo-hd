using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using hds;
using hds.shared;
using Xunit;

namespace hds.Tests;

[Collection("DelayedActions")]
public class JackoutLifecycleParityTests
{
    private static readonly FieldInfo TradeSessionsField =
        typeof(TradeHandler).GetField("Sessions", BindingFlags.Static | BindingFlags.NonPublic)!;

    private static WorldClient MakeClient(uint charId, string handle, uint districtId = 1)
    {
        var client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        var flags = BindingFlags.Instance | BindingFlags.NonPublic;
        typeof(WorldClient).GetField("lastFlushTick", flags)!.SetValue(client, long.MaxValue);
        typeof(WorldClient).GetField("lastUsedTime", flags)!.SetValue(client, TimeUtils.getUnixTimeUint32());
        typeof(WorldClient).GetField("<TransportFence>k__BackingField", flags)!.SetValue(client, new WorldSendFence());
        client.playerData = new ClientData();
        client.playerData.setCharID(charId);
        client.playerData.setEntityId(0x30000000ul + charId);
        client.playerData.setOnWorld(true);
        client.playerData.setDistrictId(districtId);
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.CharacterName.setValue(handle);
        client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(17000, 495, 2300));
        client.viewMan = new ViewManager();
        client.messageQueue = new MessageQueue();
        client.Alive = true;
        return client;
    }

    private static List<byte[]> DrainRpcs(WorldClient client)
    {
        var list = new List<byte[]>();
        foreach (object item in client.messageQueue.RPCMessagesQueue)
        {
            if (item is SequencedMessage msg && msg.content != null && msg.content.Length > 1)
            {
                int offset = (msg.content[0] & 0x80) != 0 ? 2 : 1;
                if (msg.content.Length > offset)
                    list.Add(msg.content.AsSpan(offset).ToArray());
            }
        }
        client.messageQueue.RPCMessagesQueue.Clear();
        return list;
    }

    private static string ConcatText(IEnumerable<byte[]> rpcs)
    {
        var sb = new StringBuilder();
        foreach (var rpc in rpcs)
            sb.Append(Encoding.Latin1.GetString(rpc));
        return sb.ToString();
    }

    [Fact]
    public void StartEmergencyJackout_AbortsTradeClearsStanceAndInteractiveSessions()
    {
        var client = MakeClient(94301, "JackoutClean");
        TradeHandler.StartBotTrade(client);
        EmoteHandler.SetStance(client, AnimationPackets.StanceSitting, playAnimation: false);
        client.playerData.activeVendor = (Vendor)RuntimeHelpers.GetUninitializedObject(typeof(Vendor));
        client.playerData.activeCollector = new StaticWorldObject();
        client.playerData.elevatorPanel = new StaticWorldObject();
        DrainRpcs(client);
        client.messageQueue.ObjectMessagesQueue.Clear();

        try
        {
            Assert.True(TradeHandler.HasActiveSession(client));
            Assert.Equal(AnimationPackets.StanceSitting, EmoteHandler.Stance(client));

            Assert.True(TeleportHandler.StartEmergencyJackout(client));

            Assert.True(client.playerData.isJackoutInProgress);
            Assert.False(TradeHandler.HasActiveSession(client));
            Assert.Equal(AnimationPackets.StanceStanding, EmoteHandler.Stance(client));
            Assert.Equal(0u, client.playerData.conditionStateFlags & AnimationPackets.SittingFlag);
            Assert.Null(client.playerData.activeVendor);
            Assert.Null(client.playerData.activeCollector);
            Assert.Null(client.playerData.elevatorPanel);

            var rpcs = DrainRpcs(client);
            // StatusCancelled = 0x8e00001b (81 87 1b 00 00 8e ...)
            Assert.Contains(rpcs, r => r.Length >= 6 && r[0] == 0x81 && r[1] == 0x87 && r[2] == 0x1b && r[5] == 0x8e);
            Assert.Contains("Trade cancelled: you are jacking out.", ConcatText(rpcs));
            Assert.Contains(rpcs, r => r.Length == 36 && r[0] == 0x2e && r[1] == 0x07 &&
                BitConverter.ToUInt32(r, 13) == ServerPackets.JackoutStartedStringId);
        }
        finally
        {
            TeleportHandler.CancelEmergencyJackout(client, notify: false);
            TradeHandler.Abort(client, "test cleanup");
            ((System.Collections.IDictionary)TradeSessionsField.GetValue(null)!).Remove(client);
        }
    }

    [Fact]
    public void ProcessHardlineExitRequest_RejectsDeadDuelDeathLaAndTransitions()
    {
        var previousClient = Store.currentClient;
        try
        {
            var client = MakeClient(94302, "ExitReqGuard");
            Store.currentClient = client;
            var handler = new TeleportHandler();

            client.playerData.isDead = true;
            handler.processHardlineExitRequest();
            Assert.False(client.playerData.isJackoutInProgress);
            client.playerData.isDead = false;

            client.playerData.duelDeath = true;
            handler.processHardlineExitRequest();
            Assert.False(client.playerData.isJackoutInProgress);
            client.playerData.duelDeath = false;

            client.playerData.setDistrictId((uint)MxOLocations.LA);
            handler.processHardlineExitRequest();
            Assert.False(client.playerData.isJackoutInProgress);
            client.playerData.setDistrictId(1u);

            client.playerData.worldChangePending = true;
            handler.processHardlineExitRequest();
            Assert.False(client.playerData.isJackoutInProgress);
            client.playerData.worldChangePending = false;
        }
        finally
        {
            Store.currentClient = previousClient;
        }
    }
}
