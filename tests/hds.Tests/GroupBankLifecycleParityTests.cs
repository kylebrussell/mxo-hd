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
public class GroupBankLifecycleParityTests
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
        c.playerInstance.CharacterName.setValue("BankTester" + charId);
        c.playerInstance.CrewID.setValue(9031u);
        c.playerInstance.FactionID.setValue(9032u);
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
    public void ActiveTradeBlocksCrewAndFactionBankDepositsAndWithdrawals()
    {
        WorldClient prev = Store.currentClient;
        WorldClient a = MakeClient(89901);
        WorldClient b = MakeClient(89902);
        var sessionsField = typeof(TradeHandler).GetField("Sessions", BindingFlags.Static | BindingFlags.NonPublic)!;
        var countField = typeof(TradeHandler).GetField("activeSessionCount", BindingFlags.Static | BindingFlags.NonPublic)!;
        var lockField = typeof(TradeHandler).GetField("TradeLock", BindingFlags.Static | BindingFlags.NonPublic)!;
        object sync = lockField.GetValue(null)!;
        var sessions = (Dictionary<WorldClient, TradeSession>)sessionsField.GetValue(null)!;

        try
        {
            lock (sync)
            {
                var session = new TradeSession(a, b);
                sessions[a] = session;
                sessions[b] = session;
                countField.SetValue(null, sessions.Count);
            }

            Store.currentClient = a;
            var handler = new FCHandler();

            foreach (byte[] req in new[]
            {
                new byte[] { 0x02, 0x64, 0x00, 0x00, 0x00, 0x01 }, // crew deposit 100
                new byte[] { 0x02, 0x32, 0x00, 0x00, 0x00, 0x00 }, // crew withdraw 50
                new byte[] { 0x01, 0x19, 0x00, 0x00, 0x00, 0x01 }, // faction deposit 25
                new byte[] { 0x01, 0x19, 0x00, 0x00, 0x00, 0x00 }  // faction withdraw 25
            })
            {
                byte[] copy = (byte[])req.Clone();
                handler.ProcessDepositMoney(ref copy);
                var rpcs = DrainRpcs(a);
                Assert.Contains("You cannot use the crew or faction bank while trading.", ConcatText(rpcs));
                Assert.DoesNotContain(rpcs, r => r.Length > 0 && r[0] == 0x79);
            }
        }
        finally
        {
            lock (sync)
            {
                sessions.Remove(a);
                sessions.Remove(b);
                countField.SetValue(null, sessions.Count);
            }
            Store.currentClient = prev;
        }
    }

    [Fact]
    public void DeadDuelDeathJackoutAndWorldChangePendingGuardGroupBankAndFactionHandlers()
    {
        WorldClient prev = Store.currentClient;
        WorldClient client = MakeClient(89903);
        try
        {
            Store.currentClient = client;
            var handler = new FCHandler();
            byte[] depositReq = new byte[] { 0x02, 0x64, 0x00, 0x00, 0x00, 0x01 };

            client.playerData.isDead = true;
            handler.ProcessDepositMoney(ref depositReq);
            Assert.Contains("You cannot use the crew or faction bank right now.", ConcatText(DrainRpcs(client)));
            client.playerData.isDead = false;

            client.playerData.duelDeath = true;
            handler.ProcessDepositMoney(ref depositReq);
            Assert.Contains("You cannot use the crew or faction bank right now.", ConcatText(DrainRpcs(client)));
            client.playerData.duelDeath = false;

            client.playerData.isJackoutInProgress = true;
            handler.ProcessDepositMoney(ref depositReq);
            Assert.Contains("You cannot use the crew or faction bank right now.", ConcatText(DrainRpcs(client)));
            client.playerData.isJackoutInProgress = false;

            // worldChangePending silently ignores bank transfer, faction name lookup, and faction founding
            client.playerData.worldChangePending = true;
            byte[] factionIdReq = BitConverter.GetBytes(9032u);
            byte[] foundReq = new byte[] { 0x05, 0x00, 0x05, 0x00, 0x01, 0x00, 0x00 };
            handler.ProcessDepositMoney(ref depositReq);
            handler.ProcessLoadFactionName(ref factionIdReq);
            handler.ProcessInvitePlayerToNewFaction(ref foundReq);
            Assert.Empty(DrainRpcs(client));

            // Loading Area silently ignores faction founding
            client.playerData.worldChangePending = false;
            client.playerData.setDistrictId((uint)MxOLocations.LA);
            handler.ProcessInvitePlayerToNewFaction(ref foundReq);
            Assert.Empty(DrainRpcs(client));
        }
        finally
        {
            Store.currentClient = prev;
        }
    }
}
