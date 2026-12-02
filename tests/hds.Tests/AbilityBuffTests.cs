using hds;
using hds.shared;

namespace hds.Tests;

// Shares the static DelayedActions timer queue: running due actions in one class would fire the other's.
[Collection("WorldState")]
public class AbilityBuffTests
{
    private static string Hex(byte[] bytes) => StringUtils.bytesToString_NS(bytes).ToLowerInvariant();

    [Fact]
    public void ModifierRecordsMatchRetail()
    {
        // Overclock (abilities_useoverclocked): 80 bc 15 00 42 01 00 47 01 00 00 ac 00 2b 00 00 00 00 00 00 a0 41
        Assert.Equal("80bc1500420100470100" + "00ac002b000000" + "00" + "0000a041",
            Hex(AbilityBuffs.BuildModifier(0x15, 0x142, 327, 172, 43, false, 20f)));
        // Consistent Technique ending (entilsar lastday2): ... 06 00 00 00 b4 00 eb 00 00 00 01 00 00 a0 41
        Assert.Equal("80bc15009d0100060000" + "00b400eb000000" + "01" + "0000a041",
            Hex(AbilityBuffs.BuildModifier(0x15, 0x19d, 6, 180, 235, true, 20f)));
        // Force Enhancer's negative value (crashover2k proxy_024): 6d 00 c3 fe ff ff
        Assert.Equal("80bc1500e200007f0100" + "006d00c3feffff" + "00" + "0000f041",
            Hex(AbilityBuffs.BuildModifier(0x15, 0xe2, 383, 109, -317, false, 30f)));
    }

    [Fact]
    public void ExclusiveSwitchMatchesRetail()
    {
        // Evade Combat on (evadecombat.txt) and Corpsman off (crashover2k proxy_024)
        Assert.Equal("80bd05d900000000000001", Hex(AbilityBuffs.BuildExclusive(217, true)));
        Assert.Equal("80bd054404000000000000", Hex(AbilityBuffs.BuildExclusive(1092, false)));
    }

    [Fact]
    public void EvadeRecordsMatchRetail()
    {
        // evadecombat.txt: 80 bc 19 00 88 00 00 d9 00 00 00 70 02 00 00 00 00 00 00 00 00 00
        //                  80 bc 1d 00 89 00 00 70 02 00 00 00 00 00 00 00 00 00 00 00 00 00
        var records = AbilityBuffs.BuildRecords(217, AbilityBuffs.Retail[217], new ushort[] { 0x88, 0x89 }, false);
        Assert.Equal("80bc19008800" + "00d9000000" + "7002" + "00000000" + "00" + "00000000", Hex(records[0]));
        Assert.Equal("80bc1d008900" + "0070020000" + "0000" + "00000000" + "00" + "00000000", Hex(records[1]));
    }

    [Fact]
    public void MovementUpdatesMatchRetail()
    {
        // Hyper-Speed ending (entilsar lastday2 21:56:07): 02 00 02 80 88 00 00 00 00 80 80 80 02 00 00
        Assert.Equal("020002808800000000808080020000", Hex(AbilityBuffs.BuildMovementUpdate(0f, 0)));
        // Hyper-Sprint (luizoe old sniffer Unknown): 02 00 02 80 88 9a 99 19 3e 80 90 4e 00 b0 19 31 46 12 02 02 .. 04
        Assert.Equal("0200028088" + "9a99193e" + "8090" + "4e00" + "b0" + "19314612" + "02" + "02" + "0004",
            Hex(AbilityBuffs.BuildMovementBuffUpdate(AbilityBuffs.Retail[184], 0x4e, 2)));
    }

    [Fact]
    public void HyperSpeedOwnViewEndsWithRetailDissemblingType()
    {
        // ... b0 56 06 00 28 03 02 00 10, and no 00 00 of its own: the packet closes the object section.
        Assert.EndsWith("b056060028" + "03" + "020010", Hex(ServerPackets.BuildHyperSpeedUpdate(0x13a, 3)));
    }

