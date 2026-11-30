using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Runtime.CompilerServices;
using hds;
using hds.shared;
using Xunit;

namespace hds.Tests;

[Collection("DelayedActions")]
public class SubwayLifecycleParityTests
{
    private static void LoadSubwayData()
    {
        string dir = AppContext.BaseDirectory;
        while (!File.Exists(Path.Combine(dir, "data", "subway_network.csv")))
        {
            dir = Path.GetDirectoryName(dir)!;
        }
        SubwayNetwork.Load(Path.Combine(dir, "data", "subway_network.csv"));
        Elevators.Load(Path.Combine(dir, "data", "elevator_panels.csv"));
    }

    private static WorldClient MakeClient(uint charId, uint districtId = 1, double x = 80400, double y = -705, double z = 48500)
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
        c.playerInstance = new PlayerCharacter();
        c.playerInstance.CharacterName.setValue("SubwayTester");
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
    public void SubwayOpenMapRefusesDeadCombatAndLoadingAreaStates()
    {
        LoadSubwayData();
        WorldClient client = MakeClient(89101);
        try
        {
            client.playerData.isDead = true;
            Assert.False(SubwayHandler.OpenMap(client));
            client.playerData.isDead = false;

            client.playerData.duelDeath = true;
            Assert.False(SubwayHandler.OpenMap(client));
            client.playerData.duelDeath = false;

            client.playerData.setDistrictId((uint)MxOLocations.LA);
            Assert.False(SubwayHandler.OpenMap(client));
            client.playerData.setDistrictId(1);

            CombatManager.GetHandler(client).isCombatRunning = true;
            Assert.False(SubwayHandler.OpenMap(client));
            CombatManager.GetHandler(client).isCombatRunning = false;

            Assert.True(SubwayHandler.OpenMap(client));
            var rpcs = DrainRpcs(client);
            Assert.Single(rpcs);
            Assert.Equal(0x81, rpcs[0][0]);
            Assert.Equal(0x3a, rpcs[0][1]);
        }
        finally
        {
            CombatManager.GetHandler(client).isCombatRunning = false;
            SubwayHandler.OnDisconnect(client);
        }
    }

    [Fact]
    public void SubwayWalkAwayAbortsCountdownAndRefusesStalePick()
    {
        LoadSubwayData();
        WorldClient client = MakeClient(89102);
        try
        {
            Assert.True(SubwayHandler.OpenMap(client));
            DrainRpcs(client);

            // Walk 60 m away from Tabor Park (> 40 m MaxStationDistance) before sending 81 3d
            client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(86400, -705, 48500));
            SubwayHandler.OnMapOpen(client);

            var abortRpcs = DrainRpcs(client);
            Assert.Single(abortRpcs);
            Assert.Equal(new byte[] { 0x81, 0x3e, 0x00 }, abortRpcs[0]);

            // Open again at platform, walk away, then try to pick South Vauxton (7 / 2 / 0)
            client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(80400, -705, 48500));
            Assert.True(SubwayHandler.OpenMap(client));
            DrainRpcs(client);

            client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(86400, -705, 48500));
            SubwayHandler.OnPick(client, new byte[] { 7, 0, 2, 0, 0, 0 });
            var pickRpcs = DrainRpcs(client);
            Assert.Single(pickRpcs);
            Assert.Equal(new byte[] { 0x81, 0x3e, 0x00 }, pickRpcs[0]);
            Assert.False(client.playerData.worldChangePending);
        }
        finally
        {
            SubwayHandler.OnDisconnect(client);
        }
    }

    [Fact]
    public void ElevatorGuardsRejectDeadCombatAndWrongDistrictAndMalformedRpcsDoNotThrow()
    {
        LoadSubwayData();
        WorldClient client = MakeClient(89103);
        var panel = new StaticWorldObject
        {
            metrId = 1,
            sectorID = 405,
            mxoStaticId = BitConverter.ToUInt32(StringUtils.hexStringToBytes("b8035019"), 0),
            type = BitConverter.GetBytes(Elevators.PanelGoId)
        };
        WorldClient? prev = Store.currentClient;
        try
        {
            Store.currentClient = client;

            // Dead player cannot open panel
            client.playerData.isDead = true;
            Elevators.OnPanelUsed(client, panel);
            Assert.Empty(DrainRpcs(client));
            client.playerData.isDead = false;

            // Open validly, then move to another district -> stale panel cleared, no ding
            Elevators.OnPanelUsed(client, panel);
            var openRpcs = DrainRpcs(client);
            Assert.Single(openRpcs);
            Assert.Equal(0x81, openRpcs[0][0]);
            Assert.Equal(0x3f, openRpcs[0][1]);

            client.playerData.setDistrictId(2);
            Elevators.OnFloorChosen(client, 2);
            Assert.Empty(DrainRpcs(client));
            Assert.Null(client.playerData.elevatorPanel);
            client.playerData.setDistrictId(1);

            // Malformed short RPCs for 81 40, 81 04, 81 8d, and target change do not throw
            var rpc = new RpcManager();
            byte[] empty = Array.Empty<byte>();
            byte[] one = new byte[] { 0x01 };
            byte[] two = new byte[] { 0x01, 0x00 };
            rpc.HandleRpc((int)RPCRequestHeader.CLIENT_ELEVATOR_FLOOR, ref empty);
            rpc.HandleRpc((int)RPCRequestHeader.CLIENT_ELEVATOR_FLOOR, ref one);
            rpc.HandleRpc((int)RPCRequestHeader.CLIENT_VIEW_TOGGLED, ref one);
            rpc.HandleRpc((int)RPCRequestHeader.CLIENT_SHORTCUT_ADDED, ref two);
            new PlayerHandler().ProcessTargetChange(ref two, client);
        }
        finally
        {
            Store.currentClient = prev;
        }
    }
}
