using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using hds;
using hds.shared;
using NativeQa;
using Xunit;

namespace hds.Tests;

/// <summary>Stock 81 67 combat-log lines for direct player heals and HOT ticks.</summary>
[Collection("WorldState")]
public class AbilityHealLineTests
{
    private static WorldClient Client(uint charId, string handle, ushort health = 500, ushort maxHealth = 500)
    {
        var c = (WorldClient)RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        c.Alive = true;
        c.playerData = new ClientData();
        c.playerData.setCharID(charId);
        c.playerData.setEntityId(charId);
        c.playerData.setDistrictId(1);
        c.playerData.setOnWorld(true);
        c.playerInstance = new PlayerCharacter();
        c.playerInstance.CharacterName.setValue(Encoding.ASCII.GetBytes(handle + "\0"));
        c.playerInstance.Level.setValue((byte)50);
        c.playerInstance.MaxHealth.setValue(maxHealth);
        c.playerInstance.Health.setValue(health);
        c.playerInstance.InnerStrengthMax.setValue((ushort)1000);
        c.playerInstance.InnerStrengthAvailable.setValue((ushort)1000);
        c.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(17000, 495, 2300));
        c.messageQueue = new MessageQueue();
        c.viewMan = new ViewManager();
        typeof(WorldClient).GetField("lastFlushTick", BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(c, long.MaxValue);
        return c;
    }

    private static List<byte[]> HealRpcs(WorldClient client)
    {
        var list = client.messageQueue.RPCMessagesQueue.Cast<SequencedMessage>()
            .Select(m => m.content.Skip(1).ToArray())
            .Where(b => b.Length >= 10 && b[0] == 0x81 && b[1] == 0x67)
            .ToList();
        client.messageQueue.RPCMessagesQueue.Clear();
        client.messageQueue.ObjectMessagesQueue.Clear();
        return list;
    }

    [Theory]
    // abilities_cast_repairRSI1.0_tomyself.log.txt: Repair RSI 1.0 (77) on self for 74
    [InlineData(AbilityMessages.HealSelf, true, (ushort)77, "AfterWhoruNeo", "AfterWhoruNeo", 74,
        "8167170027000c00007c010010000000340180370000070e00416674657257686f72754e656f000e00416674657257686f72754e656f0002004a00000000000000")]
    // abilities_mobiuscode.log.txt: Mobius Code (967) on self for 260
    [InlineData(AbilityMessages.HealSelf, true, (ushort)967, "AfterWhoruNeo", "AfterWhoruNeo", 260,
        "8167170027000c00007c0100100000001c0f80370000070e00416674657257686f72754e656f000e00416674657257686f72754e656f0002000401000000000000")]
    // mxopackets1_entilsar_enti_lastday2.log.txt: SteveB Restore Group 1.0 (56) on entilsar for 252
    [InlineData(AbilityMessages.HealTarget, false, (ushort)56, "SteveB", "entilsar", 252,
        "8167170020001d00007c000010000000e000802b0000070700537465766542000900656e74696c736172000200fc00000000000000")]
    // mxopackets2_RajkoPacketsNearTheEnd_PacketsAgentsAndIntPortingSyncHardline.log.txt: Warboy Group Repairs 3.0 (371) on RajkoHaxor for 292
    [InlineData(AbilityMessages.HealTarget, false, (ushort)371, "Warboy", "RajkoHaxor", 292,
        "8167170020001d00007c000010000000cc05802d0000070700576172626f79000b0052616a6b6f4861786f720002002401000000000000")]
    public void HealBuilderMatchesRetailPacketsByteForByte(uint stringId, bool toCaster, ushort ability,
        string caster, string target, int amount, string expectedHex)
    {
        byte[] packet = AbilityMessages.Heal(stringId, toCaster, ability, caster, target, amount);
        Assert.Equal(expectedHex, Convert.ToHexString(packet).ToLowerInvariant());
    }

    [Fact]
    public void HealCasterUsesPairedStringIdAndCanonicalAbilityGoid()
    {
        Assert.Equal(0x7c00000cu, AbilityMessages.HealSelf);
        Assert.Equal(0x7c00001cu, AbilityMessages.HealCaster);
        Assert.Equal(0x7c00001du, AbilityMessages.HealTarget);

        // Alias +4096 normalizes to canonical 77 (0x80013400).
        byte[] canonical = AbilityMessages.Heal(AbilityMessages.HealCaster, true, 77, "Healer", "Ally", 9);
        byte[] aliased = AbilityMessages.Heal(AbilityMessages.HealCaster, true, 77 + 4096, "Healer", "Ally", 9);
        Assert.Equal(canonical, aliased);
        Assert.Equal(AbilityMessages.Build(0x7c00001cu, true, AbilityMessages.ByGameObject,
            AbilityMessages.AbilityGameObject(77), AbilityMessages.TypeGameObject, "Healer", "Ally", 9, 0), canonical);
    }

    [Fact]
    public void DirectSelfHealAtFullHealthSendsOnlyTheStockSelfLine()
    {
        var caster = Client(9101, "FullHpHealer", health: 500, maxHealth: 500);
        AbilitySupport.Land(caster, 77, 2);

        byte[] line = Assert.Single(HealRpcs(caster));
        Assert.Equal(AbilityMessages.Heal(AbilityMessages.HealSelf, true, 77, "FullHpHealer", "FullHpHealer", 9), line);
    }