    [Fact]
    public void RetailCostsAndDurations()
    {
        Assert.Equal(40, AbilityCosts.Cost(12));     // Hyper-Speed
        Assert.Equal(25, AbilityCosts.Cost(184));    // Hyper-Sprint
        Assert.Equal(40, AbilityCosts.Cost(217));    // Evade Combat
        Assert.Equal(11, AbilityCosts.Cost(329));    // Logic Blast 3.0
        Assert.Equal(18, AbilityCosts.Cost(54));    // Restore Health 2.0
        Assert.Equal(10, AbilityCosts.Cost(77));     // Repair RSI 1.0: shipped base cost, no retail override
        Assert.Equal(20f, AbilityBuffs.Retail[327].Seconds); // Overclock
        Assert.Equal(600f, AbilityBuffs.Retail[12].Seconds); // Hyper-Speed
        Assert.Equal(0f, AbilityBuffs.Retail[217].Seconds);  // Evade Combat: until replaced
    }

    [Theory]
    [InlineData(9, 15, CombatTacticType.Energized)]
    [InlineData(15, 9, CombatTacticType.Precise)]
    public void AwakenedToggleChangesRealDamageAndContestUntilRemoval(ushort ability, ushort other, CombatTacticType type)
    {
        var client = NewClient();
        client.playerInstance.Level.setValue((byte)50); // a buffer (4 x level) for the toggle's BufferSize 8
        int FreeDamage() => FreeAttacks.Damage(new Random(171), 100, 0, 0, 0, 1,
            CombatTactic.Speed, CombatTactics.Type(client));
        int CloseDamage() => CombatCalculator.CloseCombatDamage(new Random(171), 50, 50,
            CombatTactic.Speed, out _, CombatTactics.Type(client), bonus: 100);
        ushort AttackRoll()
        {
            CombatInterlock.RollHit(new Random(171), CombatTactic.Speed, 50, CombatTactic.Speed, 50,
                out ushort attack, out _, CombatTactics.Type(client), attackBonus: 100);
            return attack;
        }

        int normalFree = FreeDamage();
        int normalClose = CloseDamage();
        ushort normalRoll = AttackRoll();
        Assert.True(AbilityBuffs.Apply(client, ability));
        Assert.Equal(type, CombatTactics.Type(client));
        Assert.False(AbilityBuffs.Apply(client, other));
        Assert.Equal(ability == 9 ? 1 : -1, Math.Sign(FreeDamage() - normalFree));
        Assert.Equal(ability == 9 ? 1 : -1, Math.Sign(CloseDamage() - normalClose));
        Assert.Equal(ability == 9 ? -1 : 1, Math.Sign(AttackRoll() - normalRoll));
        Assert.True(AbilityBuffs.Remove(client, ability));
        Assert.Equal(normalFree, FreeDamage());
        Assert.Equal(normalClose, CloseDamage());
        Assert.Equal(normalRoll, AttackRoll());
    }

    private static WorldClient NewClient()
    {
        WorldClient client = (WorldClient)System.Runtime.CompilerServices.RuntimeHelpers.GetUninitializedObject(typeof(WorldClient));
        // Only the queue and player data, and a last flush far in the future so FlushQueue always defers:
        // the tests read what was queued.
        client.playerData = new ClientData();
        client.playerInstance = new PlayerCharacter();
        client.playerInstance.MaxHealth.setValue((UInt16)500);
        client.playerInstance.Health.setValue((UInt16)500);
        client.playerInstance.InnerStrengthMax.setValue((UInt16)200);
        client.playerInstance.InnerStrengthAvailable.setValue((UInt16)200);
        client.messageQueue = new MessageQueue();
        typeof(WorldClient).GetField("lastFlushTick", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance)!
            .SetValue(client, long.MaxValue);
        return client;
    }

    private static List<string> Rpcs(WorldClient client)
    {
        List<string> list = new List<string>();
        foreach (SequencedMessage m in client.messageQueue.RPCMessagesQueue)
        {
            // Queued RPCs carry their one-byte length first
            list.Add(Hex(m.content).Substring(2));
        }
        client.messageQueue.RPCMessagesQueue.Clear();
        client.messageQueue.ObjectMessagesQueue.Clear();
        return list;
    }

