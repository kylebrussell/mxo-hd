using System.Text;
using hds;
using hds.shared;
using NativeQa;

namespace hds.Tests;

[Collection("WorldState")]
public class AbilityBuffLineTests
{
    private static string Hex(byte[] bytes) => StringUtils.bytesToString_NS(bytes).ToLowerInvariant();

    private static WorldClient NewPlayer(uint charId, string name, byte level = 50, ushort maxHp = 500, ushort hp = 500)
    {
        var client = (WorldClient)System.Runtime.CompilerServices.RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        client.playerData = new ClientData();
        client.playerData.setCharID(charId);
        client.playerData.setEntityId(charId + 1000UL);
        client.playerData.setDistrictId(1);
        client.playerData.setOnWorld(true);
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.CharacterName.setValue(Encoding.ASCII.GetBytes(name + "\0"));
        client.playerInstance.Level.setValue(level);
        client.playerInstance.MaxHealth.setValue(maxHp);
        client.playerInstance.Health.setValue(hp);
        client.playerInstance.InnerStrengthMax.setValue((ushort)1000);
        client.playerInstance.InnerStrengthAvailable.setValue((ushort)1000);
        client.playerInstance.Position.setValue(NumericalUtils.doublesToLtVector3d(24800, 495, -1498));
        client.viewMan = new ViewManager();
        client.messageQueue = new MessageQueue();
        typeof(WorldClient).GetField("lastFlushTick", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance)!
            .SetValue(client, long.MaxValue);
        return client;
    }

    private static List<string> DrainRpcs(WorldClient client)
    {
        var list = new List<string>();
        foreach (SequencedMessage m in client.messageQueue.RPCMessagesQueue)
            list.Add(Hex(m.content)[2..]);
        client.messageQueue.RPCMessagesQueue.Clear();
        client.messageQueue.ObjectMessagesQueue.Clear();
        return list;
    }

    [Fact]
    public void ActivationPacketsMatchRetailCapturesByteForByte()
    {
        // abilities_usecombathacking.log.txt:31 (Combat Hacking 344, 0x7c000235, [22, 0])
        Assert.Equal(
            "8167170027003502007c015801000000000000370000080e00416674657257686f72754e656f000e00416674657257686f72754e656f0002001600000000000000",
            Hex(AbilityMessages.AboutAbility(0x7c000235, true, 344, "AfterWhoruNeo", "AfterWhoruNeo", 22, 0)));

        // mxopackets1_entilsar_enti_lastday2.log.txt:7643 (Hyper-Speed 12, 0x7c0000e6, [45, 0])
        Assert.Equal(
            "816717002200e600007c010c000000000000002d0000080900656e74696c736172000900656e74696c7361720002002d00000000000000",
            Hex(AbilityMessages.AboutAbility(0x7c0000e6, true, 12, "entilsar", "entilsar", 45, 0)));

        // mxopackets1_luizoe_old_sniffer_Unknown.log.txt (Hyper-Sprint 184, 0x7c0000e6, [15, 0])
        Assert.Equal(
            "816717002100e600007c01b8000000000000002b000008080062626f7973657800080062626f797365780002000f00000000000000",
            Hex(AbilityMessages.AboutAbility(0x7c0000e6, true, 184, "bboysex", "bboysex", 15, 0)));

        // proxy_020:142912 (Upgrade Attacks 314, 0xc6000029, [146, 0])
        Assert.Equal(
            "816717002700290000c6013a01000000000000370000080e00416674657257686f72754e656f000e00416674657257686f72754e656f0002009200000000000000",
            Hex(AbilityMessages.AboutAbility(0xc6000029, true, 314, "AfterWhoruNeo", "AfterWhoruNeo", 146, 0)));

        // proxy_024:13372 (Force Enhancer 383, 0xc6000075, [46, 0])
        Assert.Equal(
            "816717002700750000c6017f01000000000000370000080e00416674657257686f72754e656f000e00416674657257686f72754e656f0002002e00000000000000",
            Hex(AbilityMessages.AboutAbility(0xc6000075, true, 383, "AfterWhoruNeo", "AfterWhoruNeo", 46, 0)));
    }

