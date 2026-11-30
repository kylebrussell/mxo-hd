using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using hds;
using hds.databases;
using hds.databases.interfaces;
using hds.shared;
using Xunit;

namespace hds.Tests;

[Collection("DelayedActions")]
public class ConsumableLifecycleParityTests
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
        client.playerInstance.Level.setValue((byte)50);
        client.playerInstance.Health.setValue((ushort)250);
        client.playerInstance.MaxHealth.setValue((ushort)500);
        client.messageQueue = new MessageQueue();
        client.Alive = true;
        return client;
    }

    public class StubWorldDbProxy : DispatchProxy
    {
        public readonly Dictionary<ushort, uint> Items = new();
        public int ConsumeCalls;

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            if (targetMethod == null) return null;
            if (targetMethod.Name == nameof(IWorldDBHandler.GetItemGOIDAtInventorySlot) && args?.Length == 1 && args[0] is ushort slot)
            {
                return Items.TryGetValue(slot, out uint goid) ? goid : 0u;
            }
            if (targetMethod.Name == nameof(IWorldDBHandler.ConsumeOwnedBagItem))
            {
                ConsumeCalls++;
                return -1;
            }
            return targetMethod.ReturnType.IsValueType && targetMethod.ReturnType != typeof(void)
                ? Activator.CreateInstance(targetMethod.ReturnType)
                : null;
        }
    }

    private static (IWorldDBHandler Db, StubWorldDbProxy Proxy) CreateStubDb()
    {
        IWorldDBHandler db = DispatchProxy.Create<IWorldDBHandler, StubWorldDbProxy>();
        return (db, (StubWorldDbProxy)(object)db);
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

    private static bool ContainsAbilityRefusal(IEnumerable<byte[]> rpcs, ushort abilityId)
    {
        byte[] expected = AbilityRefusals.Encode(new AbilityRefusals.Record(abilityId, AbilityRefusals.NoClientMessage));
        return rpcs.Any(r => r.SequenceEqual(expected));
    }

    [Fact]
    public void GetConsumableRefusalCoversTradeDeadDuelDeathJackoutAndTransitionStates()
    {
        var client = MakeClient(89001, "ConsumableState");
        Assert.Null(InventoryHandler.GetConsumableRefusal(client, out bool ignore));
        Assert.False(ignore);

        TradeHandler.StartBotTrade(client);
        try
        {
            Assert.Equal("You cannot use consumable items while trading.",
                InventoryHandler.GetConsumableRefusal(client, out ignore));
            Assert.False(ignore);
        }
        finally
        {
            TradeHandler.Abort(client, "test cleanup");
            var sessions = (System.Collections.IDictionary)SessionsField.GetValue(null)!;
            sessions.Remove(client);
        }

        client.playerData.isDead = true;
        Assert.Equal("You cannot use consumable items right now.",
            InventoryHandler.GetConsumableRefusal(client, out ignore));
        Assert.False(ignore);
        client.playerData.isDead = false;

        client.playerData.duelDeath = true;
        Assert.Equal("You cannot use consumable items right now.",
            InventoryHandler.GetConsumableRefusal(client, out ignore));
        Assert.False(ignore);
        client.playerData.duelDeath = false;

        client.playerData.isJackoutInProgress = true;
        Assert.Equal("You cannot use consumable items right now.",
            InventoryHandler.GetConsumableRefusal(client, out ignore));
        Assert.False(ignore);
        client.playerData.isJackoutInProgress = false;

        client.playerData.worldChangePending = true;
        Assert.Null(InventoryHandler.GetConsumableRefusal(client, out ignore));
        Assert.True(ignore);
        client.playerData.worldChangePending = false;

        client.playerData.waitForRPCShutDown = true;
        Assert.Null(InventoryHandler.GetConsumableRefusal(client, out ignore));
        Assert.True(ignore);
        client.playerData.waitForRPCShutDown = false;

        client.playerData.setDistrictId((uint)MxOLocations.LA);
        Assert.Null(InventoryHandler.GetConsumableRefusal(client, out ignore));
        Assert.True(ignore);
        client.playerData.setDistrictId(1u);

        client.playerData.setOnWorld(false);
        Assert.Null(InventoryHandler.GetConsumableRefusal(client, out ignore));
        Assert.True(ignore);
        client.playerData.setOnWorld(true);

        Assert.Null(InventoryHandler.GetConsumableRefusal(null, out ignore));
        Assert.True(ignore);
    }

    [Fact]
    public void ActiveTradeBlocksBothPillAndUseItemPathsWithoutCastBarCooldownOrConsumption()
    {
        var prevDb = Store.dbManager;
        var prevClient = Store.currentClient;
        var client = MakeClient(89002, "ConsumableTrader");
        var (stubDb, proxy) = CreateStubDb();
        proxy.Items[1] = 2399u;  // Health Pill 1.0 (ability 190)
        proxy.Items[2] = 42763u; // Anti-Stun Pill 1.0 (ability 971)
        proxy.Items[3] = 2407u;  // Health Boost Pill (ability 187)

        Store.dbManager = new DatabaseManager { WorldDbHandler = stubDb };
        Store.currentClient = client;
        TradeHandler.StartBotTrade(client);
        try
        {
            DrainRpcs(client);

            // 80 c6 right-click Use path
            ClientActionsHandler.Pill(client, BitConverter.GetBytes((ushort)1));
            var pillRpcs = DrainRpcs(client);
            Assert.Contains("You cannot use consumable items while trading.", ConcatText(pillRpcs));
            Assert.True(ContainsAbilityRefusal(pillRpcs, 190));
            Assert.DoesNotContain(pillRpcs, r => r.Length >= 2 && r[0] == 0x80 && r[1] == 0xac);

            // 80 b9 double-click/hotbar path for Heal, AntiStun, and HealthBoost
            var inv = new InventoryHandler();
            Assert.True(inv.UseItem(1, 190));
            var healRpcs = DrainRpcs(client);
            Assert.Contains("You cannot use consumable items while trading.", ConcatText(healRpcs));
            Assert.True(ContainsAbilityRefusal(healRpcs, 190));
            Assert.DoesNotContain(healRpcs, r => r.Length >= 2 && r[0] == 0x80 && r[1] == 0xac);

            Assert.True(inv.UseItem(2, 971));
            var antiStunRpcs = DrainRpcs(client);
            Assert.Contains("You cannot use consumable items while trading.", ConcatText(antiStunRpcs));
            Assert.True(ContainsAbilityRefusal(antiStunRpcs, 971));

            Assert.True(inv.UseItem(3, 187));
            var boostRpcs = DrainRpcs(client);
            Assert.Contains("You cannot use consumable items while trading.", ConcatText(boostRpcs));
            Assert.True(ContainsAbilityRefusal(boostRpcs, 187));

            Assert.Equal(0, proxy.ConsumeCalls);
            Assert.Empty(client.playerData.cooldownEndsAt);
        }
        finally
        {
            TradeHandler.Abort(client, "test cleanup");
            var sessions = (System.Collections.IDictionary)SessionsField.GetValue(null)!;
            sessions.Remove(client);
            Store.dbManager = prevDb;
            Store.currentClient = prevClient;
        }
    }

    [Fact]
    public void DeadDuelDeathJackoutAndTransitionStatesBlockConsumablesCleanly()
    {
        var prevDb = Store.dbManager;
        var prevClient = Store.currentClient;
        var client = MakeClient(89003, "ConsumableGuard");
        var (stubDb, proxy) = CreateStubDb();
        proxy.Items[1] = 2399u;
        proxy.Items[2] = 42763u;

        Store.dbManager = new DatabaseManager { WorldDbHandler = stubDb };
        Store.currentClient = client;
        var inv = new InventoryHandler();
        try
        {
            // Dead blocks both Heal and AntiStun pills on both entry paths
            client.playerData.isDead = true;
            ClientActionsHandler.Pill(client, BitConverter.GetBytes((ushort)1));
            var deadPill = DrainRpcs(client);
            Assert.Contains("You cannot use consumable items right now.", ConcatText(deadPill));
            Assert.True(ContainsAbilityRefusal(deadPill, 190));

            Assert.True(inv.UseItem(2, 971));
            var deadAntiStun = DrainRpcs(client);
            Assert.Contains("You cannot use consumable items right now.", ConcatText(deadAntiStun));
            Assert.True(ContainsAbilityRefusal(deadAntiStun, 971));
            client.playerData.isDead = false;

            // Duel defeat
            client.playerData.duelDeath = true;
            Assert.True(inv.UseItem(1, 190));
            Assert.Contains("You cannot use consumable items right now.", ConcatText(DrainRpcs(client)));
            client.playerData.duelDeath = false;

            // Jackout in progress
            client.playerData.isJackoutInProgress = true;
            ClientActionsHandler.Pill(client, BitConverter.GetBytes((ushort)1));
            Assert.Contains("You cannot use consumable items right now.", ConcatText(DrainRpcs(client)));
            client.playerData.isJackoutInProgress = false;

            // worldChangePending silently ignored without touching DB or emitting RPCs
            client.playerData.worldChangePending = true;
            ClientActionsHandler.Pill(client, BitConverter.GetBytes((ushort)1));
            Assert.True(inv.UseItem(1, 190));
            Assert.Empty(DrainRpcs(client));
            client.playerData.worldChangePending = false;

            Assert.Equal(0, proxy.ConsumeCalls);
            Assert.Empty(client.playerData.cooldownEndsAt);
        }
        finally
        {
            Store.dbManager = prevDb;
            Store.currentClient = prevClient;
        }
    }
}
