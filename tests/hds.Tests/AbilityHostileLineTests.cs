using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using hds;
using NativeQa;
using Xunit;

namespace hds.Tests;

[Collection("AbilityHostileWorld")]
public class AbilityHostileLineTests
{
    private sealed class FixedDraws : Random
    {
        private readonly double[] draws;
        private int index;
        public FixedDraws(params double[] draws) => this.draws = draws;
        public override double NextDouble() => index < draws.Length ? draws[index++] : 0.99;
        public override int Next(int minValue, int maxValue) => minValue;
    }

    private static WorldClient Client(uint charId, string handle)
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
        client.playerInstance.InnerStrengthAvailable.setValue((ushort)2000);
        client.messageQueue = new MessageQueue();
        typeof(WorldClient).GetField("lastFlushTick", BindingFlags.NonPublic | BindingFlags.Instance)!
            .SetValue(client, long.MaxValue);
        return client;
    }

    private static List<byte[]> Lines8167(WorldClient client) =>
        client.messageQueue.RPCMessagesQueue.Cast<SequencedMessage>()
            .Select(m => m.content.Skip(1).ToArray())
            .Where(b => b.Length >= 23 && b[0] == 0x81 && b[1] == 0x67)
            .ToList();

    private static byte[] Hex(string s) => Convert.FromHexString(s.Replace(" ", ""));

    [Fact]
    public void RetailHostileStatDebuffLinesMatchArchivedCapturesByteForByte()
    {
        // Head Butt 197 caster line on Watchman NPC (Recursion_Char:48641): 0xc6002846 [-11, 0]
        Assert.Equal(
            Hex("81 67 17 00 22 00 46 28 00 c6 01 c5 00 00 00 00 00 00 00 2d 00 00 08 09 00 74 6f 79 73 74 6f 72 79 00 09 00 57 61 74 63 68 6d 61 6e 00 02 00 f5 ff ff ff 00 00 00 00"),
            AbilityMessages.AboutAbility(0xc6002846, true, 197, "toystory", "Watchman", -11, 0));

        // Pistol Execution 502 StatModifier 2 on player (proxy_020:140406): 0xc6002847 [-34, 0]
        Assert.Equal(
            Hex("81 67 17 00 21 00 47 28 00 c6 00 f6 01 00 00 00 00 00 00 31 00 00 08 08 00 44 72 53 6d 69 74 68 00 0e 00 41 66 74 65 72 57 68 6f 72 75 4e 65 6f 00 02 00 de ff ff ff 00 00 00 00"),
            AbilityMessages.AboutAbility(0xc6002847, false, 502, "DrSmith", "AfterWhoruNeo", -34, 0));

        // Pistol Execution 502 StatModifier on player (PacketsZombiesPortingEtc:9947): 0xc6002849 [-44, 0]
        Assert.Equal(
            Hex("81 67 17 00 27 00 49 28 00 c6 00 f6 01 00 00 00 00 00 00 34 00 00 08 0e 00 53 70 65 63 69 61 6c 20 41 67 65 6e 74 00 0b 00 52 61 6a 6b 6f 48 61 78 6f 72 00 02 00 d4 ff ff ff 00 00 00 00"),
            AbilityMessages.AboutAbility(0xc6002849, false, 502, "Special Agent", "RajkoHaxor", -44, 0));

        // Tomo Nage 412 StatModifier 4 on player (008_some_pvp:38423): 0xc6002856 [-140, 0]
        Assert.Equal(
            Hex("81 67 17 00 25 00 56 28 00 c6 00 9c 01 00 00 00 00 00 00 35 00 00 08 0c 00 54 68 65 42 72 75 63 65 74 65 72 00 0e 00 41 66 74 65 72 57 68 6f 72 75 4e 65 6f 00 02 00 74 ff ff ff 00 00 00 00"),
            AbilityMessages.AboutAbility(0xc6002856, false, 412, "TheBruceter", "AfterWhoruNeo", -140, 0));

        // Deadly Throw 279 / Neuro-Dart 141 slow on player (Vector28:33986): 0x7a000039 [-57, 0]
        Assert.Equal(
            Hex("81 67 17 00 23 00 39 00 00 7a 00 17 01 00 00 00 00 00 00 33 00 00 08 0a 00 4f 6f 6f 52 6f 79 6f 6f 4f 00 0e 00 41 66 74 65 72 57 68 6f 72 75 4e 65 6f 00 02 00 c7 ff ff ff 00 00 00 00"),
            AbilityMessages.AboutAbility(0x7a000039, false, 279, "OooRoyooO", "AfterWhoruNeo", -57, 0));

        // Crippling Shot 450 slow on player (trinity_session:3723): 0x7c000198 [-112, 0]
        Assert.Equal(
            Hex("81 67 17 00 23 00 98 01 00 7c 00 c2 01 00 00 00 00 00 00 2e 00 00 08 0a 00 43 6f 72 72 75 70 74 65 64 00 09 00 54 72 69 6e 69 74 79 73 00 02 00 90 ff ff ff 00 00 00 00"),
            AbilityMessages.AboutAbility(0x7c000198, false, 450, "Corrupted", "Trinitys", -112, 0));
    }

    [Theory]
    [InlineData(0.1, 0.1, true, true)]
    [InlineData(0.1, 0.9, true, false)]
    [InlineData(0.9, 0.1, false, true)]
    [InlineData(0.9, 0.9, false, false)]
    public void PistolExecutionEmitsOnlyLandedModifierLinesWithSignedValues(
        double firstDraw, double secondDraw, bool expectFirst, bool expectSecond)
    {
        var caster = Client(6301, "Caster");
        var victim = Client(6302, "Victim");
        var subject = TimedEffects.ForPlayer(victim);
        try
        {
            Assert.True(TempMods.TryGet(502, out var effect, npcCaster: false));
            ushort firstStat = effect.Mods[0].Target;
            bool expect1010 = firstStat == 1010 ? expectFirst : expectSecond;
            bool expect522 = firstStat == 522 ? expectFirst : expectSecond;
            TimedEffects.Apply(subject, effect, 100.0, caster, "Caster", rng: new FixedDraws(firstDraw, secondDraw));

            var targetLines = Lines8167(victim);
            var casterLines = Lines8167(caster);
            int expectedCount = (expect1010 ? 1 : 0) + (expect522 ? 1 : 0);
            Assert.Equal(expectedCount, targetLines.Count);
            Assert.Equal(expectedCount, casterLines.Count);

            byte[] t1010 = AbilityMessages.AboutAbility(0xc6002849, false, 502, "Caster", "Victim", -31, 0);
            byte[] c1010 = AbilityMessages.AboutAbility(0xc600284a, true, 502, "Caster", "Victim", -31, 0);
            byte[] t522 = AbilityMessages.AboutAbility(0xc6002847, false, 502, "Caster", "Victim", -27, 0);
            byte[] c522 = AbilityMessages.AboutAbility(0xc6002846, true, 502, "Caster", "Victim", -27, 0);

            Assert.Equal(expect1010, targetLines.Any(p => p.SequenceEqual(t1010)));
            Assert.Equal(expect1010, casterLines.Any(p => p.SequenceEqual(c1010)));
            Assert.Equal(expect522, targetLines.Any(p => p.SequenceEqual(t522)));
            Assert.Equal(expect522, casterLines.Any(p => p.SequenceEqual(c522)));
        }
        finally { TimedEffects.Clear(subject); }
    }

    [Fact]
    public void PistolExecutionNpcCaptureInheritsCatalogLinesForBothProcs()
    {
        var victim = Client(6303, "AfterWhoruNeo");
        var subject = TimedEffects.ForPlayer(victim);
        try
        {
            Assert.True(TempMods.TryGet(502, out var npcEffect, npcCaster: true));
            // Retail order in TempMods.Retail[502]: stat 522 (-34), then stat 1010 (-44)
            TimedEffects.Apply(subject, npcEffect, 100.0, null, "DrSmith", rng: new FixedDraws(0.1, 0.9));
            var only522 = Assert.Single(Lines8167(victim));
            Assert.Equal(AbilityMessages.AboutAbility(0xc6002847, false, 502, "DrSmith", "AfterWhoruNeo", -34, 0), only522);

            victim.messageQueue.RPCMessagesQueue.Clear();
            victim.playerInstance.CharacterName.setValue("RajkoHaxor");
            TimedEffects.Apply(subject, npcEffect, 120.0, null, "Special Agent", rng: new FixedDraws(0.9, 0.1));
            var only1010 = Assert.Single(Lines8167(victim));
            Assert.Equal(AbilityMessages.AboutAbility(0xc6002849, false, 502, "Special Agent", "RajkoHaxor", -44, 0), only1010);
        }
        finally { TimedEffects.Clear(subject); }
    }

    [Fact]
    public void TomoNageEmitsStatLinesInRetailOrderAndEnrageOnce()
    {
        var caster = Client(6304, "TheBruceter");
        var victim = Client(6305, "AfterWhoruNeo");
        var subject = TimedEffects.ForPlayer(victim);
        try
        {
            Assert.True(TempMods.TryGet(412, out var effect));
            // Mods order: 180 (-140, 40%), Enrage (100%), 181 (-100, 40%)
            TimedEffects.Apply(subject, effect, 100.0, caster, "TheBruceter", rng: new FixedDraws(0.1, 0.9));
            var targetLines = Lines8167(victim);
            Assert.Equal(2, targetLines.Count);
            Assert.Equal(AbilityMessages.AboutAbility(0xc6002856, false, 412, "TheBruceter", "AfterWhoruNeo", -140, 0), targetLines[0]);
            Assert.Equal(AbilityMessages.AboutAbility(AbilityMessages.EnrageTarget, false, 412, "TheBruceter", "AfterWhoruNeo", 0, 0), targetLines[1]);

            var casterLine = Assert.Single(Lines8167(caster));
            Assert.Equal(AbilityMessages.AboutAbility(0xc6002855, true, 412, "TheBruceter", "AfterWhoruNeo", -140, 0), casterLine);

            // When both 180 and 181 proc, all three lines fire (180, Enrage, 181) without duplicating Enrage.
            victim.messageQueue.RPCMessagesQueue.Clear();
            caster.messageQueue.RPCMessagesQueue.Clear();
            TimedEffects.Apply(subject, effect, 120.0, caster, "TheBruceter", rng: new FixedDraws(0.1, 0.1));
            var allTarget = Lines8167(victim);
            Assert.Equal(3, allTarget.Count);
            Assert.Equal(AbilityMessages.AboutAbility(0xc6002856, false, 412, "TheBruceter", "AfterWhoruNeo", -140, 0), allTarget[0]);
            Assert.Equal(AbilityMessages.AboutAbility(AbilityMessages.EnrageTarget, false, 412, "TheBruceter", "AfterWhoruNeo", 0, 0), allTarget[1]);
            Assert.Equal(AbilityMessages.AboutAbility(0xc6002853, false, 412, "TheBruceter", "AfterWhoruNeo", -100, 0), allTarget[2]);

            var allCaster = Lines8167(caster);
            Assert.Equal(2, allCaster.Count);
            Assert.Equal(AbilityMessages.AboutAbility(0xc6002855, true, 412, "TheBruceter", "AfterWhoruNeo", -140, 0), allCaster[0]);
            Assert.Equal(AbilityMessages.AboutAbility(0xc6002851, true, 412, "TheBruceter", "AfterWhoruNeo", -100, 0), allCaster[1]);
        }
        finally { TimedEffects.Clear(subject); }
    }

    [Theory]
    [InlineData(141, 0x7a00003au, 0x7a000039u, -57)]  // Neuro-Dart (TempMods.Retail)
    [InlineData(279, 0x7a00003au, 0x7a000039u, -57)]  // Deadly Throw (TempMods.Retail)
    [InlineData(86, 0x7c000196u, 0x7c000198u, -50)]   // Slow 1.0
    [InlineData(130, 0x7c000196u, 0x7c000198u, -50)]  // Hindering Shot
    [InlineData(450, 0x7c000196u, 0x7c000198u, -75)]  // Crippling Shot (player)
    [InlineData(197, 0xc6002846u, 0xc6002847u, -10)]  // Head Butt
    [InlineData(138, 0xc600223eu, 0xc600223cu, -10)]  // Guard Breaker
    [InlineData(274, 0xc6002846u, 0xc6002847u, -60)]  // Maki Otoshi
    [InlineData(395, 0xc6000084u, 0xc6000085u, 80)]   // Buffer Overflow 1.0
    public void HostileStatAndBufferDebuffsSendSignedValueToBothCasterAndTarget(
        ushort ability, uint expectedCasterLine, uint expectedTargetLine, int expectedValue)
    {
        var caster = Client(6306, "Caster");
        var victim = Client(6307, "Victim");
        var subject = TimedEffects.ForPlayer(victim);
        try
        {
            Assert.True(TempMods.TryGet(ability, out var effect));
            TimedEffects.Apply(subject, effect, 100.0, caster, "Caster", rng: new FixedDraws(0.1, 0.9, 0.9));

            Assert.Contains(Lines8167(victim), p =>
                p.SequenceEqual(AbilityMessages.AboutAbility(expectedTargetLine, false, ability, "Caster", "Victim", expectedValue, 0)));
            Assert.Contains(Lines8167(caster), p =>
                p.SequenceEqual(AbilityMessages.AboutAbility(expectedCasterLine, true, ability, "Caster", "Victim", expectedValue, 0)));
        }
        finally { TimedEffects.Clear(subject); }
    }

    [Fact]
    public void HeadButtAndOverhandSmashSendSignedValuesOnNpcTargetsWithoutDuplicatingEnrage()
    {
        var caster = Client(6308, "toystory");
        var mob = new Mob();
        mob.setName("Watchman");
        var mobSubject = TimedEffects.ForMob(mob);
        try
        {
            Assert.True(TempMods.TryGet(197, out var headButt));
            TimedEffects.Apply(mobSubject, headButt, 100.0, caster, "toystory");
            var hbLine = Assert.Single(Lines8167(caster));
            Assert.Equal(AbilityMessages.AboutAbility(0xc6002846, true, 197, "toystory", "Watchman", -10, 0), hbLine);

            caster.messageQueue.RPCMessagesQueue.Clear();
            Assert.True(TempMods.TryGet(145, out var overhand));
            TimedEffects.Apply(mobSubject, overhand, 120.0, caster, "toystory", rng: new FixedDraws(0.1));
            var ohLines = Lines8167(caster);
            Assert.Equal(2, ohLines.Count);
            Assert.Contains(ohLines, p => p.SequenceEqual(AbilityMessages.AboutAbility(0xc600279c, true, 145, "toystory", "Watchman", -10, 0)));
            Assert.Single(ohLines, p => p.SequenceEqual(AbilityMessages.AboutAbility(AbilityMessages.EnrageCaster, true, 145, "toystory", "Watchman", 0, 0)));
        }
        finally { TimedEffects.Clear(mobSubject); }
    }

    [Theory]
    [InlineData(41, AbilityMessages.RootTarget)]    // Code Freeze 2.0 (Root + ForceCombat)
    [InlineData(47, AbilityMessages.PacifyTarget)]  // Freeze Area 1.0 (Pacify + ViralResistance)
    [InlineData(473, AbilityMessages.PacifyTarget)] // Freeze System 3.0 (Pacify + ViralResistance)
    [InlineData(282, AbilityMessages.BlindTarget)]  // Blinding Throw (Blind + ThrownDOT)
    public void MixedControlAndStatDebuffsEmitControlStateLineExactlyOnce(ushort ability, uint expectedStateLine)
    {
        var caster = Client(6309, "Caster");
        var victim = Client(6310, "Victim");
        var subject = TimedEffects.ForPlayer(victim);
        try
        {
            Assert.True(TempMods.TryGet(ability, out var effect));
            TimedEffects.Apply(subject, effect, 100.0, caster, "Caster", rng: new FixedDraws(0.1));
            var lines = Lines8167(victim);
            Assert.Single(lines, p => p.SequenceEqual(AbilityMessages.AboutAbility(expectedStateLine, false, ability, "Caster", "Victim", 0, 0)));
        }
        finally { TimedEffects.Clear(subject); }
    }

    [Fact]
    public void NativeQaHostileLinesModePlanIsValidAndFitsMemory()
    {
        var plan = NativeQaModes.RequireKnown("ability-hostile-lines").Plan;
        Assert.True(plan.DevCommands);
        Assert.Equal("1", plan.EnvironmentOverrides[DualPistolExecutionQa.Mode]);
        Assert.Equal("1", plan.EnvironmentOverrides["MXO_FREECAST_VIRAL_QA"]);
        Assert.Equal(new ushort[] { 1112, 141, 129, 502 }, plan.HotbarAbilities);
        Assert.True(plan.Abilities.Sum(AbilityMemory.Cost) <= AbilityMemory.ForLevel(50));
    }
}
