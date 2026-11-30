using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using hds;
using hds.shared;
using Xunit;

namespace hds.Tests;

[Collection("DelayedActions")]
public class EmoteLifecycleParityTests
{
    private static readonly FieldInfo TradeSessionsField =
        typeof(TradeHandler).GetField("Sessions", BindingFlags.Static | BindingFlags.NonPublic)!;

    private static WorldClient MakeClient(uint charId, string handle, double x = 17000, uint districtId = 1)
    {
        var client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        var flags = BindingFlags.Instance | BindingFlags.NonPublic;
        typeof(WorldClient).GetField("lastFlushTick", flags)!.SetValue(client, long.MaxValue);
        typeof(WorldClient).GetField("lastUsedTime", flags)!.SetValue(client, TimeUtils.getUnixTimeUint32());
        typeof(WorldClient).GetField("<TransportFence>k__BackingField", flags)!.SetValue(client, new WorldSendFence());
        client.playerData = new ClientData();
        client.playerData.setCharID(charId);
        client.playerData.setEntityId(0x10000000ul + charId);
        client.playerData.setOnWorld(true);
        client.playerData.setDistrictId(districtId);
        client.playerData.isBot = true;
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.CharacterName.setValue(handle);
        client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(x, 495, 2300));
        client.viewMan = new ViewManager();
        client.messageQueue = new MessageQueue();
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

    private static bool HasEmoteAnswer(IEnumerable<byte[]> rpcs, byte expectedResult, uint emoteId)
    {
        byte[] id = BitConverter.GetBytes(emoteId);
        return rpcs.Any(r =>
            r.Length >= 6 &&
            r[0] == 0x32 &&
            r[1] == expectedResult &&
            r[2] == id[0] && r[3] == id[1] && r[4] == id[2] && r[5] == id[3]);
    }

    private static bool HasEmoteRequest(IEnumerable<byte[]> rpcs, uint emoteId)
    {
        byte[] id = BitConverter.GetBytes(emoteId);
        return rpcs.Any(r =>
            r.Length >= 5 &&
            r[0] == 0x31 &&
            r[1] == id[0] && r[2] == id[1] && r[3] == id[2] && r[4] == id[3]);
    }

    [Fact]
    public void RequestEmote_RefusesTradeIgnoreJackoutCombatTransitionAndDifferentDistrict()
    {
        var alice = MakeClient(94101, "EmoteAlice", 17000);
        var bob = MakeClient(94102, "EmoteBob", 17120);
        try
        {
            // Baseline allowed.
            Assert.Equal((byte)0xff, EmoteHandler.EvaluatePairedEmoteRefusal(alice, bob));

            // Active trade on requester -> ResultCannotPerform (4), no 31 sent to target.
            TradeHandler.StartBotTrade(alice);
            try
            {
                DrainRpcs(alice);
                DrainRpcs(bob);
                EmoteHandler.RequestEmote(alice, bob, EmoteHandler.Hug);
                Assert.True(HasEmoteAnswer(DrainRpcs(alice), EmoteHandler.ResultCannotPerform, EmoteHandler.Hug));
                Assert.False(HasEmoteRequest(DrainRpcs(bob), EmoteHandler.Hug));
            }
            finally
            {
                TradeHandler.Abort(alice, "test cleanup");
                ((System.Collections.IDictionary)TradeSessionsField.GetValue(null)!).Remove(alice);
            }

            // Active trade on target -> ResultCannotPerform (4), no 31 sent to target.
            TradeHandler.StartBotTrade(bob);
            try
            {
                DrainRpcs(alice);
                DrainRpcs(bob);
                EmoteHandler.RequestEmote(alice, bob, EmoteHandler.Hug);
                Assert.True(HasEmoteAnswer(DrainRpcs(alice), EmoteHandler.ResultCannotPerform, EmoteHandler.Hug));
                Assert.False(HasEmoteRequest(DrainRpcs(bob), EmoteHandler.Hug));
            }
            finally
            {
                TradeHandler.Abort(bob, "test cleanup");
                ((System.Collections.IDictionary)TradeSessionsField.GetValue(null)!).Remove(bob);
            }

            // Target ignores requester -> ResultIgnoring (7), no 31 sent to target.
            IgnoreFilter.Add(bob.playerData.getCharID(), "EmoteAlice");
            try
            {
                DrainRpcs(alice);
                DrainRpcs(bob);
                EmoteHandler.RequestEmote(alice, bob, EmoteHandler.Hug);
                Assert.True(HasEmoteAnswer(DrainRpcs(alice), EmoteHandler.ResultIgnoring, EmoteHandler.Hug));
                Assert.False(HasEmoteRequest(DrainRpcs(bob), EmoteHandler.Hug));
            }
            finally
            {
                IgnoreFilter.RemovePlayer(bob.playerData.getCharID());
            }

            // Jackout in progress -> ResultCannotPerform (4).
            alice.playerData.isJackoutInProgress = true;
            Assert.Equal(EmoteHandler.ResultCannotPerform, EmoteHandler.EvaluatePairedEmoteRefusal(alice, bob));
            alice.playerData.isJackoutInProgress = false;

            bob.playerData.isJackoutInProgress = true;
            Assert.Equal(EmoteHandler.ResultCannotPerform, EmoteHandler.EvaluatePairedEmoteRefusal(alice, bob));
            bob.playerData.isJackoutInProgress = false;

            // World change pending -> ResultCannotPerform (4).
            bob.playerData.worldChangePending = true;
            Assert.Equal(EmoteHandler.ResultCannotPerform, EmoteHandler.EvaluatePairedEmoteRefusal(alice, bob));
            bob.playerData.worldChangePending = false;

            // Active combat -> ResultCannotPerform (4).
            var combat = CombatManager.GetHandler(bob);
            combat.isCombatRunning = true;
            try
            {
                Assert.Equal(EmoteHandler.ResultCannotPerform, EmoteHandler.EvaluatePairedEmoteRefusal(alice, bob));
            }
            finally
            {
                combat.isCombatRunning = false;
            }

            // Different district -> ResultCannotReach (3).
            bob.playerData.setDistrictId(2);
            Assert.Equal(EmoteHandler.ResultCannotReach, EmoteHandler.EvaluatePairedEmoteRefusal(alice, bob));
            bob.playerData.setDistrictId(1);
        }
        finally
        {
            EmoteHandler.PlayerLeftWorld(alice);
            EmoteHandler.PlayerLeftWorld(bob);
            IgnoreFilter.RemovePlayer(bob.playerData.getCharID());
        }
    }

