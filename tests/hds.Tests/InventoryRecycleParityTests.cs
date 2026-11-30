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
public class InventoryRecycleParityTests
{
    private static WorldClient MakeClient(uint charId, uint districtId = 1, bool onWorld = true)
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
        c.playerData.setOnWorld(onWorld);
        c.playerData.setInfo(1000);
        c.playerData.isBot = true;
        c.playerInstance = new PlayerCharacter();
        c.playerInstance.CharacterName.setValue("RecycleTester" + charId);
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
    public void ActiveTradeBlocksBagRecycleMoveSplitAndMerge()
    {
        WorldClient prev = Store.currentClient;
        WorldClient a = MakeClient(89501);
        WorldClient b = MakeClient(89502);
        try
        {
            RegisterActiveTrade(a, b);
            Assert.True(TradeHandler.HasActiveSession(a));
            Assert.True(TradeHandler.HasActiveSession(b));

            Store.currentClient = a;
            var handler = new InventoryHandler();

            // Bag recycle refused while trading
            byte[] recyclePacket = new byte[] { 0x0b, 0x00, 0x01, 0x01 };
            handler.processItemDelete(ref recyclePacket);
            var recycleRpcs = DrainRpcs(a);
            Assert.Contains("You cannot recycle items while trading.", ConcatText(recycleRpcs));

            // Bag move refused while trading with snap-back 65 (source -> source)
            byte[] movePacket = new byte[] { 0x0b, 0x00, 0x0c, 0x00 };
            handler.processItemMove(ref movePacket);
            var moveRpcs = DrainRpcs(a);
            Assert.Contains("You cannot move inventory items while trading.", ConcatText(moveRpcs));
            Assert.Contains(moveRpcs, r => r.Length >= 5 && r[0] == 0x65 && BitConverter.ToUInt16(r, 1) == 11 && BitConverter.ToUInt16(r, 3) == 11);

            // Bag split refused while trading
            StackHandler.ProcessSplit(a, new byte[] { 0x0c, 0x0d, 0x02, 0x00, 0x00, 0x00, 0x00 });
            Assert.Contains("You cannot split or merge inventory stacks while trading.", ConcatText(DrainRpcs(a)));

            // Bag merge refused while trading
            StackHandler.ProcessMerge(a, new byte[] { 0x0c, 0x00, 0x0d, 0x00, 0x00 });
            Assert.Contains("You cannot split or merge inventory stacks while trading.", ConcatText(DrainRpcs(a)));
        }
        finally
        {
            ClearTrade(a, b);
            Store.currentClient = prev;
        }
    }

    [Fact]
    public void DeadDuelDeathJackoutAndCombatStatesGuardRecycleAndAllowCombatSlotMove()
    {
        WorldClient prev = Store.currentClient;
        WorldClient client = MakeClient(89503);
        try
        {
            Store.currentClient = client;
            var handler = new InventoryHandler();
            byte[] recyclePacket = new byte[] { 0x0b, 0x00, 0x01, 0x01 };
            byte[] movePacket = new byte[] { 0x0b, 0x00, 0x0c, 0x00 };

            // Dead blocks recycle, move, split, merge
            client.playerData.isDead = true;
            handler.processItemDelete(ref recyclePacket);
            Assert.Contains("You cannot recycle items right now.", ConcatText(DrainRpcs(client)));
            handler.processItemMove(ref movePacket);
            Assert.Contains("You cannot move inventory items right now.", ConcatText(DrainRpcs(client)));
            StackHandler.ProcessSplit(client, new byte[] { 0x0c, 0x0d, 0x02, 0x00, 0x00, 0x00, 0x00 });
            Assert.Contains("You cannot split or merge inventory stacks right now.", ConcatText(DrainRpcs(client)));
            client.playerData.isDead = false;

            // Duel death blocks recycle
            client.playerData.duelDeath = true;
            handler.processItemDelete(ref recyclePacket);
            Assert.Contains("You cannot recycle items right now.", ConcatText(DrainRpcs(client)));
            client.playerData.duelDeath = false;

            // Jackout blocks recycle and move
            client.playerData.isJackoutInProgress = true;
            handler.processItemDelete(ref recyclePacket);
            Assert.Contains("You cannot recycle items right now.", ConcatText(DrainRpcs(client)));
            handler.processItemMove(ref movePacket);
            Assert.Contains("You cannot move inventory items right now.", ConcatText(DrainRpcs(client)));
            client.playerData.isJackoutInProgress = false;

            // Active combat blocks recycle, but does NOT block slot move (weapon swapping in combat)
            CombatManager.GetHandler(client).isCombatRunning = true;
            handler.processItemDelete(ref recyclePacket);
            Assert.Contains("You cannot recycle items right now.", ConcatText(DrainRpcs(client)));
            Assert.Null(InventoryHandler.GetInventoryMutationRefusal(client, isRecycle: false));
            CombatManager.GetHandler(client).isCombatRunning = false;

            // World change pending silently ignores recycle, move, split, merge
            client.playerData.worldChangePending = true;
            handler.processItemDelete(ref recyclePacket);
            handler.processItemMove(ref movePacket);
            StackHandler.ProcessSplit(client, new byte[] { 0x0c, 0x0d, 0x02, 0x00, 0x00, 0x00, 0x00 });
            StackHandler.ProcessMerge(client, new byte[] { 0x0c, 0x00, 0x0d, 0x00, 0x00 });
            Assert.Empty(DrainRpcs(client));
        }
        finally
        {
            CombatManager.RemoveClient(client);
            Store.currentClient = prev;
        }
    }

    [Fact]
    public void NonRecycleFlagMissionSlotAndStorageRecycleOutsideLaRefuseCleanly()
    {
        WorldClient prev = Store.currentClient;
        WorldClient client = MakeClient(89504, districtId: 1);
        try
        {
            Store.currentClient = client;
            var handler = new InventoryHandler();

            // Non-recycle flag 0 refused cleanly
            byte[] nonRecycle = new byte[] { 0x0b, 0x00, 0x01, 0x00 };
            handler.processItemDelete(ref nonRecycle);
            Assert.Contains("Non-recycle removal is not supported.", ConcatText(DrainRpcs(client)));

            // Mission item slot protected against recycle
            var progress = (MissionProgress)RuntimeHelpers.GetUninitializedObject(typeof(MissionProgress));
            typeof(MissionProgress).GetField("itemSlots")!.SetValue(progress, new Dictionary<UInt32, UInt16> { [1u] = 11 });
            client.playerData.missionProgress = progress;
            byte[] missionRecycle = new byte[] { 0x0b, 0x00, 0x01, 0x01 };
            handler.processItemDelete(ref missionRecycle);
            Assert.Contains("You cannot recycle a mission item.", ConcatText(DrainRpcs(client)));
            client.playerData.missionProgress = null;

            // Central storage recycle outside Loading Area refused cleanly
            byte[] storageRecycle = new byte[] { 0x90, 0x01, 0x00, 0x01 };
            handler.processItemDelete(ref storageRecycle);
            Assert.Contains("You can't do that:", ConcatText(DrainRpcs(client)));
        }
        finally
        {
            Store.currentClient = prev;
        }
    }
}
