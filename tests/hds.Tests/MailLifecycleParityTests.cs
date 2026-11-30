using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using hds;
using hds.databases;
using hds.shared;
using Xunit;

namespace hds.Tests;

[Collection("DelayedActions")]
public class MailLifecycleParityTests
{
    private class LifecycleHost : IMailHost, IMailTransfer
    {
        private readonly InMemoryMailStore store;
        public LifecycleHost(InMemoryMailStore store) { this.store = store; }
        public readonly Dictionary<string, uint> Handles = new(StringComparer.OrdinalIgnoreCase) { ["Alice"] = 1, ["Bob"] = 2 };
        public readonly Dictionary<uint, List<byte[]>> Sent = new();
        public readonly Dictionary<uint, long> Info = new() { [1] = 1000, [2] = 0 };
        public readonly Dictionary<(uint, int), MailItem> Bags = new();
        public readonly HashSet<uint> Dead = new();
        public readonly HashSet<uint> Trading = new();
        public readonly HashSet<(uint, ushort)> MissionSlots = new();

        public uint CharIdByHandle(string handle) => Handles.TryGetValue(handle, out uint id) ? id : 0;
        public string HandleOf(uint charId) => Handles.First(h => h.Value == charId).Key;
        public void Send(uint charId, params byte[][] records)
        {
            if (!Sent.TryGetValue(charId, out var list)) Sent[charId] = list = new List<byte[]>();
            list.AddRange(records);
        }
        public bool IsDead(uint charId) => Dead.Contains(charId);
        public bool IsTrading(uint charId) => Trading.Contains(charId);
        public bool IsMissionItemSlot(uint charId, ushort slot) => MissionSlots.Contains((charId, slot));
        public void Notify(MailMessage message) => Send(message.OwnerCharId, MailPackets.BuildHeader(message, false, true));
        public void PublishCash(uint charId, uint cash) { }
        public long ReadCash(uint charId) => Info.GetValueOrDefault(charId, -1);
        public void SetCash(uint charId, uint cash) => Info[charId] = cash;
        public List<(ushort Slot, MailItem Item)> ReadBag(uint charId) =>
            Bags.Where(row => row.Key.Item1 == charId).Select(row => ((ushort)row.Key.Item2, row.Value)).ToList();
        public void RemoveItem(uint charId, ushort slot) => Bags.Remove((charId, slot));
        public void AddItem(uint charId, ushort slot, MailItem item) => Bags.Add((charId, slot), item);
        public int InboxCount(uint charId) => store.Count(charId);
        public bool RecipientIgnores(uint recipient, string senderHandle) => false;
        public void AddMessage(MailMessage message) => store.Add(message);
        public MailMessage ReadMessage(uint charId, uint id) => store.Get(charId, id)!;
        public void SetAttachments(MailMessage message) => store.SetAttachments(message);
        public void Commit() { }
        public void Dispose() { }

        public string TextOf(uint charId) =>
            Sent.TryGetValue(charId, out var list) ? string.Join("\n", list.Select(r => Encoding.Latin1.GetString(r))) : "";
        public List<byte[]> RecordsOf(uint charId) => Sent.TryGetValue(charId, out var list) ? list : new List<byte[]>();
        public void Clear() => Sent.Clear();
    }

    private static MailRequests.Send SendReq(string to, string subject, string body, string oob = "")
    {
        var send = new MailRequests.Send { Category = "PLAYER", EnforceInboxLimit = true };
        send.Chunks.AddRange(new[] { to, subject, body, oob });
        send.AreChunked.AddRange(new[] { false, false, false, false });
        return send;
    }

    [Fact]
    public void ActiveTradeBlocksMailWithAssetsAndAttachmentClaimWhileAllowingPlainMail()
    {
        var store = new InMemoryMailStore();
        var host = new LifecycleHost(store);
        host.Bags[(1, 11)] = new MailItem { Goid = 2399, Count = 1 };
        var parcel = new MailMessage
        {
            OwnerCharId = 1,
            Sender = "SOE+MXO+Test+Bob",
            SentTime = 900,
            Status = MailPackets.StatusRead,
            Subject = "Parcel",
            Body = "Pill inside",
            Items = new List<MailItem> { new MailItem { Goid = 2399, Count = 1 } }
        };
        store.Add(parcel);

        uint now = 1000;
        var mail = new MailService(store, host, () => host, () => "Test", () => now++);
        host.Trading.Add(1);

        // Sending Info while trading refused; Info untouched
        mail.OnSend(1, SendReq("Bob", "Cash", "Hi", "<OOB><Info>50</Info></OOB>"));
        Assert.Contains("You cannot send mail with items or information while trading.", host.TextOf(1));
        Assert.Contains(host.RecordsOf(1), r => r.SequenceEqual(MailPackets.BuildSendResult(0, MailPackets.BadData)));
        Assert.Equal(1000L, host.Info[1]);
        Assert.Empty(store.List(2));
        host.Clear();

        // Sending item while trading refused; bag untouched
        mail.OnSend(1, SendReq("Bob", "Item", "Hi", "<OOB><Item Slot=\"11\" PersonalInventory=\"1\"/></OOB>"));
        Assert.Contains("You cannot send mail with items or information while trading.", host.TextOf(1));
        Assert.True(host.Bags.ContainsKey((1, 11)));
        host.Clear();

        // Plain text mail without items or Info still works while trading
        mail.OnSend(1, SendReq("Bob", "Plain", "Text only"));
        Assert.Single(store.List(2));
        host.Clear();

        // Claiming attachment while trading refused; sends 81 fd BadData + 81 f3 refresh; item stays in mail
        mail.OnTake(1, new MailRequests.Take { Id = parcel.Id });
        Assert.Contains("You cannot take mail attachments while trading.", host.TextOf(1));
        Assert.Contains(host.RecordsOf(1), r => r.SequenceEqual(MailPackets.BuildStatus(0xfd, MailPackets.BadData)));
        Assert.Contains(host.RecordsOf(1), r => r.Length >= 2 && r[0] == 0x81 && r[1] == 0xf3);
        Assert.Single(store.Get(1, parcel.Id)!.Items);
    }