    [Fact]
    public void Answer_RevalidatesStateBeforeAccepting()
    {
        var alice = MakeClient(94111, "EmoteAnsAlice", 17000);
        var bob = MakeClient(94112, "EmoteAnsBob", 17120);
        try
        {
            // 1. Trade starts after request was sent -> accept converts to ResultCannotPerform (4) with no animation.
            EmoteHandler.RequestEmote(alice, bob, EmoteHandler.Hug);
            Assert.True(HasEmoteRequest(DrainRpcs(bob), EmoteHandler.Hug));
            DrainRpcs(alice);
            byte counterBefore = alice.playerData.emoteCounter;

            TradeHandler.StartBotTrade(alice);
            try
            {
                EmoteHandler.Answer(bob, EmoteHandler.ResultAccepted, EmoteHandler.Hug);
                Assert.True(HasEmoteAnswer(DrainRpcs(alice), EmoteHandler.ResultCannotPerform, EmoteHandler.Hug));
                Assert.Equal(counterBefore, alice.playerData.emoteCounter);
            }
            finally
            {
                TradeHandler.Abort(alice, "test cleanup");
                ((System.Collections.IDictionary)TradeSessionsField.GetValue(null)!).Remove(alice);
            }

            // 2. Target walks out of range after request -> accept converts to ResultCannotReach (3).
            EmoteHandler.RequestEmote(alice, bob, EmoteHandler.Hug);
            DrainRpcs(alice);
            DrainRpcs(bob);
            counterBefore = alice.playerData.emoteCounter;

            bob.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(20000, 495, 2300));
            EmoteHandler.Answer(bob, EmoteHandler.ResultAccepted, EmoteHandler.Hug);
            Assert.True(HasEmoteAnswer(DrainRpcs(alice), EmoteHandler.ResultCannotReach, EmoteHandler.Hug));
            Assert.Equal(counterBefore, alice.playerData.emoteCounter);
        }
        finally
        {
            EmoteHandler.PlayerLeftWorld(alice);
            EmoteHandler.PlayerLeftWorld(bob);
        }
    }

    [Fact]
    public void PlayerLeftWorld_NotifiesWaitingRequesterWithCannotPerform()
    {
        var alice = MakeClient(94121, "EmoteLeaveAlice", 17000);
        var bob = MakeClient(94122, "EmoteLeaveBob", 17120);
        try
        {
            EmoteHandler.RequestEmote(alice, bob, EmoteHandler.Hug);
            DrainRpcs(alice);
            DrainRpcs(bob);

            EmoteHandler.PlayerLeftWorld(bob);
            Assert.True(HasEmoteAnswer(DrainRpcs(alice), EmoteHandler.ResultCannotPerform, EmoteHandler.Hug));
        }
        finally
        {
            EmoteHandler.PlayerLeftWorld(alice);
            EmoteHandler.PlayerLeftWorld(bob);
        }
    }

    [Fact]
    public void ProcessStanceStartAndPlainEmote_RejectDuringJackoutAndCombat()
    {
        var player = MakeClient(94131, "EmoteStancePlayer", 17000);
        player.playerData.isJackoutInProgress = true;

        // Jackout blocks /sit and /dance via RPC 34.
        EmoteHandler.ProcessStanceStart(player, new byte[] { AnimationPackets.StanceSitting });
        Assert.Equal(AnimationPackets.StanceStanding, EmoteHandler.Stance(player));

        // Jackout blocks plain emote (/clap) without advancing emoteCounter.
        byte counterBefore = player.playerData.emoteCounter;
        EmoteHandler.ProcessEmote(player, BitConverter.GetBytes(0x3a00000du));
        Assert.Equal(counterBefore, player.playerData.emoteCounter);
        player.playerData.isJackoutInProgress = false;

        // Active combat blocks /sit via RPC 34.
        var combat = CombatManager.GetHandler(player);
        combat.isCombatRunning = true;
        try
        {
            EmoteHandler.ProcessStanceStart(player, new byte[] { AnimationPackets.StanceSitting });
            Assert.Equal(AnimationPackets.StanceStanding, EmoteHandler.Stance(player));
        }
        finally
        {
            combat.isCombatRunning = false;
        }
    }
}
