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
public class LootLifecycleParityTests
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

    private static Mob MakeCorpseMob(ulong entityId = 9001UL)
    {
        var mob = new Mob();
        mob.setEntityId(entityId);
        mob.setName("LootDummy");
        return mob;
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

    [Fact]
    public void ActiveTradeRefusesLootOpenTakeAllAndTakeOneWithoutMutatingCorpse()
    {
        var client = MakeClient(86001, "LootTrader");
        var mob = MakeCorpseMob();
        var corpse = client.playerData.loot.Add(mob, 25u, 0u, new[] { NpcLoot.CodeBit1, NpcLoot.HealthPill1 });
        DrainRpcs(client);

        TradeHandler.StartBotTrade(client);
        try
        {
            DrainRpcs(client);
            NpcLoot.Open(client, mob.getEntityId());
            var openRpcs = DrainRpcs(client);
            Assert.Contains("You cannot loot while trading.", ConcatText(openRpcs));
            Assert.DoesNotContain(openRpcs, r => r.Length >= 2 && r[0] == 0x81 && r[1] == 0x19);

            // Take All refused while trading: corpse contents preserved, no 81 20 accepted.
            Assert.True(NpcLoot.TryTakeAll(client));
            var takeAllRpcs = DrainRpcs(client);
            Assert.Contains("You cannot loot while trading.", ConcatText(takeAllRpcs));
            Assert.DoesNotContain(takeAllRpcs, r => r.Length >= 2 && r[0] == 0x81 && r[1] == 0x20);
            Assert.Equal(25u, corpse.Info);
            Assert.Equal(2, corpse.Items.Count);

            // Clear pending replacement and verify Take One is also refused.
            client.playerData.loot.Replacement = null;
            Assert.True(NpcLoot.TryTakeOne(client, NpcLoot.CodeBit1, 0u));
            var takeOneRpcs = DrainRpcs(client);
            Assert.Contains("You cannot loot while trading.", ConcatText(takeOneRpcs));
            Assert.DoesNotContain(takeOneRpcs, r => r.Length >= 2 && r[0] == 0x81 && r[1] == 0x20);
            Assert.Equal(2, corpse.Items.Count);
        }
        finally
        {
            TradeHandler.Abort(client, "test cleanup");
            var sessions = (System.Collections.IDictionary)SessionsField.GetValue(null)!;
            sessions.Remove(client);
        }
    }

    [Fact]
    public void DeadDuelDeathJackoutAndTransitionStatesGuardLoot()
    {
        var client = MakeClient(86002, "LootGuard");
        var mob = MakeCorpseMob(9002UL);
        var corpse = client.playerData.loot.Add(mob, 25u, 0u, new[] { NpcLoot.CodeBit1 });
        DrainRpcs(client);

        // Dead
        client.playerData.isDead = true;
        NpcLoot.Open(client, mob.getEntityId());
        Assert.Contains("You cannot loot right now.", ConcatText(DrainRpcs(client)));
        client.playerData.loot.Replacement = null;
        Assert.True(NpcLoot.TryTakeAll(client));
        Assert.Contains("You cannot loot right now.", ConcatText(DrainRpcs(client)));
        Assert.Equal(25u, corpse.Info);
        client.playerData.isDead = false;

        // Duel defeat
        client.playerData.duelDeath = true;
        NpcLoot.Open(client, mob.getEntityId());
        Assert.Contains("You cannot loot right now.", ConcatText(DrainRpcs(client)));
        client.playerData.duelDeath = false;

        // Emergency jackout
        client.playerData.isJackoutInProgress = true;
        client.playerData.loot.Replacement = null;
        Assert.True(NpcLoot.TryTakeOne(client, NpcLoot.CodeBit1, 0u));
        Assert.Contains("You cannot loot right now.", ConcatText(DrainRpcs(client)));
        client.playerData.isJackoutInProgress = false;

        // worldChangePending, Loading Area, off-world, and null client silently ignored.
        client.playerData.worldChangePending = true;
        NpcLoot.Open(client, mob.getEntityId());
        Assert.True(NpcLoot.TryTakeAll(client));
        Assert.True(NpcLoot.TryTakeOne(client, NpcLoot.CodeBit1, 0u));
        Assert.Empty(DrainRpcs(client));
        client.playerData.worldChangePending = false;

        client.playerData.setDistrictId((uint)MxOLocations.LA);
        NpcLoot.Open(client, mob.getEntityId());
        Assert.Empty(DrainRpcs(client));
        client.playerData.setDistrictId(1u);

        NpcLoot.Open(null, mob.getEntityId());
        Assert.False(NpcLoot.TryTakeAll(null));
        Assert.False(NpcLoot.TryTakeOne(null, NpcLoot.CodeBit1, 0u));
    }
}
