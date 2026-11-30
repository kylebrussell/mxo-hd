using System;
using System.Collections.Generic;
using System.Data.Common;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using hds;
using hds.databases.interfaces;
using hds.shared;
using Xunit;

namespace hds.Tests;

[Collection("DelayedActions")]
public class ProfileSupportParityTests
{
    private static WorldClient MakeClient(uint charId, bool onWorld = true)
    {
        var c = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        var flags = BindingFlags.Instance | BindingFlags.NonPublic;
        typeof(WorldClient).GetField("lastFlushTick", flags)!.SetValue(c, long.MaxValue);
        typeof(WorldClient).GetField("lastUsedTime", flags)!.SetValue(c, TimeUtils.getUnixTimeUint32());
        typeof(WorldClient).GetField("<TransportFence>k__BackingField", flags)!.SetValue(c, new WorldSendFence());
        c.Alive = true;
        c.playerData = new ClientData();
        c.playerData.setCharID(charId);
        c.playerData.setDistrictId(1);
        c.playerData.setOnWorld(onWorld);
        c.playerData.isBot = true;
        c.playerInstance = new PlayerCharacter();
        c.playerInstance.CharacterName.setValue("ProfileTester" + charId);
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

    private static string ConcatText(IEnumerable<byte[]> rpcs) =>
        string.Join("\n", rpcs.Select(r => Encoding.Latin1.GetString(r)));

    [Fact]
    public void BackgroundAndDetailsGuardWorldChangePendingAndNullDb()
    {
        WorldClient prevClient = Store.currentClient;
        var prevDb = Store.dbManager;
        WorldClient client = MakeClient(89601);
        try
        {
            Store.currentClient = client;
            Store.dbManager = null;

            // worldChangePending silently ignores background get/set and details lookup
            client.playerData.worldChangePending = true;
            var handler = new PlayerHandler();
            byte[] empty = Array.Empty<byte>();
            handler.processGetBackgroundRequest(ref empty);
            handler.ProcessSetBackgroundRequest(ref empty);
            byte[] detailsReq = new byte[] { 0x6e, 0x00, 0x00, 0x00, 0x00, 0x00 };
            handler.ProcessPlayerGetDetails(ref detailsReq);
            Assert.Empty(DrainRpcs(client));

            // Null DB in sendGetBackgroundMessage degrades cleanly to empty 81 95 instead of throwing NRE
            client.playerData.worldChangePending = false;
            handler.processGetBackgroundRequest(ref empty);
            var rpcs = DrainRpcs(client);
            var bg = Assert.Single(rpcs);
            Assert.Equal(0x81, bg[0]);
            Assert.Equal(0x95, bg[1]);
            Assert.Equal(0x05, bg[2]);
            Assert.Equal(1, BitConverter.ToUInt16(bg, 5)); // empty null-terminated string length 1
            Assert.Equal(0, bg[7]);
        }
        finally
        {
            Store.dbManager = prevDb;
            Store.currentClient = prevClient;
        }
    }

    [Fact]
    public void FeaturesRequestAndSupportSnoopPillGuardNullWorldChangeAndNullDb()
    {
        WorldClient prevClient = Store.currentClient;
        var prevDb = Store.dbManager;
        string? prevGm = Environment.GetEnvironmentVariable("MXO_GM_CHARACTER_IDS");
        WorldClient client = MakeClient(89602);
        try
        {
            Store.currentClient = client;
            Store.dbManager = null;
            Environment.SetEnvironmentVariable("MXO_GM_CHARACTER_IDS", "");

            // CLIENT_FEATURES_REQUEST answers 81 49 cleanly
            byte[] empty = Array.Empty<byte>();
            new RpcManager().HandleRpc((int)RPCRequestHeader.CLIENT_FEATURES_REQUEST, ref empty);
            var featRpcs = DrainRpcs(client);
            Assert.Contains(featRpcs, r => r.Length >= 2 && r[0] == 0x81 && r[1] == 0x49);

            // Snoop without GM privilege queues refusal cleanly
            ClientActionsHandler.Snoop(client, 0x157, new byte[7]);
            Assert.Contains("Snoop requires server-granted GM privileges.", ConcatText(DrainRpcs(client)));

            // Support with null DB still answers cleanly without throwing
            byte[] petitionBody = ClientActionRequests.String(ClientActionRequests.Packet(0xb0, 10), 6, "Need help").Skip(2).ToArray();
            ClientActionsHandler.Support(client, 0x1b0, petitionBody);
            var petRpcs = DrainRpcs(client);
            Assert.Contains(petRpcs, r => r.Length >= 2 && r[0] == 0x81 && r[1] == 0xb1);

            ClientActionsHandler.Support(client, 0x1b2, Array.Empty<byte>());
            Assert.Contains(DrainRpcs(client), r => r.Length >= 2 && r[0] == 0x81 && r[1] == 0xb3);

            ClientActionsHandler.Support(client, 0x1b4, BitConverter.GetBytes(77u));
            Assert.Contains(DrainRpcs(client), r => r.Length >= 2 && r[0] == 0x81 && r[1] == 0xb5);

            // worldChangePending silently ignores Support, Snoop, and Pill
            client.playerData.worldChangePending = true;
            ClientActionsHandler.Support(client, 0x1b7, Array.Empty<byte>());
            ClientActionsHandler.Snoop(client, 0x157, new byte[7]);
            ClientActionsHandler.Pill(client, BitConverter.GetBytes((ushort)11));
            Assert.Empty(DrainRpcs(client));

            // Close helpers tolerate null client cleanly
            ClientActionsHandler.CloseCollector(null, new byte[5]);
            ClientActionsHandler.CloseElevator(null, new byte[2]);
            ClientActionsHandler.CloseVendor(null, new byte[] { 0, 0, 0, 0, 1 });
        }
        finally
        {
            Environment.SetEnvironmentVariable("MXO_GM_CHARACTER_IDS", prevGm);
            Store.dbManager = prevDb;
            Store.currentClient = prevClient;
        }
    }
}
