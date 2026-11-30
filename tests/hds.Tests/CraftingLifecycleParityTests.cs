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
public class CraftingLifecycleParityTests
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

    private static byte[] MakeToolToggleBody(ushort ability, byte slot, bool activate)
    {
        byte[] body = new byte[41];
        BitConverter.GetBytes(ability).CopyTo(body, 0);
        body[35] = slot;
        body[36] = activate ? (byte)1 : (byte)0;
        return body;
    }

    private static byte[] MakeDecompileBody(byte targetSlot, byte toolSlot)
    {
        // 81 31 body: abilityId u32 (276 = 0x114), targetSlot u8, toolSlot u8, knownHint u8
        byte[] body = new byte[7];
        BitConverter.GetBytes((uint)276).CopyTo(body, 0);
        body[4] = targetSlot;
        body[5] = toolSlot;
        body[6] = 0;
        return body;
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
    public void ActiveTradeEndsExistingCraftingSessionAndBlocksCraftingAndDecompile()
    {
        var client = MakeClient(89001, "CraftTrader");
        var prev = Store.currentClient;
        Store.currentClient = client;

        // Seed an active crafting session before opening trade.
        client.playerData.craftingSession = new CraftingSession.State
        {
            Slot = 4,
            Ability = CraftingSession.Ability,
            Record = 1,
            District = 1,
            World = client.playerData.worldGeneration
        };
        client.playerData.stance = CraftingSession.TypingStance;

        TradeHandler.StartBotTrade(client);
        try
        {
            Assert.Null(client.playerData.craftingSession);
            Assert.Equal(AnimationPackets.StanceStanding, client.playerData.stance);

            DrainRpcs(client);
            CraftingSession.Process(client, MakeToolToggleBody(CraftingSession.Ability, 4, activate: true));
            Assert.Contains("You cannot craft while trading.", ConcatText(DrainRpcs(client)));
            Assert.Null(client.playerData.craftingSession);

            CraftingSession.Process(client, MakeToolToggleBody(CraftingSession.WriterAbility, 4, activate: true));
            Assert.Contains("You cannot craft while trading.", ConcatText(DrainRpcs(client)));

            var handler = new CraftingHandler();
            Assert.True(handler.HandleCompileRequest(Array.Empty<byte>()));
            var compileRpcs = DrainRpcs(client);
            Assert.Contains("You cannot craft while trading.", ConcatText(compileRpcs));
            Assert.Contains(compileRpcs, r => r.Length >= 2 && r[0] == 0x81 && r[1] == 0x2f);

            CraftingHandler.ProcessInventoryAbility(client, MakeDecompileBody(5, 3));
            var decompileRpcs = DrainRpcs(client);
            Assert.Contains("You cannot decompile items while trading.", ConcatText(decompileRpcs));
            Assert.Contains(decompileRpcs, r => r.Length >= 2 && r[0] == 0x81 && r[1] == 0x2f);
            Assert.False(AbilityCooldowns.IsCoolingDown(client.playerData, 276, TimeUtils.GetSimTimeSeconds()));
        }
        finally
        {
            Store.currentClient = prev;
            TradeHandler.Abort(client, "test cleanup");
            var sessions = (System.Collections.IDictionary)SessionsField.GetValue(null)!;
            sessions.Remove(client);
        }
    }

    [Fact]
    public void JackoutMissionSlotAndWorldChangePendingGuardCraftingAndDecompile()
    {
        var client = MakeClient(89002, "CraftGuard");
        var prev = Store.currentClient;
        Store.currentClient = client;
        try
        {
            var handler = new CraftingHandler();

            // Jackout blocks crafting tool activation, compile request, and decompile.
            client.playerData.isJackoutInProgress = true;
            CraftingSession.Process(client, MakeToolToggleBody(CraftingSession.Ability, 4, activate: true));
            Assert.Contains("You cannot craft right now.", ConcatText(DrainRpcs(client)));

            Assert.True(handler.HandleCompileRequest(Array.Empty<byte>()));
            Assert.Contains("You cannot craft right now.", ConcatText(DrainRpcs(client)));

            CraftingHandler.ProcessInventoryAbility(client, MakeDecompileBody(5, 3));
            Assert.Contains("You cannot decompile items right now.", ConcatText(DrainRpcs(client)));
            client.playerData.isJackoutInProgress = false;

            // Mission item slot cannot be decompiled.
            var progress = (MissionProgress)RuntimeHelpers.GetUninitializedObject(typeof(MissionProgress));
            typeof(MissionProgress).GetField("itemSlots")!.SetValue(progress, new Dictionary<uint, ushort> { [1u] = 5 });
            client.playerData.missionProgress = progress;

            CraftingHandler.ProcessInventoryAbility(client, MakeDecompileBody(5, 3));
            var missionRpcs = DrainRpcs(client);
            Assert.Contains("Mission items cannot be decompiled.", ConcatText(missionRpcs));
            Assert.Contains(missionRpcs, r => r.Length >= 2 && r[0] == 0x81 && r[1] == 0x2f);
            client.playerData.missionProgress = null;

            // worldChangePending silently ignores all crafting/decompile requests.
            client.playerData.worldChangePending = true;
            CraftingSession.Process(client, MakeToolToggleBody(CraftingSession.Ability, 4, activate: true));
            Assert.False(handler.HandleCompileRequest(Array.Empty<byte>()));
            CraftingHandler.ProcessInventoryAbility(client, MakeDecompileBody(5, 3));
            Assert.Empty(DrainRpcs(client));
        }
        finally
        {
            Store.currentClient = prev;
        }
    }
}