    [Fact]
    public void DeadAndMissionSlotGuardMailSendAndClaim()
    {
        var store = new InMemoryMailStore();
        var host = new LifecycleHost(store);
        host.Bags[(1, 11)] = new MailItem { Goid = 2399, Count = 1 };
        var parcel = new MailMessage
        {
            OwnerCharId = 1,
            Sender = "SOE+MXO+Test+Bob",
            SentTime = 900,
            Status = MailPackets.StatusRead,
            Subject = "Parcel",
            Body = "Pill inside",
            Items = new List<MailItem> { new MailItem { Goid = 2399, Count = 1 } }
        };
        store.Add(parcel);

        uint now = 1000;
        var mail = new MailService(store, host, () => host, () => "Test", () => now++);

        // Mission item slot cannot be attached to mail
        host.MissionSlots.Add((1, 11));
        mail.OnSend(1, SendReq("Bob", "Mission", "Hi", "<OOB><Item Slot=\"11\" PersonalInventory=\"1\"/></OOB>"));
        Assert.Contains("Mission items cannot be attached to mail.", host.TextOf(1));
        Assert.True(host.Bags.ContainsKey((1, 11)));
        host.MissionSlots.Remove((1, 11));
        host.Clear();

        // Dead / duel-defeated / jackout blocks sending assets and taking attachments
        host.Dead.Add(1);
        mail.OnSend(1, SendReq("Bob", "Cash", "Hi", "<OOB><Info>50</Info></OOB>"));
        Assert.Contains("You cannot send mail with items or information right now.", host.TextOf(1));
        Assert.Equal(1000L, host.Info[1]);
        host.Clear();

        mail.OnTake(1, new MailRequests.Take { Id = parcel.Id });
        Assert.Contains("You cannot take mail attachments right now.", host.TextOf(1));
        Assert.Single(store.Get(1, parcel.Id)!.Items);
    }

    [Fact]
    public void WorldMailHostDetectsDuelDeathJackoutActiveTradeMissionSlotAndWorldChangePending()
    {
        var client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        var flags = BindingFlags.Instance | BindingFlags.NonPublic;
        typeof(WorldClient).GetField("lastFlushTick", flags)!.SetValue(client, long.MaxValue);
        typeof(WorldClient).GetField("lastUsedTime", flags)!.SetValue(client, TimeUtils.getUnixTimeUint32());
        client.Alive = true;
        client.playerData = new ClientData();
        client.playerData.setCharID(89801);
        client.playerData.setDistrictId(1);
        client.playerData.setOnWorld(true);
        client.messageQueue = new MessageQueue();

        // MailHandler.Handle ignores requests when worldChangePending is true
        client.playerData.worldChangePending = true;
        MailHandler.Handle(client, (int)RPCRequestHeader.CLIENT_MAIL_SEND, Array.Empty<byte>());
        Assert.Empty(client.messageQueue.RPCMessagesQueue);
        client.playerData.worldChangePending = false;

        // WorldMailHost helpers reflect duelDeath, jackout, active trade, and mission item slots without mutating WorldServer.Clients
        var sessionsField = typeof(TradeHandler).GetField("Sessions", BindingFlags.Static | BindingFlags.NonPublic)!;
        var countField = typeof(TradeHandler).GetField("activeSessionCount", BindingFlags.Static | BindingFlags.NonPublic)!;
        var lockField = typeof(TradeHandler).GetField("TradeLock", BindingFlags.Static | BindingFlags.NonPublic)!;
        object tradeSync = lockField.GetValue(null)!;
        var sessions = (Dictionary<WorldClient, TradeSession>)sessionsField.GetValue(null)!;

        try
        {
            Assert.False(WorldMailHost.IsDeadClient(client));
            Assert.False(TradeHandler.HasActiveSession(client));
            Assert.False(WorldMailHost.IsMissionItemSlot(client, 11));

            client.playerData.duelDeath = true;
            Assert.True(WorldMailHost.IsDeadClient(client));
            client.playerData.duelDeath = false;

            client.playerData.isJackoutInProgress = true;
            Assert.True(WorldMailHost.IsDeadClient(client));
            client.playerData.isJackoutInProgress = false;

            var progress = (MissionProgress)RuntimeHelpers.GetUninitializedObject(typeof(MissionProgress));
            typeof(MissionProgress).GetField("itemSlots")!.SetValue(progress, new Dictionary<uint, ushort> { [1u] = 11 });
            client.playerData.missionProgress = progress;
            Assert.True(WorldMailHost.IsMissionItemSlot(client, 11));
            Assert.False(WorldMailHost.IsMissionItemSlot(client, 12));
            client.playerData.missionProgress = null;

            lock (tradeSync)
            {
                sessions[client] = new TradeSession(client, null);
                countField.SetValue(null, sessions.Count);
            }
            Assert.True(TradeHandler.HasActiveSession(client));
        }
        finally
        {
            lock (tradeSync)
            {
                sessions.Remove(client);
                countField.SetValue(null, sessions.Count);
            }
        }
    }
}
