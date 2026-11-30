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
public class VendorLifecycleParityTests
{
    private static WorldClient MakeClient(uint charId, uint districtId = 1, double x = 23555, double y = 495, double z = 12200)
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
        c.playerInstance.CharacterName.setValue("VendorTester");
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
    public void CanOpenVendorRejectsDeadCombatJackoutLoadingAreaAndOutOfRangeMerchants()
    {
        WorldClient client = MakeClient(89301, districtId: 1, x: 23555, y: 495, z: 12200);
        var merchant = new StaticWorldObject
        {
            metrId = 1,
            mxoStaticId = 0x0d1004d4,
            pos_x = 23555,
            pos_y = 545,
            pos_z = 11995
        };

        try
        {
            // Nearby living, out-of-combat player succeeds
            Assert.True(VendorHandler.CanOpenVendor(client, merchant, out string? refusal));
            Assert.Null(refusal);

            // Dead / duelDeath / jackout / combat / LA / worldChangePending all refused
            client.playerData.isDead = true;
            Assert.False(VendorHandler.CanOpenVendor(client, merchant, out _));
            client.playerData.isDead = false;

            client.playerData.duelDeath = true;
            Assert.False(VendorHandler.CanOpenVendor(client, merchant, out _));
            client.playerData.duelDeath = false;

            client.playerData.isJackoutInProgress = true;
            Assert.False(VendorHandler.CanOpenVendor(client, merchant, out _));
            client.playerData.isJackoutInProgress = false;

            CombatManager.GetHandler(client).isCombatRunning = true;
            Assert.False(VendorHandler.CanOpenVendor(client, merchant, out _));
            CombatManager.GetHandler(client).isCombatRunning = false;

            client.playerData.setDistrictId((uint)MxOLocations.LA);
            Assert.False(VendorHandler.CanOpenVendor(client, merchant, out _));
            client.playerData.setDistrictId(1);

            client.playerData.worldChangePending = true;
            Assert.False(VendorHandler.CanOpenVendor(client, merchant, out _));
            client.playerData.worldChangePending = false;

            // 40 m away (> 15 m MaxOpenHorizontalDistance) -> refused with distance notice
            client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(23555, 495, 16000));
            Assert.False(VendorHandler.CanOpenVendor(client, merchant, out refusal));
            Assert.Equal("Move closer to the vendor to trade.", refusal);
        }
        finally
        {
            CombatManager.GetHandler(client).isCombatRunning = false;
            VendorHandler.ClearSession(client);
        }
    }

    [Fact]
    public void HasSessionInvalidatesOnWalkAwayCombatDeathJackoutAndClose()
    {
        WorldClient client = MakeClient(89302, districtId: 1, x: 23555, y: 495, z: 12200);
        var merchant = new StaticWorldObject
        {
            metrId = 1,
            mxoStaticId = 0x0d1004d4,
            pos_x = 23555,
            pos_y = 545,
            pos_z = 11995
        };
        var vendor = new Vendor(1, 98, new uint[] { 4, 614 });

        WorldClient? prev = Store.currentClient;
        try
        {
            // Deliberately leave Store.currentClient null to verify SendVendorWindow uses `client`, not Store.currentClient
            Store.currentClient = null;
            new ServerPackets().SendVendorWindow(client, vendor, merchant);
            var openRpcs = DrainRpcs(client);
            Assert.Single(openRpcs);
            Assert.Equal(0x81, openRpcs[0][0]);
            Assert.Equal(0x0d, openRpcs[0][1]);
            Assert.True(VendorHandler.HasSession(client));

            // Walk 35 m away (> 25 m MaxSessionHorizontalDistance) -> HasSession invalidates and clears activeVendor
            client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(23555, 495, 15500));
            Assert.False(VendorHandler.HasSession(client));
            Assert.Null(client.playerData.activeVendor);
            Assert.False(client.playerData.activeVendorHasAnchor);

            // Reopen, then verify buy/sell refusal when in combat or after walk-away
            client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(23555, 495, 12200));
            new ServerPackets().SendVendorWindow(client, vendor, merchant);
            DrainRpcs(client);
            Assert.True(VendorHandler.HasSession(client));

            Store.currentClient = client;
            CombatManager.GetHandler(client).isCombatRunning = true;
            byte[] buyReq = new byte[] { 0x04, 0x00, 0x00, 0x00, 0x00 };
            new VendorHandler().processBuyItem(ref buyReq);
            var buyRefusal = DrainRpcs(client);
            Assert.Equal(2, buyRefusal.Count);
            Assert.Contains("Open a vendor before trading.", Encoding.Latin1.GetString(buyRefusal[0]));
            Assert.Equal(new byte[] { 0x81, 0x10, 0x00, 0x00, 0x00, 0x00, 0x00 }, buyRefusal[1]);
            Assert.Null(client.playerData.activeVendor);
            CombatManager.GetHandler(client).isCombatRunning = false;

            // Reopen, then die -> processSellItem refuses and clears session
            new ServerPackets().SendVendorWindow(client, vendor, merchant);
            DrainRpcs(client);
            client.playerData.isDead = true;
            byte[] sellReq = new byte[] { 0x01, 0x0b };
            new VendorHandler().processSellItem(ref sellReq);
            var sellRefusal = DrainRpcs(client);
            Assert.Single(sellRefusal);
            Assert.Contains("Open a vendor before trading.", Encoding.Latin1.GetString(sellRefusal[0]));
            Assert.Null(client.playerData.activeVendor);
            client.playerData.isDead = false;

            // Reopen, then ClearSession clears both vendor and collector
            new ServerPackets().SendVendorWindow(client, vendor, merchant);
            client.playerData.activeCollector = merchant;
            VendorHandler.ClearSession(client);
            Assert.Null(client.playerData.activeVendor);
            Assert.False(client.playerData.activeVendorHasAnchor);
            Assert.Null(client.playerData.activeCollector);
        }
        finally
        {
            CombatManager.GetHandler(client).isCombatRunning = false;
            VendorHandler.ClearSession(client);
            Store.currentClient = prev;
        }
    }
}
