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
public class CollectorLifecycleParityTests
{
    private static readonly FieldInfo SessionsField =
        typeof(TradeHandler).GetField("Sessions", BindingFlags.Static | BindingFlags.NonPublic)!;

    private static WorldClient MakeClient(uint charId, string handle, uint districtId = 2)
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
        client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(-146195, -54, 50682));
        client.messageQueue = new MessageQueue();
        client.Alive = true;
        return client;
    }

    private static StaticWorldObject MakeAzuna() => new StaticWorldObject
    {
        mxoStaticId = 0x2890033d,
        metrId = 2,
        pos_x = -146195,
        pos_y = -55,
        pos_z = 50682
    };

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

    private static bool ContainsCollectorClose(IEnumerable<byte[]> rpcs)
    {
        byte[] expected = { 0x81, 0x17, 0, 0, 0, 0, 0 };
        return rpcs.Any(r => r.SequenceEqual(expected));
    }

    [Fact]
    public void ActiveTradeRefusesCollectorOpenAndExchangeWithoutTouchingDb()
    {
        var client = MakeClient(87001, "CollectorTrader");
        var azuna = MakeAzuna();
        TradeHandler.StartBotTrade(client);
        try
        {
            DrainRpcs(client);
            Assert.True(CollectorHandler.TryOpen(client, azuna));
            var openRpcs = DrainRpcs(client);
            Assert.Contains("You cannot use a collector while trading.", ConcatText(openRpcs));
            Assert.DoesNotContain(openRpcs, r => r.Length >= 2 && r[0] == 0x81 && r[1] == 0x15);
            Assert.Null(client.playerData.activeCollector);

            // Even if a collector session was already open before trade started, Exchange refuses and closes dialog.
            client.playerData.activeCollector = azuna;
            CollectorHandler.Exchange(client, new byte[] { 0, 0, 0 });
            var exchRpcs = DrainRpcs(client);
            Assert.Contains("You cannot use a collector while trading.", ConcatText(exchRpcs));
            Assert.True(ContainsCollectorClose(exchRpcs), "Expected 81 17 00 close on refused exchange");
            Assert.Null(client.playerData.activeCollector);
        }
        finally
        {
            TradeHandler.Abort(client, "test cleanup");
            var sessions = (System.Collections.IDictionary)SessionsField.GetValue(null)!;
            sessions.Remove(client);
        }
    }

    [Fact]
    public void DeadDuelDeathJackoutCombatAndTransitionStatesGuardCollector()
    {
        var client = MakeClient(87002, "CollectorGuard");
        var azuna = MakeAzuna();
        byte[] exchange = { 0, 0, 0 };

        // Dead
        client.playerData.isDead = true;
        Assert.True(CollectorHandler.TryOpen(client, azuna));
        Assert.Contains("You cannot use a collector right now.", ConcatText(DrainRpcs(client)));
        client.playerData.activeCollector = azuna;
        CollectorHandler.Exchange(client, exchange);
        var deadExch = DrainRpcs(client);
        Assert.Contains("You cannot use a collector right now.", ConcatText(deadExch));
        Assert.True(ContainsCollectorClose(deadExch));
        client.playerData.isDead = false;

        // Duel defeat
        client.playerData.duelDeath = true;
        Assert.True(CollectorHandler.TryOpen(client, azuna));
        Assert.Contains("You cannot use a collector right now.", ConcatText(DrainRpcs(client)));
        client.playerData.duelDeath = false;

        // Emergency jackout
        client.playerData.isJackoutInProgress = true;
        Assert.True(CollectorHandler.TryOpen(client, azuna));
        Assert.Contains("You cannot use a collector right now.", ConcatText(DrainRpcs(client)));
        client.playerData.isJackoutInProgress = false;

        // Combat
        var combat = CombatManager.GetHandler(client);
        combat.isCombatRunning = true;
        try
        {
            Assert.True(CollectorHandler.TryOpen(client, azuna));
            Assert.Contains("You cannot use a collector while in combat.", ConcatText(DrainRpcs(client)));
            client.playerData.activeCollector = azuna;
            CollectorHandler.Exchange(client, exchange);
            var combatExch = DrainRpcs(client);
            Assert.Contains("You cannot use a collector while in combat.", ConcatText(combatExch));
            Assert.True(ContainsCollectorClose(combatExch));
        }
        finally
        {
            combat.isCombatRunning = false;
            CombatManager.RemoveClient(client);
        }

        // worldChangePending, Loading Area, off-world, and null client/payload silently ignored.
        client.playerData.worldChangePending = true;
        Assert.True(CollectorHandler.TryOpen(client, azuna));
        client.playerData.activeCollector = azuna;
        CollectorHandler.Exchange(client, exchange);
        Assert.Empty(DrainRpcs(client));
        Assert.Null(client.playerData.activeCollector);
        client.playerData.worldChangePending = false;

        client.playerData.setDistrictId((uint)MxOLocations.LA);
        Assert.True(CollectorHandler.TryOpen(client, azuna));
        Assert.Empty(DrainRpcs(client));
        client.playerData.setDistrictId(2u);

        CollectorHandler.Exchange(null, exchange);
        CollectorHandler.Exchange(client, null);
    }
}
