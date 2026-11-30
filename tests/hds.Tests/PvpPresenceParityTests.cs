using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using hds;
using hds.shared;
using Xunit;

namespace hds.Tests;

[Collection("DelayedActions")]
public class PvpPresenceParityTests
{
    private static WorldClient MakeClient(uint charId, byte level = 10, uint districtId = 1,
        double x = 17000, double y = 495, double z = 2300)
    {
        var c = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        var flags = BindingFlags.Instance | BindingFlags.NonPublic;
        typeof(WorldClient).GetField("lastFlushTick", flags)!.SetValue(c, long.MaxValue);
        typeof(WorldClient).GetField("lastUsedTime", flags)!.SetValue(c, TimeUtils.getUnixTimeUint32());
        typeof(WorldClient).GetField("<TransportFence>k__BackingField", flags)!.SetValue(c, new WorldSendFence());
        c.Alive = true;
        c.playerData = new ClientData();
        c.playerData.setCharID(charId);
        c.playerData.setDistrictId(districtId);
        c.playerData.setOnWorld(true);
        c.playerData.isBot = true; // skip DB writes in isolated unit tests
        c.playerInstance = new PlayerCharacter();
        c.playerInstance.CharacterName.setValue("PresenceTester");
        c.playerInstance.Level.setValue(level);
        c.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(x, y, z));
        c.messageQueue = new MessageQueue();
        return c;
    }

    private static List<byte[]> DrainRpcs(WorldClient client)
    {
        var records = new List<byte[]>();
        foreach (object entry in client.messageQueue.RPCMessagesQueue)
        {
            if (entry is SequencedMessage msg && msg.content != null && msg.content.Length > 1)
            {
                int offset = (msg.content[0] & 0x80) != 0 ? 2 : 1;
                byte[] rpc = new byte[msg.content.Length - offset];
                Array.Copy(msg.content, offset, rpc, 0, rpc.Length);
                records.Add(rpc);
            }
        }
        client.messageQueue.RPCMessagesQueue.Clear();
        return records;
    }

    [Fact]
    public void PvpToggleGuardsDuelTutorialArchiveLoadingAreaAndFlushesNotices()
    {
        var prevCfg = Store.worldConfig;
        WorldClient client = MakeClient(89401, level: 10, districtId: 1);
        try
        {
            var cfg = (WorldConfig)RuntimeHelpers.GetUninitializedObject(typeof(WorldConfig));
            cfg.IsPvpServer = true;
            cfg.PvpMaxSafeLevel = 15;
            Store.worldConfig = cfg;

            // Loading Area -> silently ignored (no flag change, no RPC)
            client.playerData.setDistrictId((uint)MxOLocations.LA);
            PvpFlag.ProcessToggle(client);
            Assert.False(client.playerData.pvpFlag);
            Assert.Empty(DrainRpcs(client));

            // Tutorial (0) -> refused with area notice
            client.playerData.setDistrictId((uint)MxOLocations.TUTORIAL);
            PvpFlag.ProcessToggle(client);
            Assert.False(client.playerData.pvpFlag);
            Assert.Contains("You cannot change your PvP flag in this area.",
                Encoding.Latin1.GetString(Assert.Single(DrainRpcs(client))));

            // District 9 (ModeOff Archive) -> refused with area notice
            client.playerData.setDistrictId(9);
            PvpFlag.ProcessToggle(client);
            Assert.False(client.playerData.pvpFlag);
            Assert.Contains("You cannot change your PvP flag in this area.",
                Encoding.Latin1.GetString(Assert.Single(DrainRpcs(client))));

            // Active duel or duelDeath -> refused with fight notice
            client.playerData.setDistrictId(1);
            client.playerData.duelId = 0x1002;
            PvpFlag.ProcessToggle(client);
            Assert.False(client.playerData.pvpFlag);
            Assert.Contains("You can't change your PvP flag during a fight.",
                Encoding.Latin1.GetString(Assert.Single(DrainRpcs(client))));
            client.playerData.duelId = 0;

            client.playerData.duelDeath = true;
            PvpFlag.ProcessToggle(client);
            Assert.False(client.playerData.pvpFlag);
            Assert.Contains("You can't change your PvP flag during a fight.",
                Encoding.Latin1.GetString(Assert.Single(DrainRpcs(client))));
            client.playerData.duelDeath = false;

            // Above safe level -> always flagged and notice sent even when already flagged
            client.playerInstance.Level.setValue((byte)50);
            client.playerData.pvpFlag = true;
            PvpFlag.ProcessToggle(client);
            Assert.True(client.playerData.pvpFlag);
            Assert.Contains("Above level 15 you are always open to PvP here.",
                Encoding.Latin1.GetString(Assert.Single(DrainRpcs(client))));

            // Below safe level in Mara -> toggles cleanly on and off
            client.playerInstance.Level.setValue((byte)10);
            client.playerData.pvpFlag = false;
            PvpFlag.ProcessToggle(client);
            Assert.True(client.playerData.pvpFlag);
            PvpFlag.ProcessToggle(client);
            Assert.False(client.playerData.pvpFlag);
        }
        finally
        {
            Store.worldConfig = prevCfg;
        }
    }

    [Fact]
    public void AfkGuardsLoadingAreaStuckGuardsActiveDuelAndWhereamiUsesExplicitClient()
    {
        WorldClient client = MakeClient(89402, level: 10, districtId: 1);
        WorldClient? prevClient = Store.currentClient;
        try
        {
            // /afk in Loading Area -> ignored (no self-view object update or chat notice)
            client.playerData.setDistrictId((uint)MxOLocations.LA);
            ClientActionsHandler.Afk(client, new byte[] { 1 });
            Assert.Equal((byte)0, client.playerInstance.AFK.getValue()[0]);
            Assert.Empty(DrainRpcs(client));
            Assert.Empty(client.messageQueue.ObjectMessagesQueue);

            // /afk in world -> sets AFK and notifies
            client.playerData.setDistrictId(1);
            ClientActionsHandler.Afk(client, new byte[] { 1 });
            Assert.Equal((byte)1, client.playerInstance.AFK.getValue()[0]);
            Assert.Contains("You are now away.", Encoding.Latin1.GetString(Assert.Single(DrainRpcs(client))));
            Assert.NotEmpty(client.messageQueue.ObjectMessagesQueue);

            // /stuck while in an active duel -> refused without sending 80 fd Loading Area exit
            client.playerData.duelId = 0x1004;
            ClientActionsHandler.Stuck(client, Array.Empty<byte>(), 1000.0);
            var stuckRpcs = DrainRpcs(client);
            Assert.Single(stuckRpcs);
            Assert.Contains("You cannot use /stuck while in combat.", Encoding.Latin1.GetString(stuckRpcs[0]));
            client.playerData.duelId = 0;

            // sendWhereami writes to explicit client even when Store.currentClient is null
            Store.currentClient = null;
            new ServerPackets().sendWhereami(client,
                NumericalUtils.floatToByteArray(17000f, 1),
                NumericalUtils.floatToByteArray(495f, 1),
                NumericalUtils.floatToByteArray(2300f, 1));
            var whereRpcs = DrainRpcs(client);
            Assert.Single(whereRpcs);
            Assert.Equal(0x81, whereRpcs[0][0]);
            Assert.Equal(0x54, whereRpcs[0][1]);
        }
        finally
        {
            Store.currentClient = prevClient;
            ClientActionsHandler.ClearStuckCooldownsForTesting();
        }
    }
}