    [Fact]
    public void DirectHealOnAnotherPlayerSendsCasterAndTargetLines()
    {
        var original = WorldServer.Clients;
        try
        {
            var caster = Client(9102, "HealerOne", health: 500, maxHealth: 500);
            var ally = Client(9103, "WoundedAlly", health: 100, maxHealth: 1000);
            WorldServer.Clients = new Dictionary<string, WorldClient> { ["a"] = caster, ["b"] = ally };
            var view = caster.viewMan.addView(ally.playerData.getEntityId(), 1);
            view.viewCreated = true;

            AbilitySupport.Land(caster, 77, view.ViewID);

            byte[] casterLine = Assert.Single(HealRpcs(caster));
            byte[] allyLine = Assert.Single(HealRpcs(ally));
            Assert.Equal(AbilityMessages.Heal(AbilityMessages.HealCaster, true, 77, "HealerOne", "WoundedAlly", 9), casterLine);
            Assert.Equal(AbilityMessages.Heal(AbilityMessages.HealTarget, false, 77, "HealerOne", "WoundedAlly", 9), allyLine);
        }
        finally
        {
            WorldServer.Clients = original;
        }
    }

    [Fact]
    public void GroupHealSendsSelfLineToCasterAndPairedLinesForNearbyTeammate()
    {
        var caster = Client(9106, "GroupMedic", health: 100, maxHealth: 500);
        var mate = Client(9107, "GroupMate", health: 100, maxHealth: 500);
        var groups = hds.world.Structures.SocialGroups.Instance;
        var team = groups.CreateTeam(9106, "GroupMedic");
        var original = WorldServer.Clients;
        var previousWorld = Store.world;
        try
        {
            Store.world = (WorldServer)RuntimeHelpers.GetUninitializedObject(typeof(WorldServer));
            groups.AddTeamMember(team.Id, 9107, "GroupMate");
            WorldServer.Clients = new Dictionary<string, WorldClient> { ["a"] = caster, ["b"] = mate };

            int expected = AbilityHealing.Amount(caster, caster, 371);
            Assert.True(expected > 0);
            AbilitySupport.Land(caster, 371, 2);

            var casterLines = HealRpcs(caster);
            Assert.Equal(2, casterLines.Count);
            Assert.Contains(casterLines, line => line.SequenceEqual(
                AbilityMessages.Heal(AbilityMessages.HealSelf, true, 371, "GroupMedic", "GroupMedic", expected)));
            Assert.Contains(casterLines, line => line.SequenceEqual(
                AbilityMessages.Heal(AbilityMessages.HealCaster, true, 371, "GroupMedic", "GroupMate", expected)));
            Assert.Equal(AbilityMessages.Heal(AbilityMessages.HealTarget, false, 371, "GroupMedic", "GroupMate", expected),
                Assert.Single(HealRpcs(mate)));
        }
        finally
        {
            Store.world = previousWorld;
            WorldServer.Clients = original;
            groups.RemoveTeamMember(team.Id, 9106);
            groups.RemoveTeamMember(team.Id, 9107);
        }
    }

    [Fact]
    public void HotTicksSendHealLinesWhenWoundedAndStaySilentAtFullHealth()
    {
        var caster = Client(9104, "HotCaster", health: 500, maxHealth: 500);
        var ally = Client(9105, "HotAlly", health: 100, maxHealth: 1000);
        var original = WorldServer.Clients;
        try
        {
            WorldServer.Clients = new Dictionary<string, WorldClient> { ["a"] = caster, ["b"] = ally };
            var view = caster.viewMan.addView(ally.playerData.getEntityId(), 1);
            view.viewCreated = true;

            // Wounded ally: first tick sends HealCaster to caster and HealTarget to ally.
            AbilitySupport.Land(caster, 169, view.ViewID);
            HealRpcs(caster);
            HealRpcs(ally);
            var hot = Assert.Single(TimedEffects.ForPlayer(ally).Effects.Snapshot());
            TimedEffects.RunDue(hot.Start + 2.51);

            Assert.Equal(AbilityMessages.Heal(AbilityMessages.HealCaster, true, 169, "HotCaster", "HotAlly", 2), Assert.Single(HealRpcs(caster)));
            Assert.Equal(AbilityMessages.Heal(AbilityMessages.HealTarget, false, 169, "HotCaster", "HotAlly", 2), Assert.Single(HealRpcs(ally)));

            // Full-HP self: HOT tick is skipped (tempmods.py:983) and emits no 81 67 line.
            AbilitySupport.Land(caster, 169, 2);
            HealRpcs(caster);
            var selfHot = Assert.Single(TimedEffects.ForPlayer(caster).Effects.Snapshot());
            TimedEffects.RunDue(selfHot.Start + 2.51);
            Assert.Empty(HealRpcs(caster));
        }
        finally
        {
            TimedEffects.Clear(TimedEffects.ForPlayer(caster));
            TimedEffects.Clear(TimedEffects.ForPlayer(ally));
            WorldServer.Clients = original;
        }
    }

    [Fact]
    public void NativeQaModePlanConfiguresRepairRsiAndEmergencyRepairsBesideWoundedFriend()
    {
        var mode = NativeQaModes.Find("ability-heal-lines");
        Assert.Equal("ability-heal-lines", mode.Name);
        Assert.Contains((ushort)77, mode.Plan.Abilities);
        Assert.Contains((ushort)169, mode.Plan.Abilities);
        Assert.Equal(new ushort[] { 77, 169 }, mode.Plan.HotbarAbilities);
        Assert.True(mode.Plan.DevCommands);
        Assert.Equal("1", mode.Plan.EnvironmentOverrides["MXO_DESPERATION_QA_HOLD_HEALTH"]);
        Assert.Equal("0", mode.Plan.EnvironmentOverrides["MXO_AGGRO"]);
    }
}
