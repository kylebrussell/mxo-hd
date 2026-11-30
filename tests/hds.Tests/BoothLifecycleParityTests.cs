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
public class BoothLifecycleParityTests
{
    private static readonly FieldInfo SessionsField =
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
        client.playerData.setOnWorld(true);
        client.playerData.setDistrictId(districtId);
        client.playerData.isBot = true;
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.CharacterName.setValue(handle);
        client.messageQueue = new MessageQueue();
        client.Alive = true;
        return client;
    }

    private static StaticWorldObject MakeBooth()
    {
        var booth = new StaticWorldObject();
        booth.mxoStaticId = 0x10000001;
        booth.type = new byte[] { 0x50, 0x02 }; // 592 PhoneBoothType
        booth.pos_x = 17000;
        booth.pos_y = 495;
        booth.pos_z = 2200;
        return booth;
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

    private static bool ContainsUploadRefusal(IEnumerable<byte[]> rpcs)
    {
        byte[] expected = CentralStorage.BuildUploadResult(0, false, CentralStorage.InvalidTransaction);
        foreach (var rpc in rpcs)
        {
            if (rpc.Length == expected.Length)
            {
                bool same = true;
                for (int i = 0; i < expected.Length; i++)
                {
                    if (rpc[i] != expected[i]) { same = false; break; }
                }
                if (same) return true;
            }
        }
        return false;
    }

    [Fact]
    public void ActiveTradeRefusesBoothUploadAndDirectCodeStorageUploadWithoutTouchingDb()
    {
        var client = MakeClient(88001, "BoothTrader");
        var booth = MakeBooth();
        TradeHandler.StartBotTrade(client);
        try
        {
            DrainRpcs(client);
            TeleportHandler.ProcessBoothAction(client, HardlineBooths.ActionUpload, booth);
            var boothRpcs = DrainRpcs(client);
            Assert.Contains("You cannot upload code while trading.", ConcatText(boothRpcs));
            Assert.True(ContainsUploadRefusal(boothRpcs), "Expected 81 18 InvalidTransaction on booth upload refusal");

            CodeStorageHandler.ProcessUploadRequest(client);
            var directRpcs = DrainRpcs(client);
            Assert.Contains("You cannot upload code while trading.", ConcatText(directRpcs));
            Assert.True(ContainsUploadRefusal(directRpcs), "Expected 81 18 InvalidTransaction on direct upload refusal");
        }
        finally
        {
            TradeHandler.Abort(client, "test cleanup");
            var sessions = (System.Collections.IDictionary)SessionsField.GetValue(null)!;
            sessions.Remove(client);
        }
    }

    [Fact]
    public void DeadDuelDeathCombatAndTransitionStatesGuardBoothAndCodeStorageUpload()
    {
        var client = MakeClient(88002, "BoothGuard");
        var booth = MakeBooth();

        // Dead blocks booth upload, exit-to-LA, jack-out, and synchronize.
        client.playerData.isDead = true;
        TeleportHandler.ProcessBoothAction(client, HardlineBooths.ActionUpload, booth);
        var deadUpload = DrainRpcs(client);
        Assert.Contains("You cannot use a hardline while incapacitated.", ConcatText(deadUpload));
        Assert.True(ContainsUploadRefusal(deadUpload));

        TeleportHandler.ProcessBoothAction(client, HardlineBooths.ActionExitToLoadingArea, booth);
        var deadLa = DrainRpcs(client);
        Assert.Contains("You cannot use a hardline while incapacitated.", ConcatText(deadLa));
        Assert.DoesNotContain(deadLa, p => p.Length >= 2 && p[0] == 0x80 && p[1] == 0xfb);

        CodeStorageHandler.QueueUpload(client, reportHardlineStatus: false);
        var deadDirect = DrainRpcs(client);
        Assert.Contains("You cannot upload code right now.", ConcatText(deadDirect));
        Assert.True(ContainsUploadRefusal(deadDirect));
        client.playerData.isDead = false;

        // Duel defeat blocks booth actions and direct upload.
        client.playerData.duelDeath = true;
        TeleportHandler.ProcessBoothAction(client, HardlineBooths.ActionJackOut, booth);
        Assert.Contains("You cannot use a hardline while incapacitated.", ConcatText(DrainRpcs(client)));
        CodeStorageHandler.QueueUpload(client, reportHardlineStatus: false);
        Assert.Contains("You cannot upload code right now.", ConcatText(DrainRpcs(client)));
        client.playerData.duelDeath = false;

        // Direct upload refused while emergency jackout is active.
        client.playerData.isJackoutInProgress = true;
        CodeStorageHandler.QueueUpload(client, reportHardlineStatus: false);
        var jackoutDirect = DrainRpcs(client);
        Assert.Contains("You cannot upload code right now.", ConcatText(jackoutDirect));
        Assert.True(ContainsUploadRefusal(jackoutDirect));
        client.playerData.isJackoutInProgress = false;

        // Combat blocks booth actions.
        var combat = CombatManager.GetHandler(client);
        combat.isCombatRunning = true;
        try
        {
            TeleportHandler.ProcessBoothAction(client, HardlineBooths.ActionUpload, booth);
            var combatUpload = DrainRpcs(client);
            Assert.Contains("You cannot use a hardline while in combat.", ConcatText(combatUpload));
            Assert.True(ContainsUploadRefusal(combatUpload));

            TeleportHandler.ProcessBoothAction(client, HardlineBooths.ActionExitToLoadingArea, booth);
            Assert.Contains("You cannot use a hardline while in combat.", ConcatText(DrainRpcs(client)));
        }
        finally
        {
            combat.isCombatRunning = false;
            CombatManager.RemoveClient(client);
        }

        // worldChangePending, Loading Area, off-world, and null client/booth silently ignored.
        client.playerData.worldChangePending = true;
        TeleportHandler.ProcessBoothAction(client, HardlineBooths.ActionUpload, booth);
        CodeStorageHandler.ProcessUploadRequest(client);
        Assert.Empty(DrainRpcs(client));
        client.playerData.worldChangePending = false;

        client.playerData.setDistrictId((uint)MxOLocations.LA);
        TeleportHandler.ProcessBoothAction(client, HardlineBooths.ActionUpload, booth);
        Assert.Empty(DrainRpcs(client));
        client.playerData.setDistrictId(1u);

        client.playerData.setOnWorld(false);
        TeleportHandler.ProcessBoothAction(client, HardlineBooths.ActionExitToLoadingArea, booth);
        Assert.Empty(DrainRpcs(client));

        TeleportHandler.ProcessBoothAction(null, HardlineBooths.ActionUpload, booth);
        TeleportHandler.ProcessBoothAction(client, HardlineBooths.ActionUpload, null);
        CodeStorageHandler.ProcessUploadRequest(null);
    }

    [Fact]
    public void TradeActionWithNoSessionRepliesStatusCancelledToCloseClientWindow()
    {
        var client = MakeClient(88003, "StaleTradeClient");
        var prev = Store.currentClient;
        Store.currentClient = client;
        try
        {
            byte[] cancel = { 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x6b, 0x00 };
            new TradeHandler().ProcessAction(ref cancel);
            var rpcs = DrainRpcs(client);
            byte[] expected = TradePackets.BuildStatus(TradePackets.StatusCancelled);
            Assert.Contains(rpcs, r => r.SequenceEqual(expected));

            byte[] accept = { 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x6b, 0x00 };
            new TradeHandler().ProcessAction(ref accept);
            Assert.Contains(DrainRpcs(client), r => r.SequenceEqual(expected));
        }
        finally
        {
            Store.currentClient = prev;
        }
    }

    [Fact]
    public void WorldChangeAbortSendsPerSideTextAndStatusCancelledToLeaver()
    {
        var leaver = MakeClient(88004, "TradeLeaver");
        var partner = MakeClient(88005, "TradePartner");
        var countField = typeof(TradeHandler).GetField("activeSessionCount", BindingFlags.Static | BindingFlags.NonPublic)!;
        var lockField = typeof(TradeHandler).GetField("TradeLock", BindingFlags.Static | BindingFlags.NonPublic)!;
        var sessions = (Dictionary<WorldClient, TradeSession>)SessionsField.GetValue(null)!;
        lock (lockField.GetValue(null)!)
        {
            var session = new TradeSession(leaver, partner);
            sessions[leaver] = session;
            sessions[partner] = session;
            countField.SetValue(null, sessions.Count);
        }

        try
        {
            TradeHandler.Abort(leaver,
                "Trade cancelled: your partner left the district.",
                "Trade cancelled: you left the district.",
                TradePackets.StatusCancelled);

            var leaverRpcs = DrainRpcs(leaver);
            var partnerRpcs = DrainRpcs(partner);

            string leaverText = ConcatText(leaverRpcs);
            string partnerText = ConcatText(partnerRpcs);
            Assert.Contains("Trade cancelled: you left the district.", leaverText);
            Assert.DoesNotContain("your partner left", leaverText);
            Assert.Contains("Trade cancelled: your partner left the district.", partnerText);

            byte[] cancelled = TradePackets.BuildStatus(TradePackets.StatusCancelled);
            byte[] aborted = TradePackets.BuildStatus(TradePackets.StatusAborted);
            Assert.Contains(leaverRpcs, r => r.SequenceEqual(cancelled));
            Assert.Contains(partnerRpcs, r => r.SequenceEqual(aborted));
            Assert.False(TradeHandler.HasActiveSession(leaver));
            Assert.False(TradeHandler.HasActiveSession(partner));
        }
        finally
        {
            lock (lockField.GetValue(null)!)
            {
                sessions.Remove(leaver);
                sessions.Remove(partner);
                countField.SetValue(null, sessions.Count);
            }
        }
    }
}
