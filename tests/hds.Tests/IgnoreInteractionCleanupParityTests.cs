using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using hds;
using hds.shared;
using hds.world.Structures;
using Xunit;

namespace hds.Tests;

[Collection("DelayedActions")]
public sealed class IgnoreInteractionCleanupParityTests
{
    private static readonly FieldInfo TradeSessionsField =
        typeof(TradeHandler).GetField("Sessions", BindingFlags.Static | BindingFlags.NonPublic)!;
    private static readonly FieldInfo ActiveTradeCountField =
        typeof(TradeHandler).GetField("activeSessionCount", BindingFlags.Static | BindingFlags.NonPublic)!;
    private static readonly FieldInfo EmoteRequestsField =
        typeof(EmoteHandler).GetField("Requests", BindingFlags.Static | BindingFlags.NonPublic)!;
    private static readonly FieldInfo SocialGroupsField =
        typeof(SocialHandler).GetField("Groups", BindingFlags.Static | BindingFlags.NonPublic)!;

    private static WorldClient MakeClient(uint charId, string handle)
    {
        var client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        var flags = BindingFlags.Instance | BindingFlags.NonPublic;
        typeof(WorldClient).GetField("lastFlushTick", flags)!.SetValue(client, long.MaxValue);
        typeof(WorldClient).GetField("lastUsedTime", flags)!.SetValue(client, TimeUtils.getUnixTimeUint32());
        typeof(WorldClient).GetField("<TransportFence>k__BackingField", flags)!.SetValue(client, new WorldSendFence());
        client.playerData = new ClientData();
        client.playerData.setCharID(charId);
        client.playerData.setEntityId(0x40000000ul + charId);
        client.playerData.setOnWorld(true);
        client.playerData.setDistrictId(1);
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.CharacterName.setValue(handle);
        client.playerInstance.OrganizationID.setValue((byte)1);
        client.messageQueue = new MessageQueue();
        client.viewMan = new ViewManager();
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
        foreach (byte[] rpc in rpcs)
            sb.AppendLine(Encoding.ASCII.GetString(rpc));
        return sb.ToString();
    }

    [Fact]
    public void TradeAbortWithPartner_AbortsOnlyMatchingPartnerAndSendsPerSideStatus()
    {
        var ignorer = MakeClient(95301, "IgnorerA");
        var partner = MakeClient(95302, "PartnerB");
        var sessionType = typeof(TradeHandler).Assembly.GetType("hds.TradeSession")!;
        var session = Activator.CreateInstance(sessionType, BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic, null, new object[] { partner, ignorer }, null)!;
        var sessions = (System.Collections.IDictionary)TradeSessionsField.GetValue(null)!;
        sessions[ignorer] = session;
        sessions[partner] = session;
        ActiveTradeCountField.SetValue(null, sessions.Count);
        try
        {
            // Unrelated handle does NOT abort the active trade.
            Assert.False(TradeHandler.AbortWithPartner(ignorer, "SomeoneElse"));
            Assert.True(TradeHandler.HasActiveSession(ignorer));

            // Matching partner handle aborts the active trade with StatusCancelled to ignorer and StatusAborted to partner.
            Assert.True(TradeHandler.AbortWithPartner(ignorer, "partnerb"));
            Assert.False(TradeHandler.HasActiveSession(ignorer));
            Assert.False(TradeHandler.HasActiveSession(partner));

            var ignorerRpcs = DrainRpcs(ignorer);
            var partnerRpcs = DrainRpcs(partner);
            Assert.Contains(ignorerRpcs, r => r.Length >= 6 && r[0] == 0x81 && r[1] == 0x87 &&
                BitConverter.ToUInt32(r, 2) == TradePackets.StatusCancelled);
            Assert.Contains("Trade cancelled: you ignored partnerb.", ConcatText(ignorerRpcs));
            Assert.Contains(partnerRpcs, r => r.Length >= 6 && r[0] == 0x81 && r[1] == 0x87 &&
                BitConverter.ToUInt32(r, 2) == TradePackets.StatusAborted);
        }
        finally
        {
            sessions.Remove(ignorer);
            sessions.Remove(partner);
            ActiveTradeCountField.SetValue(null, sessions.Count);
        }
    }

    [Fact]
    public void DuelDeclinePendingFrom_DeclinesMatchingChallengerAndNotifies53()
    {
        var ignorer = MakeClient(95303, "DuelTarget");
        var challenger = MakeClient(95304, "DuelChallenger");
        DuelHandler.RecordChallengeForTesting(challenger, ignorer, TimeUtils.GetSimTimeSeconds());
        try
        {
            Assert.False(DuelHandler.DeclinePendingFrom(ignorer, "OtherPlayer"));
            Assert.True(DuelHandler.DeclinePendingFrom(ignorer, "duelchallenger"));

            var rpcs = DrainRpcs(challenger);
            Assert.Contains(rpcs, r => r.Length >= 3 && r[0] == 0x53 && r[1] == DuelPackets.FailUnknownOrDeclined && r[2] == 1);
            Assert.False(DuelHandler.DeclinePendingFrom(ignorer, "DuelChallenger"));
        }
        finally
        {
            DuelHandler.ClearStateForTesting(ignorer);
            DuelHandler.ClearStateForTesting(challenger);
        }
    }

    [Fact]
    public void EmoteDeclinePendingFrom_Sends32ResultIgnoredToRequester()
    {
        var ignorer = MakeClient(95305, "EmoteTarget");
        var requester = MakeClient(95306, "EmoteReq");
        var reqType = typeof(EmoteHandler).GetNestedType("Request", BindingFlags.NonPublic)!;
        var req = Activator.CreateInstance(reqType)!;
        reqType.GetField("Requester")!.SetValue(req, requester);
        reqType.GetField("Target")!.SetValue(req, ignorer);
        reqType.GetField("EmoteId")!.SetValue(req, 123u);
        reqType.GetField("At")!.SetValue(req, DateTime.UtcNow);
        var list = (System.Collections.IList)EmoteRequestsField.GetValue(null)!;
        list.Add(req);
        try
        {
            Assert.False(EmoteHandler.DeclinePendingFrom(ignorer, "SomeoneElse"));
            Assert.True(EmoteHandler.DeclinePendingFrom(ignorer, "emotereq"));

            var rpcs = DrainRpcs(requester);
            Assert.Contains(rpcs, r => r.Length >= 2 && r[0] == 0x32 && r[1] == EmoteHandler.ResultIgnoring);
            Assert.False(EmoteHandler.DeclinePendingFrom(ignorer, "EmoteReq"));
        }
        finally
        {
            list.Remove(req);
        }
    }

    [Fact]
    public void IgnoreAndBuddyEdit_DuringWorldChangeOrShutdown_AreIgnoredSilently()
    {
        var client = MakeClient(95307, "Transitioning");
        client.playerData.worldChangePending = true;
        byte[] body = new byte[] { 4, 0, 5, 0, (byte)'T', (byte)'e', (byte)'s', (byte)'t', 0 };
        IgnoreListHandler.ProcessAdd(client, body);
        IgnoreListHandler.ProcessRemove(client, body);
        var previous = Store.currentClient;
        Store.currentClient = client;
        try
        {
            new BuddylistHandler().ProcessAddFriend(ref body);
            new BuddylistHandler().ProcessRemoveFriend(ref body);
        }
        finally
        {
            Store.currentClient = previous;
        }
        Assert.Empty(DrainRpcs(client));
    }
}