    [Fact]
    public void TimedBuffComesOffWithTheSameRecords()
    {
        WorldClient client = NewClient();
        Assert.True(AbilityBuffs.Apply(client, 327));
        List<string> on = Rpcs(client);
        Assert.Single(on);
        Assert.StartsWith("80bc1500" + "0001" + "00470100", on[0]);
        Assert.Contains((ushort)327, client.playerData.activeBuffs.Keys);

        // The expiry runs on the timed-effects server tick
        TimedEffects.RunDue(TimeUtils.GetSimTimeSeconds() + 21);
        Assert.DoesNotContain((ushort)327, client.playerData.activeBuffs.Keys);
        List<string> off = Rpcs(client);
        Assert.Single(off);
        Assert.Equal(on[0].Substring(0, 34) + "01" + on[0].Substring(36), off[0]);
    }

    [Fact]
    public void FamilyMemberReplacesTheOther()
    {
        WorldClient client = NewClient();
        AbilityBuffs.Apply(client, 1092); // Corpsman
        Rpcs(client);
        AbilityBuffs.Apply(client, 1089); // Team Healer
        List<string> rpcs = Rpcs(client);
        // Stock refresh 81 67 (0x7a00014f naming Corpsman 0xc60024c3), then Corpsman's three records off,
        // its switch off, Team Healer's switch on and four records on (proxy_024:12748).
        Assert.Equal(10, rpcs.Count);
        Assert.StartsWith("81671700", rpcs[0]);
        Assert.Contains("4f01007a0141040000", rpcs[0]);
        Assert.EndsWith("0100c32400c6", rpcs[0]);
        Assert.All(rpcs.GetRange(1, 3), r => Assert.Equal("01", r.Substring(34, 2)));
        Assert.Equal("80bd054404000000000000", rpcs[4]);
        Assert.Equal("80bd054104000000000001", rpcs[5]);
        Assert.Equal(new ushort[] { 1089 }, client.playerData.activeBuffs.Keys);
    }

    [Fact]
    public void TimedAccuracyReplacementRemovesTheOriginalRecordBeforeAddingTheNewOne()
    {
        WorldClient client = NewClient();
        client.playerInstance.Level.setValue((byte)50);
        int melee = AbilityStats.Attack(client, false);
        int ballistic = AbilityStats.Attack(client, true);

        AbilitySupport.Land(client, 373, 0);
        var first = Assert.Single(Rpcs(client));
        Assert.EndsWith("750100000a02400000000000009643", first);
        Assert.Equal(melee + 64, AbilityStats.Attack(client, false));

        AbilitySupport.Land(client, 374, 0);
        var replacement = Rpcs(client);
        Assert.Equal(4, replacement.Count);
        Assert.StartsWith("81671700", replacement[0]);
        Assert.Contains("4f01007a0176010000", replacement[0]);
        Assert.Equal(first[..34] + "01" + first[36..], replacement[1]);
        Assert.EndsWith("760100000c02400000000000009643", replacement[2]);
        Assert.StartsWith("81671700", replacement[3]);
        Assert.Contains("640000c40176010000", replacement[3]);
        Assert.Equal(melee, AbilityStats.Attack(client, false));
        Assert.Equal(ballistic + 64, AbilityStats.Attack(client, true));

        TimedEffects.RunDue(TimeUtils.GetSimTimeSeconds() + 301);
        Assert.Equal(replacement[2][..34] + "01" + replacement[2][36..], Assert.Single(Rpcs(client)));
        Assert.Equal(ballistic, AbilityStats.Attack(client, true));
        Assert.Empty(client.playerData.activeBuffs);
    }