    [Fact]
    public void RefreshPacketsMatchRetailCapturesByteForByte()
    {
        // enti_lastday2:8276 (Hyper-Deflect 1100 replacing Hyper-Block 1099 InfoID 0xc6002496)
        Assert.Equal(
            "8167170022004f01007a014c040000000000002d0000000900656e74696c736172000900656e74696c736172000100962400c6",
            Hex(AbilityMessages.BuffRefresh(true, 1100, 0xc6002496, "entilsar", "entilsar")));

        // proxy_024:12748 (Team Patcher 1089 replacing Corpsman 1092 InfoID 0xc60024c3)
        Assert.Equal(
            "8167170027004f01007a014104000000000000370000000e00416674657257686f72754e656f000e00416674657257686f72754e656f000100c32400c6",
            Hex(AbilityMessages.BuffRefresh(true, 1089, 0xc60024c3, "AfterWhoruNeo", "AfterWhoruNeo")));

        // Vector12:13204 (Hyper-Speed 12 refreshing Hyper-Speed 12 InfoID 0x0100009f)
        Assert.Equal(
            "8167170027004f01007a010c00000000000000370000000e00416674657257686f72754e656f000e00416674657257686f72754e656f0001009f000001",
            Hex(AbilityMessages.BuffRefresh(true, 12, 0x0100009f, "AfterWhoruNeo", "AfterWhoruNeo")));
    }

    [Fact]
    public void HyperSpeedActivationRefreshAndExpiryMatchRetailOrderAndSilence()
    {
        var player = NewPlayer(5101, "AfterWhoruNeo");

        Assert.True(AbilityBuffs.Apply(player, 12, player));
        var first = DrainRpcs(player).Where(r => !r.StartsWith("80c1", StringComparison.Ordinal)).ToList();
        Assert.Equal(4, first.Count);
        Assert.All(first.Take(3), r => Assert.StartsWith("80bc", r));
        Assert.Equal(
            Hex(AbilityMessages.AboutAbility(0x7c0000e6, true, 12, "AfterWhoruNeo", "AfterWhoruNeo", 45, 0)),
            first[3]);

        // Refreshing Hyper-Speed sends 0x7a00014f (InfoID 0x0100009f) BEFORE off=1, then on=0, then 0x7c0000e6.
        Assert.True(AbilityBuffs.Apply(player, 12, player));
        var refresh = DrainRpcs(player).Where(r => !r.StartsWith("80c1", StringComparison.Ordinal)).ToList();
        Assert.Equal(8, refresh.Count);
        Assert.Equal(
            Hex(AbilityMessages.BuffRefresh(true, 12, 0x0100009f, "AfterWhoruNeo", "AfterWhoruNeo")),
            refresh[0]);
        Assert.All(refresh.Skip(1).Take(3), r => Assert.Equal("01", r.Substring(34, 2)));
        Assert.All(refresh.Skip(4).Take(3), r => Assert.Equal("00", r.Substring(34, 2)));
        Assert.Equal(first[3], refresh[7]);

        // Retail enti_lastday2:39091: Hyper-Speed expiry sends only the three 80 bc off=1 records, no 81 67 StringTerm.
        TimedEffects.RunDue(TimeUtils.GetSimTimeSeconds() + 605);
        var expiry = DrainRpcs(player).Where(r => !r.StartsWith("80c1", StringComparison.Ordinal)).ToList();
        Assert.Equal(3, expiry.Count);
        Assert.All(expiry, r => Assert.StartsWith("80bc", r));
    }

    [Fact]
    public void HyperBlockReplacedByHyperDeflectMatchesRetailSequence()
    {
        var player = NewPlayer(5102, "entilsar");

        Assert.True(AbilityBuffs.Apply(player, 1099, player));
        var block = DrainRpcs(player).Where(r => !r.StartsWith("80c1", StringComparison.Ordinal)).ToList();
        Assert.Equal(
            Hex(AbilityMessages.AboutAbility(0x7c000235, true, 1099, "entilsar", "entilsar", 52, 0)),
            block[^1]);

        Assert.True(AbilityBuffs.Apply(player, 1100, player));
        var swap = DrainRpcs(player).Where(r => !r.StartsWith("80c1", StringComparison.Ordinal)).ToList();
        Assert.Equal(6, swap.Count);
        Assert.Equal(
            Hex(AbilityMessages.BuffRefresh(true, 1100, 0xc6002496, "entilsar", "entilsar")),
            swap[0]);
        Assert.StartsWith("80bc1500", swap[1]);
        Assert.Equal("01", swap[1].Substring(34, 2));
        Assert.Equal("80bd054b04000000000000", swap[2]);
        Assert.Equal("80bd054c04000000000001", swap[3]);
        Assert.StartsWith("80bc1500", swap[4]);
        Assert.Equal("00", swap[4].Substring(34, 2));
        Assert.Equal(
            Hex(AbilityMessages.AboutAbility(0x7c000235, true, 1100, "entilsar", "entilsar", 77, 0)),
            swap[5]);
    }

