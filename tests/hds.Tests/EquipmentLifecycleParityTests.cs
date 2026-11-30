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
public class EquipmentLifecycleParityTests
{
    private static WorldClient MakeClient(uint charId)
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
        c.playerData.setOnWorld(true);
        c.playerData.isBot = true;
        c.playerInstance = new PlayerCharacter();
        c.playerInstance.CharacterName.setValue("EquipTester" + charId);
        c.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(17000, 495, 2300));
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

    private static void RegisterActiveTrade(WorldClient a, WorldClient b)
    {
        var sessionsField = typeof(TradeHandler).GetField("Sessions", BindingFlags.Static | BindingFlags.NonPublic)!;
        var countField = typeof(TradeHandler).GetField("activeSessionCount", BindingFlags.Static | BindingFlags.NonPublic)!;
        var lockField = typeof(TradeHandler).GetField("TradeLock", BindingFlags.Static | BindingFlags.NonPublic)!;
        object sync = lockField.GetValue(null)!;
        var sessions = (Dictionary<WorldClient, TradeSession>)sessionsField.GetValue(null)!;
        lock (sync)
        {
            var session = new TradeSession(a, b);
            sessions[a] = session;
            sessions[b] = session;
            countField.SetValue(null, sessions.Count);
        }
    }

    private static void ClearTrade(WorldClient a, WorldClient b)
    {
        var sessionsField = typeof(TradeHandler).GetField("Sessions", BindingFlags.Static | BindingFlags.NonPublic)!;
        var countField = typeof(TradeHandler).GetField("activeSessionCount", BindingFlags.Static | BindingFlags.NonPublic)!;
        var lockField = typeof(TradeHandler).GetField("TradeLock", BindingFlags.Static | BindingFlags.NonPublic)!;
        object sync = lockField.GetValue(null)!;
        var sessions = (Dictionary<WorldClient, TradeSession>)sessionsField.GetValue(null)!;
        lock (sync)
        {
            sessions.Remove(a);
            sessions.Remove(b);
            countField.SetValue(null, sessions.Count);
        }
    }

    [Fact]
    public void ActiveTradeBlocksMountAndUnmountWithSnapBack()
    {
        WorldClient prev = Store.currentClient;
        WorldClient a = MakeClient(89701);
        WorldClient b = MakeClient(89702);
        try
        {
            RegisterActiveTrade(a, b);
            Store.currentClient = a;
            var handler = new InventoryHandler();

            // Mount (equip weapon from slot 11 -> 0x69) refused with 65 0b 00 0b 00 snap-back
            byte[] mountReq = new byte[] { 0x0b, 0x69 };
            handler.processMountItem(ref mountReq);
            var mountRpcs = DrainRpcs(a);
            Assert.Contains("You cannot move inventory items while trading.", ConcatText(mountRpcs));
            Assert.Contains(mountRpcs, r => r.Length >= 5 && r[0] == 0x65 && BitConverter.ToUInt16(r, 1) == 11 && BitConverter.ToUInt16(r, 3) == 11);

            // Unmount (unequip weapon from 0x69 -> slot 11) refused with 65 69 00 69 00 snap-back
            byte[] unmountReq = new byte[] { 0x69, 0x0b };
            handler.processUnmountItem(ref unmountReq);
            var unmountRpcs = DrainRpcs(a);
            Assert.Contains("You cannot move inventory items while trading.", ConcatText(unmountRpcs));
            Assert.Contains(unmountRpcs, r => r.Length >= 5 && r[0] == 0x65 && BitConverter.ToUInt16(r, 1) == 0x69 && BitConverter.ToUInt16(r, 3) == 0x69);
        }
        finally
        {
            ClearTrade(a, b);
            Store.currentClient = prev;
        }
    }

    [Fact]
    public void DeadDuelDeathJackoutAndWorldChangePendingGuardMountAndUnmount()
    {
        WorldClient prev = Store.currentClient;
        WorldClient client = MakeClient(89703);
        try
        {
            Store.currentClient = client;
            var handler = new InventoryHandler();
            byte[] mountReq = new byte[] { 0x0b, 0x69 };
            byte[] unmountReq = new byte[] { 0x69, 0x0b };

            // Dead blocks mount and unmount
            client.playerData.isDead = true;
            handler.processMountItem(ref mountReq);
            Assert.Contains("You cannot move inventory items right now.", ConcatText(DrainRpcs(client)));
            handler.processUnmountItem(ref unmountReq);
            Assert.Contains("You cannot move inventory items right now.", ConcatText(DrainRpcs(client)));
            client.playerData.isDead = false;

            // Duel death blocks mount and unmount
            client.playerData.duelDeath = true;
            handler.processMountItem(ref mountReq);
            Assert.Contains("You cannot move inventory items right now.", ConcatText(DrainRpcs(client)));
            handler.processUnmountItem(ref unmountReq);
            Assert.Contains("You cannot move inventory items right now.", ConcatText(DrainRpcs(client)));
            client.playerData.duelDeath = false;

            // Jackout blocks mount and unmount
            client.playerData.isJackoutInProgress = true;
            handler.processMountItem(ref mountReq);
            Assert.Contains("You cannot move inventory items right now.", ConcatText(DrainRpcs(client)));
            handler.processUnmountItem(ref unmountReq);
            Assert.Contains("You cannot move inventory items right now.", ConcatText(DrainRpcs(client)));
            client.playerData.isJackoutInProgress = false;

            // worldChangePending silently ignores mount and unmount
            client.playerData.worldChangePending = true;
            handler.processMountItem(ref mountReq);
            handler.processUnmountItem(ref unmountReq);
            Assert.Empty(DrainRpcs(client));
            client.playerData.worldChangePending = false;

            // Null currentClient safely no-ops
            Store.currentClient = null;
            handler.processMountItem(ref mountReq);
            handler.processUnmountItem(ref unmountReq);
        }
        finally
        {
            Store.currentClient = prev;
        }
    }
}