    [Fact]
    public void HealthFamilyReplacementsApplyOnlyTheActiveMaximumAndKeepCurrentHealth()
    {
        WorldClient client = NewClient();
        client.playerInstance.Level.setValue((byte)50);
        client.playerInstance.MaxHealth.setValue((ushort)6200);
        client.playerInstance.Health.setValue((ushort)6200);

        string? previous = null;
        foreach (var (ability, maximum) in new (ushort, ushort)[] { (39, 6250), (322, 6400), (419, 6700), (417, 6700) })
        {
            Assert.True(AbilityBuffs.Apply(client, ability));
            var rpcs = Rpcs(client);
            var records = rpcs.Where(r => r.StartsWith("80bc", StringComparison.Ordinal)).ToList();
            Assert.Equal(previous == null ? 1 : 2, records.Count);
            if (previous != null)
            {
                Assert.Equal(previous[..34] + "01" + previous[36..], records[0]);
                Assert.Contains(rpcs, r => r.StartsWith("8167", StringComparison.Ordinal) && r.Contains("4f01007a", StringComparison.Ordinal));
            }
            Assert.Contains(rpcs, r => r.StartsWith("8167", StringComparison.Ordinal) && r.Contains("2500007c", StringComparison.Ordinal));
            previous = records[^1];
            Assert.Equal(maximum, BitConverter.ToUInt16(client.playerInstance.MaxHealth.getValue()));
            Assert.Equal(6200, PvpCombat.HealthOf(client));
            Assert.Equal(ability, Assert.Single(client.playerData.activeBuffs.Keys));
        }

        TimedEffects.RunDue(TimeUtils.GetSimTimeSeconds() + 601);
        Assert.Equal(previous![..34] + "01" + previous[36..], Assert.Single(Rpcs(client)));
        Assert.Equal(6200, BitConverter.ToUInt16(client.playerInstance.MaxHealth.getValue()));
        Assert.Equal(6200, PvpCombat.HealthOf(client));
    }

    [Fact]
    public void ReusedBuffRefreshesAndOldExpiryDoesNothing()
    {
        WorldClient client = NewClient();
        client.playerInstance.Level.setValue((byte)50); // a buffer (4 x level) for Consistent Technique's 12
        Assert.True(AbilityBuffs.Apply(client, 6));
        double now = TimeUtils.GetSimTimeSeconds();
        AbilityBuffs.Apply(client, 6);
        Rpcs(client);
        // Both expiries are due; only the second application's removes the buff, once
        TimedEffects.RunDue(now + 25);
        Assert.Single(Rpcs(client));
        Assert.Empty(client.playerData.activeBuffs);
    }

    [Fact]
    public void NonBuffAbilitiesAreIgnored()
    {
        WorldClient client = NewClient();
        Assert.False(AbilityBuffs.Apply(client, 198)); // Cheap Shot
        Assert.Empty(Rpcs(client));
    }

    [Fact]
    public void EvadeShieldOwnView()
    {
        // evadecombat.txt: EvadeShieldHealth ff (own-view attribute 30) when Evade Combat goes on
        Assert.Equal("020002808080800" + "4ff", Hex(AbilityBuffs.BuildEvadeShieldUpdate(0xff)));
    }

    [Fact]
    public void EvadeTogglesOffAndStartsItsCooldownThen()
    {
        WorldClient client = NewClient();
        Assert.True(AbilityBuffs.CooldownStartsOnUse(198));
        Assert.False(AbilityBuffs.CooldownStartsOnUse(217));
        Assert.False(AbilityBuffs.IsToggledOn(client, 217));

        AbilityBuffs.Apply(client, 217);
        List<string> on = Rpcs(client);
        Assert.Equal("80bd05d900000000000001", on[0]);
        Assert.True(AbilityBuffs.IsToggledOn(client, 217));

        AbilityBuffs.Remove(client, 217);
        List<string> off = Rpcs(client);
        Assert.Contains("80bd05d900000000000000", off);
        // entilsar lastday2 21:57:09: 80 bd 01 d9 00 04 00 00 f0 41 01 (30 s)
        Assert.Contains("80bd01d900040000f04101", off);
        Assert.True(AbilityCooldowns.IsCoolingDown(client.playerData, 217, TimeUtils.GetSimTimeSeconds()));
        DelayedActions.RunDue(TimeUtils.GetSimTimeSeconds() + 31);
        Rpcs(client);
    }
}