    [Fact]
    public void CorruptCode2EmitsBothModifierLinesInAppliedOrderAndExpiresSilently()
    {
        var player = NewPlayer(5103, "AfterWhoruNeo");

        Assert.True(AbilityBuffs.Apply(player, 992, player));
        var rpcs = DrainRpcs(player);
        var lines = rpcs.Where(r => r.StartsWith("8167", StringComparison.Ordinal)).ToList();
        Assert.Equal(2, lines.Count);
        Assert.Equal(
            Hex(AbilityMessages.AboutAbility(0xc60013d1, true, 992, "AfterWhoruNeo", "AfterWhoruNeo", 10, 0)),
            lines[0]);
        Assert.Equal(
            Hex(AbilityMessages.AboutAbility(0xc6002233, true, 992, "AfterWhoruNeo", "AfterWhoruNeo", 9, 0)),
            lines[1]);

        TimedEffects.RunDue(TimeUtils.GetSimTimeSeconds() + 125);
        var expiry = DrainRpcs(player);
        Assert.DoesNotContain(expiry, r => r.StartsWith("8167", StringComparison.Ordinal));
    }

    [Fact]
    public void SilentSelfBuffsAndAreaGroupResistCombatDoNotInventLines()
    {
        var player = NewPlayer(5104, "AfterWhoruNeo");

        foreach (ushort silent in new ushort[] { 6, 327, 1089 })
        {
            Assert.True(AbilityBuffs.Apply(player, silent, player));
            var rpcs = DrainRpcs(player);
            Assert.DoesNotContain(rpcs, r => r.StartsWith("8167", StringComparison.Ordinal));
            AbilityBuffs.Remove(player, silent);
            DrainRpcs(player);
        }

        // Resist Combat (72, CastDirectObjects=9): proxy_024:11521/11975 sends no 81 67 on self cast or refresh.
        Assert.True(AbilityBuffs.Apply(player, 72, player));
        Assert.DoesNotContain(DrainRpcs(player), r => r.StartsWith("8167", StringComparison.Ordinal));
        Assert.True(AbilityBuffs.Apply(player, 72, player));
        Assert.DoesNotContain(DrainRpcs(player), r => r.StartsWith("8167", StringComparison.Ordinal));
    }

    [Fact]
    public void BuffingAnotherPlayerSendsSubjectAndTargetActivationAndTargetRefresh()
    {
        var caster = NewPlayer(5105, "CSR_Tester");
        var ally = NewPlayer(5106, "QAFriend");

        Assert.True(AbilityBuffs.Apply(ally, 322, caster));
        var casterFirst = DrainRpcs(caster);
        var allyFirst = DrainRpcs(ally).Where(r => !r.StartsWith("80c1", StringComparison.Ordinal)).ToList();
        Assert.Equal(
            Hex(AbilityMessages.AboutAbility(0x7c000026, true, 322, "CSR_Tester", "QAFriend", 200, 0)),
            Assert.Single(casterFirst));
        Assert.Contains(
            Hex(AbilityMessages.AboutAbility(0x7c000027, false, 322, "CSR_Tester", "QAFriend", 200, 0)),
            allyFirst);

        // Second cast refreshes Bolster Health 2.0 on ally: ally receives 0x7a000150 (InfoID 0x7c000229) before off=1.
        Assert.True(AbilityBuffs.Apply(ally, 322, caster));
        var casterSecond = DrainRpcs(caster);
        var allySecond = DrainRpcs(ally).Where(r => !r.StartsWith("80c1", StringComparison.Ordinal)).ToList();
        Assert.Equal(
            Hex(AbilityMessages.AboutAbility(0x7c000026, true, 322, "CSR_Tester", "QAFriend", 200, 0)),
            Assert.Single(casterSecond));
        Assert.Equal(
            Hex(AbilityMessages.BuffRefresh(false, 322, 0x7c000229, "CSR_Tester", "QAFriend")),
            allySecond[0]);
        Assert.Equal(
            Hex(AbilityMessages.AboutAbility(0x7c000027, false, 322, "CSR_Tester", "QAFriend", 200, 0)),
            allySecond[^1]);
    }

    [Fact]
    public void EvadeCombatActivationLineIsNotDuplicated()
    {
        var player = NewPlayer(5107, "entilsar");
        Assert.True(AbilityBuffs.Apply(player, 217, player));
        var lines = DrainRpcs(player).Where(r => r.StartsWith("8167", StringComparison.Ordinal)).ToList();
        Assert.Single(lines);
        Assert.Contains("b901007c01d9000000", lines[0]);
    }

    [Fact]
    public void NativeQaBuffLinesModeIsReadOnlyAndExposesExpectedHotbar()
    {
        var mode = NativeQaModes.Find("ability-buff-lines");
        Assert.Equal("ability-buff-lines", mode.Name);
        Assert.False(mode.Plan.DevCommands);
        Assert.True(mode.Plan.LoadAbilityAncestors);
        Assert.Equal(new ushort[] { 12, 1099, 1100, 314, 322 }, mode.Plan.HotbarAbilities);
        Assert.Equal("0", mode.Plan.EnvironmentOverrides["MXO_AGGRO"]);
    }
}
