using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using hds;
using hds.shared;
using NativeQa;
using Xunit;

namespace hds.Tests;

[Collection("AbilityParityWorld")]
public class AbilityOutOfCombatTests
{
    private static byte[] Hex(string s) => Convert.FromHexString(s.Replace(" ", ""));

    private static WorldClient Client(uint charId, string handle, ushort isAvail = 500)
    {
        var client = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        client.playerData = new ClientData();
        client.playerData.setCharID(charId);
        client.playerData.setDistrictId(1);
        client.playerData.setOnWorld(true);
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.CharacterName.setValue(handle);
        client.playerInstance.Level.setValue((byte)50);
        client.playerInstance.MaxHealth.setValue((ushort)5000);
        client.playerInstance.Health.setValue((ushort)5000);
        client.playerInstance.InnerStrengthMax.setValue((ushort)2000);
        client.playerInstance.InnerStrengthAvailable.setValue(isAvail);
        client.messageQueue = new MessageQueue();
        client.viewMan = new ViewManager();
        typeof(WorldClient).GetField("lastFlushTick", BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(client, long.MaxValue);
        return client;
    }

    private static List<byte[]> Rpcs(WorldClient client) =>
        client.messageQueue.RPCMessagesQueue.Cast<SequencedMessage>()
            .Select(m => m.content.Skip(1).ToArray())
            .ToList();

    private static void CastInstant(WorldClient client, ushort abilityId)
    {
        Store.currentClient = client;
        var item = new AbilityItem();
        item.setAbilityID(abilityId);
        item.setAbilityName(AbilityCatalog.Find(abilityId)?.Name ?? "");
        item.setIsBuff(true);
        item.setCastingTime(0f);
        item.setCastAnimStart(new byte[4]);
        var loader = DataLoader.getInstance();
        var prev = loader.AbilityDB.Find(a => a.getAbilityID() == abilityId);
        if (prev == null) loader.AbilityDB.Add(item);
        byte[] req = new byte[41];
        BitConverter.GetBytes(abilityId).CopyTo(req, 0);
        new AbilityHandler().ProcessAbility(ref req);
    }

    [Fact]
    public void RetailNonCombatDeflectionPacketsMatchArchivedCapturesByteForByte()
    {
        // PacketsZombiesPortingEtc:7699 — Kung Fu Grand Master (1064 / 0x0428), RajkoHaxor
        Assert.Equal(
            Hex("81 67 17 00 24 00 76 27 00 c6 01 28 04 00 00 00 00 00 00 31 00 00 08 0b 00 52 61 6a 6b 6f 48 61 78 6f 72 00 0b 00 52 61 6a 6b 6f 48 61 78 6f 72 00 04 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00"),
            AbilityMessages.NonCombatDeflected(1064, "RajkoHaxor"));

        // proxy_026:75278 & 79911, 008_some_pvp:36431 — Ballista (1084 / 0x043c), AfterWhoruNeo
        Assert.Equal(
            Hex("81 67 17 00 27 00 76 27 00 c6 01 3c 04 00 00 00 00 00 00 37 00 00 08 0e 00 41 66 74 65 72 57 68 6f 72 75 4e 65 6f 00 0e 00 41 66 74 65 72 57 68 6f 72 75 4e 65 6f 00 04 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00"),
            AbilityMessages.NonCombatDeflected(1084, "AfterWhoruNeo"));
    }

    [Fact]
    public void CatalogMarksAllFortySixTestFunctionFiveClassUpgradesAndExcludesNormalBuffs()
    {
        var all = AbilityCatalog.All.Values.Where(e => e.Number("Ability/TestFunction", -1) == 5).ToList();
        Assert.Equal(46, all.Count);
        Assert.All(all, e => Assert.True(AbilityBuffs.RequiresOutOfCombat(e.Id)));

        Assert.False(AbilityBuffs.RequiresOutOfCombat(12));   // Hyper-Speed
        Assert.False(AbilityBuffs.RequiresOutOfCombat(1099)); // Hyper-Block
        Assert.False(AbilityBuffs.RequiresOutOfCombat(314));  // Upgrade Attacks
        Assert.False(AbilityBuffs.RequiresOutOfCombat(77));   // Repair RSI 1.0
    }

    [Theory]
    [InlineData(true, false)]  // PvpFlag.InCombatBit set
    [InlineData(false, true)]  // CombatHandler.isCombatRunning set
    public void ClassUpgradeDeflectsInCombatSpendsIsStartsReuseAndPreservesExistingBuff(bool useFlag, bool useCombatRunning)
    {
        var client = Client(6401, "AfterWhoruNeo", isAvail: 500);
        var fight = CombatManager.GetHandler(client);
        try
        {
            // Activate Operative Upgrade (1060) out of combat first.
            Assert.True(AbilityBuffs.Apply(client, 1060));
            client.messageQueue.RPCMessagesQueue.Clear();

            if (useFlag) client.playerData.conditionStateFlags |= PvpFlag.InCombatBit;
            if (useCombatRunning) fight.isCombatRunning = true;

            // Cast Soldier Upgrade (1061, TestFunction 5) while affected by combat state.
            CastInstant(client, 1061);

            Assert.Equal(480, AbilityHandler.CurrentInnerStrength(client)); // 20 IS deducted
            Assert.True(AbilityCooldowns.IsCoolingDown(client.playerData, 1061, TimeUtils.GetSimTimeSeconds()));
            Assert.True(AbilityBuffs.IsActive(client, 1060));  // existing class buff untouched
            Assert.False(AbilityBuffs.IsActive(client, 1061)); // new class buff NOT applied

            var rpcs = Rpcs(client);
            int idxTimer = rpcs.FindIndex(r => r.SequenceEqual(Hex("80 bd 01 25 04 04 00 00 f0 41 01")));
            int idxLine = rpcs.FindIndex(r => r.SequenceEqual(AbilityMessages.NonCombatDeflected(1061, "AfterWhoruNeo")));
            Assert.True(idxTimer >= 0, "Expected 30s reuse timer 80 bd for 1061");
            Assert.True(idxLine > idxTimer, $"Expected 0xc6002776 ({idxLine}) after reuse timer ({idxTimer})");
            Assert.DoesNotContain(rpcs, r => r.Length >= 2 && r[0] == 0x80 && r[1] == 0xbc);
        }
        finally
        {
            fight.isCombatRunning = false;
            client.playerData.conditionStateFlags = 0;
            AbilityBuffs.RemoveAll(client);
        }
    }

    [Fact]
    public void ActiveClassUpgradeStillTogglesOffInCombatAndActivatesOutOfCombat()
    {
        var client = Client(6402, "RajkoHaxor", isAvail: 500);
        var fight = CombatManager.GetHandler(client);
        try
        {
            Assert.True(AbilityBuffs.Apply(client, 1060));
            client.playerData.conditionStateFlags |= PvpFlag.InCombatBit;
            client.messageQueue.RPCMessagesQueue.Clear();

            // Toggle OFF already-active 1060 while in combat: allowed, no IS spend, no 0xc6002776.
            CastInstant(client, 1060);
            Assert.False(AbilityBuffs.IsActive(client, 1060));
            Assert.Equal(500, AbilityHandler.CurrentInnerStrength(client));
            Assert.DoesNotContain(Rpcs(client), r => r.Length >= 10 && r[0] == 0x81 && r[1] == 0x67 &&
                BitConverter.ToUInt32(r, 6) == AbilityMessages.NonCombatAbility);

            // Clear combat state and cooldown -> activating 1061 out of combat succeeds normally.
            client.playerData.conditionStateFlags = 0;
            client.playerData.cooldownEndsAt.Clear();
            client.messageQueue.RPCMessagesQueue.Clear();
            CastInstant(client, 1061);
            Assert.True(AbilityBuffs.IsActive(client, 1061));
            Assert.DoesNotContain(Rpcs(client), r => r.Length >= 10 && r[0] == 0x81 && r[1] == 0x67 &&
                BitConverter.ToUInt32(r, 6) == AbilityMessages.NonCombatAbility);
        }
        finally
        {
            fight.isCombatRunning = false;
            client.playerData.conditionStateFlags = 0;
            AbilityBuffs.RemoveAll(client);
        }
    }

    [Fact]
    public void NativeQaOutOfCombatBuffsModePlanIsReadOnlyAndFitsMemory()
    {
        var plan = NativeQaModes.RequireKnown("ability-out-of-combat-buffs").Plan;
        Assert.False(plan.DevCommands);
        Assert.Equal(new ushort[] { 1060, 1061, 12 }, plan.HotbarAbilities);
        Assert.True(plan.Abilities.Sum(AbilityMemory.Cost) <= AbilityMemory.ForLevel(50));
    }
}
